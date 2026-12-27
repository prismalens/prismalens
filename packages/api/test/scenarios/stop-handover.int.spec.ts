// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One run hands an agent several messages in one session. A stop asked for during the first must not
 * end the next. The app runs the fake agent, whose turns end when the test releases them.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 60_000 }); // three turns of a real agent process (#1154)

const pl = new ScenarioApp();
const { project, thread, set, call } = threadKit(pl);

beforeAll(async () => {
	await pl.boot();
	await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
}, 120_000);

const made: string[] = [];
const word = () => {
	const key = `w-${randomUUID().slice(0, 8)}`;
	made.push(key);
	return key;
};
afterEach(() => {
	for (const key of made.splice(0)) releaseRun(key, pl.fakeState);
});

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const got = (key: string) =>
	eventually(
		async () => {
			try {
				return readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8").includes(key);
			} catch {
				return false;
			}
		},
		(seen) => seen,
		`the agent to get ${key}`,
		20_000,
	);
const row = async (id: string) =>
	(await pl.prisma()).thread.findUniqueOrThrow({
		where: { id },
		select: { status: true, stopRequestedAt: true, lastTurnOutcome: true },
	});

describe("A stop approved after the run went on to the next message", () => {
	it("leaves that message's turn running and says the meant turn has ended", async () => {
		const [a, b] = [word(), word()];
		const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-held ${a}`, harness: "opencode" },
		});
		await got(a);
		// A thread asks to stop only one it can read: one of its own project.
		const repositoryId = await project("shared");
		await set(id, { repositoryId });
		const me = await thread("Caller", { status: "running", accessLevel: "supervised", repositoryId });
		const asked = await call(me, "pl_thread_stop", { requestId: `stop-${randomUUID()}`, threads: [id] });
		expect(asked.value).toMatchObject({ status: "pending_approval" });
		const jobOf = async () => (await pl.prisma()).job.findUniqueOrThrow({ where: { threadId: id } });
		const before = await jobOf();
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: `next ${b}`, mode: "queue" } });
		releaseRun(a, pl.fakeState);
		await got(b);
		// The same claim carries both messages: no new job tells them apart.
		expect((await jobOf()).claimedAt).toEqual(before.claimedAt);

		const card = (await (await pl.prisma()).pendingAction.findFirstOrThrow({ where: { callerId: me } }));
		await pl.api(`${threadPath(me)}/asks/${card.askId}`, {
			method: "POST",
			body: { askId: card.askId, answer: { kind: "permission", decision: "approve" } },
		});
		const done = await eventually(
			async () => (await pl.prisma()).pendingAction.findUniqueOrThrow({ where: { id: card.id } }),
			(r) => r.state === "done" || r.state === "failed",
			"the approved stop to run",
			15_000,
		);

		expect(await row(id)).toMatchObject({ status: "running", stopRequestedAt: null });
		expect(JSON.parse(done.result as string)).toMatch(
			new RegExp(`^1 skipped\\.\\n- skipped · ${short(id)} .* · that turn has ended and a newer one runs$`),
		);
		releaseRun(b, pl.fakeState);
		await eventually(async () => (await row(id)).status, (s) => s === "completed", "the second turn to end", 20_000);
	});
});
