// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, rmSync } from "node:fs";
import type { CanonicalEvent, RestartSummary } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeEffects } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	eventually,
	type Thread,
	ScenarioApp,
} from "./support/scenario-app.js";
import { threadPath } from "@prismalens/wire/thread-paths";

vi.setConfig({ testTimeout: 184_000 }); // slowest test 61277 ms; 3x, rounded up to the second, at least 5 s (#1154)

/** One step (a thread's first run, a resumed run's end) takes 1-5 s here and up to 30 s with 8 busy loops on 4 cores (#937). */
const STEP_MS = 90_000;
/** A walk waits on up to five steps. */
const WALK_TEST_MS = 5 * STEP_MS;

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 2 * STEP_MS);
afterAll(async () => {
	await pl.dispose();
});

interface Run extends Thread {
	endReason?: string | null;
	acpSessionId?: string | null;
	cut?: { turnId: string; cause: string } | null;
	workspace?: { cwd: string; repos: Array<{ dir: string }> } | null;
}
type OperatorMessage = Extract<CanonicalEvent, { kind: "operator_message" }>;

const ended = <T extends Thread>(r: T) => !["pending", "running"].includes(r.status);
const run = (id: string) => pl.api<Run>(`${threadPath(id)}`);

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	const all: CanonicalEvent[] = [];
	let cursor: number | undefined;
	do {
		const page = await pl.api<{
			events: CanonicalEvent[];
			nextCursor: number | null;
		}>(`${threadPath(id)}/events?limit=200${cursor === undefined ? "" : `&cursor=${cursor}`}`);
		all.push(...page.events);
		cursor = page.nextCursor ?? undefined;
	} while (cursor !== undefined);
	return all;
}

const restartMessages = (events: CanonicalEvent[]): OperatorMessage[] =>
	events.filter(
		(e): e is OperatorMessage =>
			e.kind === "operator_message" && Boolean(e.via?.restart),
	);

async function work(service: string, session: string) {
	const id = await pl.startChat(`${service} fake-session:${session}`, "auto");
	await heldAtTool(id);
	return id;
}

/** The scripted agent has run its first tool and now waits for a release. */
const heldAtTool = (id: string) =>
	eventually(
		() => eventsOf(id),
		(events) =>
			events.some(
				(e) => e.kind === "tool_result" && e.result.toolCallId === "toolu_live",
			),
		"the run to reach its held step",
		STEP_MS,
	);

/** Stop and start PrismaLens; it ran long enough not to read as a boot loop. */
async function restart(beforeDispatch?: () => Promise<void>): Promise<void> {
	await pl.ranSince(new Date(Date.now() - 10 * 60_000));
	await pl.stop();
	await pl.boot({ pauseDispatch: !!beforeDispatch });
	if (beforeDispatch) {
		const admission = await pl.admission();
		try {
			await beforeDispatch();
		} finally {
			admission.restore();
		}
	}
}

/** The 30 s wait for the schedule catch-up is not what a scenario is about (#981). */
async function pullIn(id: string): Promise<void> {
	const db = await pl.prisma();
	await db.job.updateMany({
		where: { threadId: id, status: "pending" },
		data: { runAt: new Date() },
	});
	await pl.tick();
}

type PermissionAsk = Extract<CanonicalEvent, { kind: "permission_ask" }>;
const asksOf = (events: CanonicalEvent[]): PermissionAsk[] =>
	events.filter((e): e is PermissionAsk => e.kind === "permission_ask");
/** How each ask with `askId` ended, in order: one entry per terminal event. */
const closesOf = (events: CanonicalEvent[], askId: string): string[] =>
	events.flatMap((e) =>
		e.kind === "permission_answer" && e.askId === askId ? [e.outcome] : [],
	);
const approve = (id: string, askId: string) =>
	pl.fetchAs("POST", `${threadPath(id)}/asks/${askId}`, {
		decision: "approve",
	});
const openAsks = async (id: string): Promise<string[]> =>
	(
		await pl.api<{ asks: { ask: { threadId: string; askId: string }; ended?: boolean }[] }>(
			"/threads/asks",
		)
	).asks
		.filter((a) => a.ask.threadId === id && !a.ended)
		.map((a) => a.ask.askId);
/** The writes the fake agent carried out for `ask-restart`, one per allowed call. */
const effects = () =>
	fakeEffects(pl.fakeState)
		.filter((e) => e.toolCallId === "toolu_write")
		.map((e) => e.toolCallId);

const summary = () => pl.api<NonNullable<RestartSummary>>("/restart");

// #1365: a restart closes every pending ask; Windows resumes this one, so the row runs there too.
describe("Walk #1365: an ask a restart cut off is closed, and only a fresh one authorizes", () => {
	it("Given a pending approval, When PrismaLens restarts in order, Then the old ask closes once as restarted and refuses replies, and only the fresh ask authorizes one effect", async () => {
		const id = await pl.startChat("asking fake-session:ask-restart");
		const [old] = asksOf(
			await eventually(
				() => eventsOf(id),
				(events) => asksOf(events).length === 1,
				"the ask to be raised",
				STEP_MS,
			),
		);

		await restart();
		await pullIn(id);

		const raised = await eventually(
			() => eventsOf(id),
			(all) => asksOf(all).length === 2,
			"the resumed agent to ask again",
			STEP_MS,
		);
		const [, fresh] = asksOf(raised);
		expect(fresh.askId).not.toBe(old.askId);
		expect(fresh.toolCallId).toBe(old.toolCallId);
		expect(closesOf(raised, old.askId)).toEqual(["restarted"]);
		expect(restartMessages(raised).map((m) => m.text)).toEqual([
			expect.stringContaining(
				"Your request to write /tmp/pl-restart-probe.txt was closed unanswered because PrismaLens stopped",
			),
		]);
		expect((await approve(id, old.askId)).status).toBe(409);
		expect(await openAsks(id)).toEqual([fresh.askId]);
		expect(effects()).toEqual([]);

		expect((await approve(id, fresh.askId)).status).toBe(200);
		expect((await approve(id, fresh.askId)).status).toBe(409);
		const done = await eventually(
			() => run(id),
			ended,
			"the run to end",
			STEP_MS,
		);
		expect(done.status).toBe("completed");
		const all = await eventsOf(id);
		expect(closesOf(all, old.askId)).toEqual(["restarted"]);
		expect(closesOf(all, fresh.askId)).toEqual(["approved"]);
		expect(effects()).toEqual(["toolu_write"]);
	}, WALK_TEST_MS);
});

// #1334: a resumed OpenCode process runs the cut command unasked unless the reopened session gets
// its Ask-always rules again. This fake asks only when the session's rules or its config say so.
describe("Walk #1334: a resumed turn never runs a call its closed ask was gating", () => {
	it("Given OpenCode in Ask always and a supervised thread, When PrismaLens restarts with its ask pending, Then the resumed agent asks again and runs nothing until that ask is approved", async () => {
		const probes = () =>
			fakeEffects(pl.fakeState)
				.filter((e) => e.toolCallId.startsWith("call_probe_"))
				.map((e) => e.toolCallId);
		const before = (await pl.api<{ harness: string }>("/settings/harness")).harness;
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode", accessLevels: { opencode: "supervised" } } });
		try {
			const id = await pl.startChat("probing fake-session:opencode-ask-restart");
			const [old] = asksOf(await eventually(() => eventsOf(id), (events) => asksOf(events).length === 1, "the probe's ask", STEP_MS));

			await restart();
			await pullIn(id);

			const raised = await eventually(
				() => eventsOf(id),
				(all) => asksOf(all).length === 2 || all.some((e) => e.kind === "tool_result" && e.result.toolCallId === "call_probe_2"),
				"the resumed agent to ask again or run the probe",
				STEP_MS,
			);
			expect(probes()).toEqual([]);
			const [, fresh] = asksOf(raised);
			expect(fresh?.toolCallId).toBe("call_probe_2");
			expect(closesOf(raised, old.askId)).toEqual(["restarted"]);

			expect((await approve(id, fresh.askId)).status).toBe(200);
			await eventually(() => run(id), ended, "the run to end", STEP_MS);
			expect(probes()).toEqual(["call_probe_2"]);
		} finally {
			await pl.api("/settings/harness", { method: "PATCH", body: { harness: before } });
		}
	}, WALK_TEST_MS);
});

describe("a start with dispatch paused", () => {
	it("Given a job already due, When PrismaLens starts paused, Then it stays pending until dispatch is released, and then runs", async () => {
		(await pl.admission()).drain();
		const id = await pl.startChat("due-at-start fake-session:success", "auto");
		const db = async () => (await pl.prisma()).job;
		await (await db()).updateMany({ where: { threadId: id }, data: { runAt: new Date(0) } });
		const statuses = async () =>
			(await (await db()).findMany({ where: { threadId: id }, select: { status: true } })).map((j) => j.status);

		let paused: string[] = [];
		await restart(async () => {
			await pl.tick();
			paused = await statuses();
		});

		expect(paused).toEqual(["pending"]);
		expect((await eventually(() => run(id), ended, "the released run to end", STEP_MS)).status).toBe("completed");
	});
});

describe("Walk #981: runs a restart cut off are taken up again", () => {
	it("Given a run working, When PrismaLens stops and starts, Then its row is held pending as interrupted until it resumes", async () => {
		const id = await work("held", "live-resume");

		await restart(async () => {
			expect((await run(id)).status).toBe("pending");
			// The API shows endReason on a failed run only; the pending row holds it (#981).
			expect(
				(await (await pl.prisma()).thread.findUnique({ where: { id } }))
					?.endReason,
			).toBe("interrupted");
		});

		// Let it end, so a later case's restart does not resume it again.
		const resumed = await eventually(
			() => run(id),
			ended,
			"the resumed run to end",
			STEP_MS,
		);
		expect(resumed.status).toBe("completed");
	}, WALK_TEST_MS);

	it("Given a run the operator stopped, When PrismaLens restarts, Then it stays cancelled and nothing runs", async () => {
		const id = await work("stopped", "live-resume");
		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
		await eventually(() => run(id), (r) => r.status === "cancelled", "the run to cancel", STEP_MS);

		await restart();
		await pullIn(id);
		await new Promise((r) => setTimeout(r, 3_000));

		expect((await run(id)).status).toBe("cancelled");
		const job = await (await pl.prisma()).job.findUnique({
			where: { threadId: id },
		});
		expect(job?.status).toBe("cancelled");
		expect(restartMessages(await eventsOf(id))).toEqual([]);
		expect((await summary()).resumed.map((r) => r.threadId)).not.toContain(id);
	}, WALK_TEST_MS);

	it("Given a run whose workspace was deleted, When PrismaLens restarts, Then the run resumes in a rebuilt one", async () => {
		const project = await pl.api<{ id: string }>("/repositories/source", {
			method: "POST",
			body: { source: pl.localRepo("gone") },
		});
		const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId: project.id },
				text: "gone fake-session:live-resume",
				accessLevel: "auto",
			},
		});
		await heldAtTool(id);
		const { workspace } = await run(id);
		const dirs = [workspace?.cwd, ...(workspace?.repos.map((r) => r.dir) ?? [])];
		expect(dirs.some(Boolean)).toBe(true);

		await pl.ranSince(new Date(Date.now() - 10 * 60_000));
		await pl.stop();
		for (const dir of new Set(dirs))
			if (dir) rmSync(dir, { recursive: true, force: true });
		expect(dirs.some((d) => d && existsSync(d))).toBe(false);
		await pl.boot();

		await pullIn(id);

		const [message] = await eventually(
			async () => restartMessages(await eventsOf(id)),
			(found) => found.length === 1,
			"the restart message",
			STEP_MS,
		);
		expect(message.text).toContain(
			"was removed while PrismaLens was stopped and has been rebuilt",
		);
		const done = await eventually(() => run(id), ended, "the run to end", STEP_MS);
		expect(done.status).toBe("completed");
	}, WALK_TEST_MS);

	it("Given four threads each with a working run, When PrismaLens restarts once, Then all four resume within the dispatch cap of three", async () => {
		const cap = 3;
		const setTotal = (total: number | null) =>
			pl.api("/settings/harness", { method: "PATCH", body: { concurrency: { total } } });
		const ids = [
			await work("many-a", "live-resume"),
			await work("many-b", "live-resume"),
			await work("many-c", "live-resume"),
			await work("many-d", "live-resume"),
		];

		// Set once all four are working, so only the resumes meet the cap.
		await setTotal(cap);
		await restart(async () => {
			const rows = await Promise.all(ids.map(run));
			expect(rows.map((r) => r.status)).toEqual([
				"pending",
				"pending",
				"pending",
				"pending",
			]);
			expect((await summary()).resumed.map((r) => r.threadId).sort()).toEqual(
				[...ids].sort(),
			);
		});

		let peak = 0;
		await eventually(
			async () => {
				const now = await Promise.all(ids.map(run));
				peak = Math.max(peak, now.filter((r) => r.status === "running").length);
				return now;
			},
			(now) => now.every((r) => r.status === "completed"),
			"all four runs to finish",
			STEP_MS,
		);
		expect(peak).toBe(cap);
		await setTotal(null);
	}, WALK_TEST_MS);

	it("Given a run PrismaLens stops during every resume, When it starts a fourth time, Then the run is failed as not resumed", async () => {
		const id = await work("looping", "live-stuck");

		for (let boot = 1; boot <= 3; boot++) {
			await restart(async () => {
				expect((await run(id)).status).toBe("pending");
			});
			await eventually(
				async () => restartMessages(await eventsOf(id)),
				(found) => found.length === boot,
				`resume ${boot} to start`,
				STEP_MS,
			);
		}
		await restart();

		const stopped = await run(id);
		expect(stopped.status).toBe("failed");
		expect(stopped.endReason).toBe("interrupted");
		expect(stopped.error).toMatch(
			/^Not resumed: PrismaLens stopped again during each of the last 3 resumes/,
		);
	}, WALK_TEST_MS);

	it("Given Resume after a restart is off, When PrismaLens restarts, Then the run is failed until the operator resumes it", async () => {
		const id = await work("switched", "live-resume");
		await pl.api("/settings/harness", {
			method: "PATCH",
			body: { resumeAfterRestart: false },
		});

		await restart();
		const left = await run(id);
		expect(left.status).toBe("failed");
		expect(left.endReason).toBe("interrupted");
		expect(left.error).toBe("Not resumed: Resume after a restart is off in Settings.");
		expect(left.cut?.cause).toBe("restart");

		await pl.api(`${threadPath(id)}/resume`, {
			method: "POST",
			body: { turnId: left.cut?.turnId },
		});
		const done = await eventually(() => run(id), (r) => r.status === "completed", "the resumed run to end", STEP_MS);
		expect(done.status).toBe("completed");
		const [message] = restartMessages(await eventsOf(id));
		expect(message.via?.restart?.by).toBe("operator");
		expect(message.text).not.toContain("ALERTS_WHILE_STOPPED");

		await pl.api("/settings/harness", {
			method: "PATCH",
			body: { resumeAfterRestart: true },
		});
	}, WALK_TEST_MS);
});
