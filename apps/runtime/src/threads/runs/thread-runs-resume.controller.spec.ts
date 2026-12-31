// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** POST /threads/:id/resume on a scheduled run is the host's, as its other writes are (#979, #1334 L3). */

import { ACCESS_SCOPE } from "../../host/auth/index.js";
import { SCHEDULE_HOST_ONLY } from "@prismalens/wire";
import { threadRunsController } from "../../../test/factories/thread-runs-controller.factory.js";
import { ThreadFactory } from "../../../test/factories/thread.factory.js";
import { ThreadRunsController } from "./thread-runs.controller.js";

const device = (scopes: string[]) => ({ operator: { device: { id: "dev-1", scopes } } });
const PHONE = device(["threads:read", "threads:operate"]);
const HOST = device(["threads:read", "threads:operate", ACCESS_SCOPE]);

const threadRuns = { findById: vi.fn() };
const dispatch = { resumeInterrupted: vi.fn(async () => undefined) };

type Resume = (args: { input: { id: string; turnId: string; skip?: boolean }; context: { request: unknown } }) => Promise<unknown>;

describe("ThreadRunsController.resume on a scheduled run (#1334 L3)", () => {
	let resume: Resume;

	beforeEach(async () => {
		vi.clearAllMocks();
		const procs = threadRunsController({ threadRuns, dispatch }).threadRuns() as unknown as {
			resume: { "~orpc": { handler: Resume } };
		};
		resume = procs.resume["~orpc"].handler;
	});

	it("refuses a paired device, and continues nothing", async () => {
		threadRuns.findById.mockResolvedValue(ThreadFactory.create({ id: "run-1", scheduleId: "sched-1" }));

		await expect(resume({ input: { id: "run-1", turnId: "turn-1", skip: false }, context: { request: PHONE } })).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: SCHEDULE_HOST_ONLY,
		});
		expect(dispatch.resumeInterrupted).not.toHaveBeenCalled();
	});

	it("lets the host continue the cut turn", async () => {
		threadRuns.findById.mockResolvedValue(ThreadFactory.create({ id: "run-1", scheduleId: "sched-1" }));

		await resume({ input: { id: "run-1", turnId: "turn-1", skip: false }, context: { request: HOST } });

		expect(dispatch.resumeInterrupted).toHaveBeenCalledWith("run-1", "turn-1", false);
	});

	it("lets a paired device resume a run no schedule started", async () => {
		threadRuns.findById.mockResolvedValue(ThreadFactory.create({ id: "run-2", scheduleId: null }));

		await resume({ input: { id: "run-2", turnId: "turn-2", skip: false }, context: { request: PHONE } });

		expect(dispatch.resumeInterrupted).toHaveBeenCalledWith("run-2", "turn-2", false);
	});

	it("passes skip through to resumeInterrupted as the third argument", async () => {
		threadRuns.findById.mockResolvedValue(ThreadFactory.create({ id: "run-3", scheduleId: "sched-1" }));

		await resume({ input: { id: "run-3", turnId: "turn-3", skip: true }, context: { request: HOST } });

		expect(dispatch.resumeInterrupted).toHaveBeenCalledWith("run-3", "turn-3", true);
	});
});
