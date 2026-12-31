// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Writes to a scheduled run are the host's: a paired device is refused, even one that may start threads (#979, #1334 L3). */

import { SCHEDULE_HOST_ONLY } from "@prismalens/wire";
import { ACCESS_SCOPE } from "../../host/auth/index.js";
import { threadRunsController } from "../../../test/factories/thread-runs-controller.factory.js";
import { ThreadFactory } from "../../../test/factories/thread.factory.js";
import { ThreadRunsController } from "./thread-runs.controller.js";

const device = (scopes: string[]) => ({ operator: { device: { id: "dev-1", scopes } } });
const PHONE = device(["threads:read", "threads:operate"]);
const HOST = device(["threads:read", "threads:operate", ACCESS_SCOPE]);

const threadRuns = { findById: vi.fn() };
const dispatch = {
	resumeInterrupted: vi.fn(async () => undefined),
	changeQueued: vi.fn(async () => "queued"),
	openEdit: vi.fn(async () => null),
	keepEdit: vi.fn(async () => null),
	cancelEdit: vi.fn(async () => null),
	restoreQueued: vi.fn(async () => null),
	sendNow: vi.fn(async () => null),
	undoTime: vi.fn(async () => null),
};
const sessions = {
	sessionOf: async () => undefined,
	compact: vi.fn(async () => true),
	retryNow: vi.fn(async () => true),
	setAutoResume: vi.fn(async () => undefined),
};

type Resume = (args: { input: { id: string; turnId: string; skip?: boolean }; context: { request: unknown } }) => Promise<unknown>;

describe("ThreadRunsController.resume on a scheduled run (#1334 L3)", () => {
	let resume: Resume;
	let handler: (name: string) => Resume;

	beforeEach(async () => {
		vi.clearAllMocks();
		const procs = threadRunsController({ threadRuns, dispatch, sessions }).threadRuns() as unknown as Record<string, { "~orpc": { handler: Resume } }>;
		handler = (name) => procs[name]?.["~orpc"].handler as Resume;
		resume = handler("resume");
	});

	const writes = {
		resume: { input: { turnId: "turn-1", skip: false }, spy: () => dispatch.resumeInterrupted },
		compact: { input: {}, spy: () => sessions.compact },
		retryNow: { input: {}, spy: () => sessions.retryNow },
		editMessage: { input: { messageId: "m-1", text: "new" }, spy: () => dispatch.changeQueued },
		withdrawMessage: { input: { messageId: "m-1" }, spy: () => dispatch.changeQueued },
		openEdit: { input: { messageId: "m-1" }, spy: () => dispatch.openEdit },
		keepEdit: { input: { messageId: "m-1", editId: "e-1" }, spy: () => dispatch.keepEdit },
		cancelEdit: { input: { messageId: "m-1", editId: "e-1" }, spy: () => dispatch.cancelEdit },
		restoreMessage: { input: { messageId: "m-1" }, spy: () => dispatch.restoreQueued },
		sendMessageNow: { input: { messageId: "m-1" }, spy: () => dispatch.sendNow },
		setAutoResume: { input: { on: true }, spy: () => sessions.setAutoResume },
	};
	const call = (name: string, input: object, request: unknown) =>
		handler(name)({ input: { id: "run-1", ...input }, context: { request }, errors: {} } as never);

	it.each(Object.entries(writes))("lets the host %s on a scheduled run", async (name, w) => {
		threadRuns.findById.mockResolvedValue(ThreadFactory.create({ id: "run-1", scheduleId: "sched-1" }));

		// What the service then answers is not this guard's.
		await call(name, w.input, HOST).catch(() => undefined);

		expect(w.spy()).toHaveBeenCalledTimes(1);
	});

	it.each(Object.entries(writes))("refuses %s on a scheduled run from a paired device that may start threads, and does nothing", async (name, w) => {
		threadRuns.findById.mockResolvedValue(ThreadFactory.create({ id: "run-1", scheduleId: "sched-1" }));

		await expect(call(name, w.input, PHONE)).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: SCHEDULE_HOST_ONLY,
		});
		expect(w.spy()).not.toHaveBeenCalled();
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
