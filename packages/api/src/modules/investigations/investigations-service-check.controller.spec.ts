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

const service = { findById: vi.fn(), findAll: vi.fn(), personSpoke: vi.fn(async () => undefined) };
const attachments = { forRun: vi.fn(async (): Promise<unknown[]> => []) };
const dispatch = {
	resumeInvestigation: vi.fn(async (..._sent: unknown[]) => true),
	waitsBehind: vi.fn(async () => false),
	recordedCheckouts: vi.fn(async () => []),
};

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

	it("refuses a paired device that messages or re-statuses a scheduled run, and lets the host (adversary OBJ-014)", async () => {
		service.findById.mockResolvedValue(check({ status: "running" }));
		const phone = { request: { operator: { device: { id: "p", scopes: ["investigate:read", "investigate:operate"] } } } };
		const calls: Array<[string, Record<string, unknown>]> = [
			["message", { id: "inv-check", text: "hello", mode: "queue" }],
			["updateStatus", { id: "inv-check", status: "failed" }],
		];
		for (const [name, input] of calls) {
			const route = (controller.investigations() as Record<string, any>)[name]["~orpc"].handler;
			await expect(route({ input, context: phone })).rejects.toMatchObject({ code: "FORBIDDEN" });
		}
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

	it("hands a scheduled follow-up's files to its turn, as a person's thread does", async () => {
		const file = { id: "a1", name: "pool.log", mime: "text/plain", size: 4, path: "/files/a1" };
		service.findById.mockResolvedValue(check({ workspace: process.cwd() }));
		attachments.forRun.mockResolvedValueOnce([file]);

		const out = await (handler("message") as (a: unknown) => Promise<unknown>)({
			input: { id: "inv-check", text: "look", mode: "queue", attachments: ["a1"] },
			context: { request: { operator: { device: { id: "h", scopes: ["admin:access", "investigate:operate"] } } } },
		});

		expect(out).toEqual({ state: "resumed" });
		expect(attachments.forRun).toHaveBeenCalledWith("inv-check", ["a1"]);
		expect(dispatch.resumeInvestigation.mock.calls.map((sent) => [sent[0], sent[4]])).toEqual([["inv-check", [file]]]);
	});
});
