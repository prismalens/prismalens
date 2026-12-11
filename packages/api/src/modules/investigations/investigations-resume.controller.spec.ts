// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** POST /investigations/:id/resume on a scheduled run is the host's, as its other writes are (#979, #1334 L3). */

import { Test, type TestingModule } from "@nestjs/testing";
import { ACCESS_SCOPE } from "@prismalens/auth";
import { SCHEDULE_HOST_ONLY } from "@prismalens/contracts";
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
const HOST = device(["investigate:read", "investigate:operate", ACCESS_SCOPE]);

const investigations = { findById: vi.fn() };
const dispatch = { resumeInterrupted: vi.fn(async () => undefined) };

type Resume = (args: { input: { id: string; turnId: string; skip?: boolean }; context: { request: unknown } }) => Promise<unknown>;

describe("InvestigationsController.resume on a scheduled run (#1334 L3)", () => {
	let resume: Resume;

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
				{ provide: SessionLifecycleService, useValue: { sessionOf: async () => undefined } },
			],
		})
			.overrideGuard(MutationThrottleGuard)
			.useValue({ canActivate: () => true })
			.compile();
		const procs = module.get(InvestigationsController).investigations() as unknown as {
			resume: { "~orpc": { handler: Resume } };
		};
		resume = procs.resume["~orpc"].handler;
	});

	it("refuses a paired device, and continues nothing", async () => {
		investigations.findById.mockResolvedValue(InvestigationFactory.create({ id: "run-1", scheduleId: "sched-1" }));

		await expect(resume({ input: { id: "run-1", turnId: "turn-1", skip: false }, context: { request: PHONE } })).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: SCHEDULE_HOST_ONLY,
		});
		expect(dispatch.resumeInterrupted).not.toHaveBeenCalled();
	});

	it("lets the host continue the cut turn", async () => {
		investigations.findById.mockResolvedValue(InvestigationFactory.create({ id: "run-1", scheduleId: "sched-1" }));

		await resume({ input: { id: "run-1", turnId: "turn-1", skip: false }, context: { request: HOST } });

		expect(dispatch.resumeInterrupted).toHaveBeenCalledWith("run-1", "turn-1", false);
	});

	it("lets a paired device resume a run no schedule started", async () => {
		investigations.findById.mockResolvedValue(InvestigationFactory.create({ id: "run-2", scheduleId: null }));

		await resume({ input: { id: "run-2", turnId: "turn-2", skip: false }, context: { request: PHONE } });

		expect(dispatch.resumeInterrupted).toHaveBeenCalledWith("run-2", "turn-2", false);
	});

	it("passes skip through to resumeInterrupted as the third argument", async () => {
		investigations.findById.mockResolvedValue(InvestigationFactory.create({ id: "run-3", scheduleId: "sched-1" }));

		await resume({ input: { id: "run-3", turnId: "turn-3", skip: true }, context: { request: HOST } });

		expect(dispatch.resumeInterrupted).toHaveBeenCalledWith("run-3", "turn-3", true);
	});
});
