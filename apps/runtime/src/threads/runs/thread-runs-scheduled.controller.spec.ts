// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The controller on a scheduled run (#979). */

import { forgetSharedReads } from "../../transport/live/shared-read.js";
import { threadRunsController } from "../../../test/factories/thread-runs-controller.factory.js";
import type { ThreadRunsController } from "./thread-runs.controller.js";

const service = { findById: vi.fn(), findAll: vi.fn(), personSpoke: vi.fn(async () => undefined), updateStatusInternal: vi.fn() };
const attachments = { forRun: vi.fn(async (): Promise<unknown[]> => []) };
const dispatch = {
	resumeThread: vi.fn(async (..._sent: unknown[]) => true),
	waitsBehind: vi.fn(async () => false),
	recordedCheckouts: vi.fn(async () => []),
};

function check(over: Record<string, unknown> = {}) {
	const now = new Date("2026-10-28T09:00:00.000Z");
	return {
		id: "inv-check",
		scheduleId: "sch-1",
		status: "completed",
		startedAt: now,
		completedAt: now,
		summary: "All quiet.",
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

describe("ThreadRunsController on a scheduled run (#979)", () => {
	let controller: ThreadRunsController;

	beforeEach(async () => {
		forgetSharedReads();
		vi.clearAllMocks();
		controller = threadRunsController({
			threadRuns: service,
			dispatch,
			attachments,
			harness: { launchProbe: () => ({}), modeName: () => null },
		});
	});

	// biome-ignore lint/suspicious/noExplicitAny: unwrap the oRPC procedure wrapper.
	const handler = (name: string): ((args: { input: any }) => Promise<any>) =>
		// biome-ignore lint/suspicious/noExplicitAny: procedure map is loosely typed.
		(controller.threadRuns() as Record<string, any>)[name]["~orpc"].handler;

	// biome-ignore lint/suspicious/noExplicitAny: unwrap the oRPC procedure wrapper.
	const as = (name: string, input: object, scopes: string[]): Promise<any> =>
		(handler(name) as (a: unknown) => Promise<unknown>)({
			input: { id: "inv-check", ...input },
			context: { request: { operator: { device: { id: "p", scopes } } } },
		});
	const VIEW = ["threads:read"];
	const OPERATE = [...VIEW, "threads:operate"];
	const HOST = [...OPERATE, "admin:access"];

	it("takes a message from the host, and refuses a paired device, even one that may start threads", async () => {
		service.findById.mockResolvedValue(check({ workspace: process.cwd() }));
		const message = { text: "hello", mode: "queue" };

		await expect(as("message", message, VIEW)).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: "This device can view and answer, not start runs.",
		});
		await expect(as("message", message, OPERATE)).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: "Only the owner can change schedules.",
		});
		expect(dispatch.resumeThread).not.toHaveBeenCalled();

		await expect(as("message", message, HOST)).resolves.toEqual({ state: "resumed" });
		expect(dispatch.resumeThread.mock.calls.map((sent) => sent[0])).toEqual(["inv-check"]);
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

	it("hands a scheduled follow-up's files to its turn, as a person's thread does", async () => {
		const file = { id: "a1", name: "pool.log", mime: "text/plain", size: 4, path: "/files/a1" };
		service.findById.mockResolvedValue(check({ workspace: process.cwd() }));
		attachments.forRun.mockResolvedValueOnce([file]);

		const out = await (handler("message") as (a: unknown) => Promise<unknown>)({
			input: { id: "inv-check", text: "look", mode: "queue", attachments: ["a1"] },
			context: { request: { operator: { device: { id: "h", scopes: ["admin:access", "threads:operate"] } } } },
		});

		expect(out).toEqual({ state: "resumed" });
		expect(attachments.forRun).toHaveBeenCalledWith("inv-check", ["a1"]);
		expect(dispatch.resumeThread.mock.calls.map((sent) => [sent[0], sent[3]])).toEqual([["inv-check", [file]]]);
	});
});
