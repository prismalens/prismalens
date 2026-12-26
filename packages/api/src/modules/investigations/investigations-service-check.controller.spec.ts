// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The controller on a scheduled run (#979). */

import { forgetSharedReads } from "../../core/live/shared-read.js";
import { Test, type TestingModule } from "@nestjs/testing";
import { MutationThrottleGuard } from "../../core/throttle/mutation-throttle.guard.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { TelemetryService } from "../../core/telemetry/telemetry.service.js";
import { composerStubs, telemetryStub } from "../../../test/factories/index.js";
import { AttachmentsService } from "./attachments.service.js";
import { InvestigationsController } from "./investigations.controller.js";
import { InvestigationsService } from "./investigations.service.js";

const service = { findById: vi.fn(), findAll: vi.fn(), personSpoke: vi.fn(async () => undefined), updateStatusInternal: vi.fn() };
const dispatch = { sendMessage: vi.fn(() => "queued") };
const attachments = { forRun: vi.fn(async () => []) };

function check(over: Record<string, unknown> = {}) {
	const now = new Date("2026-10-28T09:00:00.000Z");
	return {
		id: "inv-check",
		scheduleId: "sch-1",
		status: "completed",
		kind: "chat",
		startedAt: now,
		completedAt: now,
		summary: "All quiet.",
		rootCause: null,
		rootCauseCategory: null,
		overlay: null,
		error: null,
		triggerType: "scheduled",
		workspace: null,
		recommendations: [],
		createdAt: now,
		updatedAt: now,
		...over,
	};
}

describe("InvestigationsController on a scheduled run (#979)", () => {
	let controller: InvestigationsController;

	beforeEach(async () => {
		forgetSharedReads();
		vi.clearAllMocks();
		const module: TestingModule = await Test.createTestingModule({
			controllers: [InvestigationsController],
			providers: [
				...composerStubs(),
				{ provide: InvestigationsService, useValue: service },
				{ provide: DispatchService, useValue: dispatch },
				{ provide: TelemetryService, useValue: telemetryStub() },
				{ provide: AttachmentsService, useValue: attachments },
				{ provide: HarnessService, useValue: { launchProbe: () => ({}), modeName: () => null } },
				{ provide: SessionLifecycleService, useValue: { sessionOf: async () => undefined } },
			],
		})
			.overrideGuard(MutationThrottleGuard)
			.useValue({ canActivate: () => true })
			.compile();
		controller = module.get(InvestigationsController);
	});

	// biome-ignore lint/suspicious/noExplicitAny: unwrap the oRPC procedure wrapper.
	const handler = (name: string): ((args: { input: any }) => Promise<any>) =>
		// biome-ignore lint/suspicious/noExplicitAny: procedure map is loosely typed.
		(controller.investigations() as Record<string, any>)[name]["~orpc"].handler;

	// biome-ignore lint/suspicious/noExplicitAny: unwrap the oRPC procedure wrapper.
	const as = (name: string, input: object, scopes: string[]): Promise<any> =>
		(handler(name) as (a: unknown) => Promise<unknown>)({
			input: { id: "inv-check", ...input },
			context: { request: { operator: { device: { id: "p", scopes } } } },
		});
	const VIEW = ["investigate:read"];
	const OPERATE = [...VIEW, "investigate:operate"];

	it("takes a message from any device that may start threads, and refuses one that may only view and answer", async () => {
		service.findById.mockResolvedValue(check({ status: "running" }));
		const message = { text: "hello", mode: "queue" };

		await expect(as("message", message, VIEW)).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: "This device can view and answer, not start runs.",
		});
		expect(dispatch.sendMessage).not.toHaveBeenCalled();

		await expect(as("message", message, OPERATE)).resolves.toMatchObject({ state: "queued" });
		expect(dispatch.sendMessage).toHaveBeenCalledTimes(1);
		expect((dispatch.sendMessage.mock.calls[0] as unknown[])[0]).toBe("inv-check");
	});

	it.each([
		["view and answer", VIEW],
		["start threads", OPERATE],
	])("refuses to set its status from a device paired to %s: that is the owner's", async (_, scopes) => {
		service.findById.mockResolvedValue(check({ status: "running" }));

		await expect(as("updateStatus", { status: "failed" }, scopes)).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(service.updateStatusInternal).not.toHaveBeenCalled();
	});

	it("get serialises it with its schedule", async () => {
		service.findById.mockResolvedValue(check());

		const out = await handler("get")({ input: { id: "inv-check" } });

		expect(out).toMatchObject({ id: "inv-check", scheduleId: "sch-1" });
	});

	it("list serialises it beside a run with no schedule", async () => {
		service.findAll.mockResolvedValue({
			data: [check(), check({ id: "inv-2", scheduleId: null })],
			total: 2,
		});

		const out = await handler("list")({ input: { limit: 10, offset: 0 } });

		expect(out.data.map((r: { scheduleId: string | null }) => r.scheduleId)).toEqual(["sch-1", null]);
	});

	it("refuses files on a scheduled follow-up", async () => {
		service.findById.mockResolvedValue(check());

		await expect(
			(handler("message") as (a: unknown) => Promise<unknown>)({
				input: { id: "inv-check", text: "look", mode: "queue", attachments: ["a1"] },
				context: { request: { operator: { device: { id: "h", scopes: ["admin:access", "investigate:operate"] } } } },
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(attachments.forRun).not.toHaveBeenCalled();
	});
});
