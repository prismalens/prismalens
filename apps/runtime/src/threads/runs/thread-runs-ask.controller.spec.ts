// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** POST /threads/:id/asks/:askId (#673 w21). Mocked service + dispatch. */

import { Test, type TestingModule } from "@nestjs/testing";
import { type AskAnswer, SCHEDULE_HOST_ONLY } from "@prismalens/wire";
import { createAskChannel } from "../../agents/engine/index.js";
import { composerStubs, telemetryStub } from "../../../test/factories/index.js";
import { HarnessService } from "../../agents/harness/harness.service.js";
import { SessionLifecycleService } from "../../automation/wakes/session-lifecycle.service.js";
import { TelemetryService } from "../../host/telemetry/telemetry.service.js";
import { MutationThrottleGuard } from "../../transport/throttle/mutation-throttle.guard.js";
import { DispatchService } from "../dispatch/dispatch.service.js";
import { AttachmentsService } from "./attachments.service.js";
import { ThreadRunsController } from "./thread-runs.controller.js";
import { ThreadRunsService } from "./thread-runs.service.js";

const mockThreadRunsService = {
	findById: vi.fn(),
	rememberAsk: vi.fn(async () => "remembered"),
};

const mockDispatchService = {
	answerAsk: vi.fn(),
};

describe("ThreadRunsController.answerAsk (#673 w21)", () => {
	let controller: ThreadRunsController;

	beforeEach(async () => {
		vi.clearAllMocks();
		mockThreadRunsService.findById.mockResolvedValue(null);
		const module: TestingModule = await Test.createTestingModule({
			controllers: [ThreadRunsController],
			providers: [
				...composerStubs(mockDispatchService),
				{ provide: ThreadRunsService, useValue: mockThreadRunsService },
				{ provide: DispatchService, useValue: mockDispatchService },
				{ provide: TelemetryService, useValue: telemetryStub() },
				{
					provide: AttachmentsService,
					useValue: { forJob: vi.fn(async () => []) },
				},
				{ provide: HarnessService, useValue: { launchProbe: () => ({}) } },
				{ provide: SessionLifecycleService, useValue: { sessionOf: async () => undefined } },			],
		})
			.overrideGuard(MutationThrottleGuard)
			.useValue({ canActivate: () => true })
			.compile();
		controller = module.get(ThreadRunsController);
	});

	type Input = { id: string; askId: string; decision: "approve" | "deny" };
	function answerAskHandler(): (
		args: { input: Input },
	) => Promise<{ outcome: "approved" | "denied" }> {
		const procs = controller.threadRuns() as unknown as {
			answerAsk: {
				"~orpc": {
					handler: (args: { input: Input }) => Promise<{
						outcome: "approved" | "denied";
					}>;
				};
			};
		};
		return procs.answerAsk["~orpc"].handler;
	}

	it("answers { outcome: 'approved' } when approved", async () => {
		mockDispatchService.answerAsk.mockReturnValue({ outcome: "approved" });

		const result = await answerAskHandler()({
			input: { id: "inv-1", askId: "ask-1", decision: "approve" },
		});

		expect(mockDispatchService.answerAsk).toHaveBeenCalledWith(
			"inv-1",
			"ask-1",
			{ kind: "permission", decision: "approve" },
		);
		expect(result).toEqual({ outcome: "approved" });
	});

	it("answers { outcome: 'denied' } when denied", async () => {
		mockDispatchService.answerAsk.mockReturnValue({ outcome: "denied" });

		const result = await answerAskHandler()({
			input: { id: "inv-1", askId: "ask-1", decision: "deny" },
		});

		expect(mockDispatchService.answerAsk).toHaveBeenCalledWith(
			"inv-1",
			"ask-1",
			{ kind: "permission", decision: "deny" },
		);
		expect(result).toEqual({ outcome: "denied" });
	});

	describe("a run PrismaLens started (#1020 R33)", () => {
		type Full = { input: Input & { always?: boolean }; context: { request: unknown } };
		const call = (input: Input & { always?: boolean }, host: boolean) =>
			(answerAskHandler() as unknown as (a: Full) => Promise<unknown>)({
				input,
				context: { request: { operator: { device: { id: "d", scopes: host ? ["admin:access"] : [] } } } },
			});
		const ask = { id: "inv-1", askId: "ask-1", decision: "approve" as const };

		it.each([true, false])("a schedule's run is answered like a person's thread (host: %s)", async (host) => {
			mockDispatchService.answerAsk.mockReturnValue({ outcome: "approved" });
			mockThreadRunsService.findById.mockResolvedValue({ id: "inv-1", scheduleId: "sch-1", scheduleRevision: 1, triggerType: "scheduled" });
			await expect(call(ask, host)).resolves.toEqual({ outcome: "approved" });
			mockThreadRunsService.findById.mockResolvedValue({ id: "inv-1", scheduleId: null, triggerType: "manual" });
			await expect(call(ask, host)).resolves.toEqual({ outcome: "approved" });
		});

		it("a paired device may not make a schedule remember an answer", async () => {
			mockDispatchService.answerAsk.mockReturnValue({ outcome: "approved" });
			mockThreadRunsService.findById.mockResolvedValue({ id: "inv-1", scheduleId: "sch-1", scheduleRevision: 1, triggerType: "scheduled" });
			await expect(call({ ...ask, always: true }, false)).rejects.toMatchObject({ code: "FORBIDDEN", message: SCHEDULE_HOST_ONLY });
			expect(mockThreadRunsService.rememberAsk).not.toHaveBeenCalled();
			expect(mockDispatchService.answerAsk).not.toHaveBeenCalled();
		});

		it("Always allow is remembered only for an approved ask on a schedule's run", async () => {
			mockDispatchService.answerAsk.mockReturnValue({ outcome: "approved" });
			mockThreadRunsService.findById.mockResolvedValue({ id: "inv-1", scheduleId: null, triggerType: "manual" });
			await expect(call({ ...ask, always: true }, true)).rejects.toMatchObject({ code: "BAD_REQUEST" });
			mockThreadRunsService.findById.mockResolvedValue({ id: "inv-1", scheduleId: "sch-1", scheduleRevision: 1, triggerType: "scheduled" });
			await expect(call({ ...ask, decision: "deny", always: true }, true)).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(mockThreadRunsService.rememberAsk).not.toHaveBeenCalled();
			await expect(call({ ...ask, always: true }, true)).resolves.toEqual({ outcome: "approved" });
			expect(mockThreadRunsService.rememberAsk).toHaveBeenCalledWith("inv-1", "ask-1");
		});

		it("a typed Always allow on a thread's own run approves with the agent's allow_always option and remembers nothing for a schedule", async () => {
			const channel = createAskChannel({ timeoutMs: 5000 });
			mockDispatchService.answerAsk.mockImplementation(
				(_id: string, askId: string, answer: AskAnswer) => channel.answer(askId, answer),
			);
			mockThreadRunsService.findById.mockResolvedValue({ id: "inv-1", scheduleId: null, triggerType: "manual" });
			const decided = channel.policy(
				{
					options: [
						{ optionId: "opt-once", kind: "allow_once" },
						{ optionId: "opt-always", kind: "allow_always" },
						{ optionId: "opt-reject", kind: "reject_once" },
					],
				},
				{ askId: "ask-1", signal: new AbortController().signal },
			);
			const typed = {
				id: "inv-1",
				askId: "ask-1",
				answer: { kind: "permission", decision: "approve", scope: "always" },
			} as unknown as Input;

			await expect(call(typed, true)).resolves.toEqual({ outcome: "approved" });
			await expect(decided).resolves.toEqual({ allow: true, optionId: "opt-always", outcome: "approved" });
			expect(mockThreadRunsService.rememberAsk).not.toHaveBeenCalled();
		});
	});

	it("throws CONFLICT when dispatchService.answerAsk returns null", async () => {
		mockDispatchService.answerAsk.mockReturnValue(null);

		await expect(
			answerAskHandler()({
				input: { id: "inv-1", askId: "ask-1", decision: "approve" },
			}),
		).rejects.toMatchObject({
			code: "CONFLICT",
			message:
				"This ask is no longer waiting: it was answered, timed out, or the run ended.",
		});
		expect(mockDispatchService.answerAsk).toHaveBeenCalledWith(
			"inv-1",
			"ask-1",
			{ kind: "permission", decision: "approve" },
		);
	});
});
