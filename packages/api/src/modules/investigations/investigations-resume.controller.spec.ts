// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A device with the operate scope writes to a scheduled run as to any thread; a view-only one cannot (#979, #1334 L3). */

import { Test, type TestingModule } from "@nestjs/testing";
import { composerStubs, telemetryStub } from "../../../test/factories/index.js";
import { InvestigationFactory } from "../../../test/factories/investigation.factory.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { TelemetryService } from "../../core/telemetry/telemetry.service.js";
import { MutationThrottleGuard } from "../../core/throttle/mutation-throttle.guard.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { AttachmentsService } from "./attachments.service.js";
import { InvestigationsController } from "./investigations.controller.js";
import { InvestigationsService } from "./investigations.service.js";

const device = (scopes: string[]) => ({ operator: { device: { id: "dev-1", scopes } } });
const PHONE = device(["investigate:read", "investigate:operate"]);
const VIEWER = device(["investigate:read"]);

const investigations = { findById: vi.fn() };
const dispatch = { resumeInterrupted: vi.fn(async () => undefined), changeQueued: vi.fn(() => "queued") };
const sessions = {
	sessionOf: async () => undefined,
	compact: vi.fn(async () => true),
	retryNow: vi.fn(async () => true),
};

type Resume = (args: { input: { id: string; turnId: string; skip?: boolean }; context: { request: unknown } }) => Promise<unknown>;

describe("InvestigationsController.resume on a scheduled run (#1334 L3)", () => {
	let resume: Resume;
	let handler: (name: string) => Resume;

	beforeEach(async () => {
		vi.clearAllMocks();
		const module: TestingModule = await Test.createTestingModule({
			controllers: [InvestigationsController],
			providers: [
				...composerStubs(dispatch),
				{ provide: InvestigationsService, useValue: investigations },
				{ provide: DispatchService, useValue: dispatch },
				{ provide: TelemetryService, useValue: telemetryStub() },
				{ provide: AttachmentsService, useValue: { forJob: vi.fn(async () => []) } },
				{ provide: HarnessService, useValue: { launchProbe: () => ({}) } },
				{ provide: SessionLifecycleService, useValue: sessions },
			],
		})
			.overrideGuard(MutationThrottleGuard)
			.useValue({ canActivate: () => true })
			.compile();
		const procs = module.get(InvestigationsController).investigations() as unknown as {
			resume: { "~orpc": { handler: Resume } };
		};
		handler = (name) => (procs as unknown as Record<string, { "~orpc": { handler: Resume } }>)[name]?.["~orpc"].handler as Resume;
		resume = handler("resume");
	});

	const writes = {
		resume: { input: { turnId: "turn-1", skip: false }, spy: () => dispatch.resumeInterrupted },
		compact: { input: {}, spy: () => sessions.compact },
		retryNow: { input: {}, spy: () => sessions.retryNow },
		editMessage: { input: { messageId: "m-1", text: "new" }, spy: () => dispatch.changeQueued },
		withdrawMessage: { input: { messageId: "m-1" }, spy: () => dispatch.changeQueued },
	};
	const call = (name: string, input: object, request: unknown) =>
		handler(name)({ input: { id: "run-1", ...input }, context: { request }, errors: {} } as never);

	it.each(Object.entries(writes))("lets a paired device with the operate scope %s on a scheduled run", async (name, w) => {
		investigations.findById.mockResolvedValue(InvestigationFactory.create({ id: "run-1", scheduleId: "sched-1" }));

		await call(name, w.input, PHONE);

		expect(w.spy()).toHaveBeenCalledTimes(1);
	});

	it.each(Object.entries(writes))("refuses %s from a device that may only view and answer, and does nothing", async (name, w) => {
		investigations.findById.mockResolvedValue(InvestigationFactory.create({ id: "run-1", scheduleId: "sched-1" }));

		await expect(call(name, w.input, VIEWER)).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: "This device can view and answer, not start runs.",
		});
		expect(w.spy()).not.toHaveBeenCalled();
	});

	it("lets a paired device resume a run no schedule started", async () => {
		investigations.findById.mockResolvedValue(InvestigationFactory.create({ id: "run-2", scheduleId: null }));

		await resume({ input: { id: "run-2", turnId: "turn-2", skip: false }, context: { request: PHONE } });

		expect(dispatch.resumeInterrupted).toHaveBeenCalledWith("run-2", "turn-2", false);
	});

	it("passes skip through to resumeInterrupted as the third argument", async () => {
		investigations.findById.mockResolvedValue(InvestigationFactory.create({ id: "run-3", scheduleId: "sched-1" }));

		await resume({ input: { id: "run-3", turnId: "turn-3", skip: true }, context: { request: PHONE } });

		expect(dispatch.resumeInterrupted).toHaveBeenCalledWith("run-3", "turn-3", true);
	});
});
