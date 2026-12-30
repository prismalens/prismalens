// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What the thread tools say about how long a new turn has run and been quiet. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../test/scenarios/support/scenario-app.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	bootWithAgent,
	dispatching,
	personsThread,
} from "../../../test/scenarios/support/outside-turns.js";
import { at } from "../../threads/tools/thread-facts.service.js";
import { prisma } from "./__fixtures__/outside-apps.js";
import { closeOwnerApp, pl } from "./__fixtures__/owner.js";
import { call, newApp, newId } from "./__fixtures__/thread-calls.js";

vi.setConfig({ testTimeout: 120_000 });

beforeAll(bootWithAgent, 180_000);
afterAll(async () => {
	await dispatching(true);
	await closeOwnerApp();
});

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

describe("a message sent to a thread that sat idle", () => {
	it("counts 'working since' and 'no sign' from the new turn, and still says when that turn goes quiet", async () => {
		const app = await newApp({}, "Quiet");
		const id = await personsThread("idle thread");
		// Its turn ran 40 minutes ago and ended 13 minutes ago.
		await prisma.thread.update({
			where: { id },
			data: { startedAt: minutesAgo(40), lastActivityAt: minutesAgo(13) },
		});
		await prisma.job.update({
			where: { threadId: id },
			data: { claimedAt: minutesAgo(40), finishedAt: minutesAgo(13) },
		});
		await dispatching(false);

		const sent = await call(app, "pl_thread_send", {
			requestId: newId(),
			thread: id,
			text: "and the next thing",
		});
		expect(sent.error).toBeNull();
		const queued = await prisma.job.findUniqueOrThrow({
			where: { threadId: id },
		});
		const fresh = `working since ${at(queued.runAt)} (under 1 min)`;
		expect(sent.text).toContain(fresh);
		expect(sent.text).not.toContain("no sign from its agent");
		const read = await call(app, "pl_thread_read", { thread: id });
		expect(read.text).toContain(fresh);
		expect(read.text).not.toContain("no sign from its agent");
		const list = await call(app, "pl_thread_list", {});
		expect(list.text).toContain(fresh);
		expect(list.text).not.toContain("no sign from its agent");
		// What the app's own thread list reads.
		const listed = await pl.api<{ statuses: Record<string, unknown> }>(
			"/threads/statuses",
			{ method: "POST", body: { ids: [id] } },
		);
		expect(listed.statuses[id]).toEqual({ status: "working" });

		// Nothing for 13 minutes since it was queued: that is quiet, and said so.
		const runAt = minutesAgo(13);
		await prisma.thread.update({
			where: { id },
			data: { lastActivityAt: minutesAgo(30) },
		});
		await prisma.job.update({ where: { threadId: id }, data: { runAt } });
		const quiet = await call(app, "pl_thread_wait", { threads: [id] });
		expect(quiet.text).toContain(
			`working since ${at(new Date(runAt.getTime() + 5 * 60_000))} (8 min): no sign from its agent for 13 min`,
		);
	});
});
