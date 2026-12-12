// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, rmSync } from "node:fs";
import type { CanonicalEvent, RestartSummary } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeEffects } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	type FakeAlertmanager,
	startFakeAlertmanager,
} from "../../../../scripts/fakes/fake-alertmanager.mjs";
import {
	eventually,
	type Investigation,
	ScenarioApp,
} from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 184_000 }); // slowest test 61277 ms; 3x, rounded up to the second, at least 5 s (#1154)

/** One step (an alert's run, a resumed run's end) takes 1-5 s here and up to 30 s with 8 busy loops on 4 cores (#937). */
const STEP_MS = 90_000;
/** A walk waits on up to five steps. */
const WALK_TEST_MS = 5 * STEP_MS;

const pl = new ScenarioApp();
let am: FakeAlertmanager;

beforeAll(async () => {
	am = await startFakeAlertmanager();
	await pl.boot();
}, 2 * STEP_MS);
afterAll(async () => {
	await am.close();
	await pl.dispose();
});

interface Run extends Investigation {
	endReason?: string | null;
	acpSessionId?: string | null;
	cut?: { turnId: string; cause: string } | null;
	workspace?: { cwd: string; repos: Array<{ dir: string }> } | null;
}
type OperatorMessage = Extract<CanonicalEvent, { kind: "operator_message" }>;

const ended = <T extends Investigation>(r: T) => !["pending", "running"].includes(r.status);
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

/** The alert starts a run on its own at critical; `session` picks the scripted agent. */
async function work(service: string, session: string) {
	await pl.serviceWithRepo(service);
	const alert = am.fire({
		labels: {
			alertname: `${service} fake-session:${session}`,
			service,
			severity: "critical",
		},
		annotations: { summary: `${service} is slow` },
	});
	expect(
		(await am.post(pl.webhookUrl, pl.webhookToken, { only: [alert.fingerprint] }))
			.status,
	).toBeLessThan(300);
	const [incident] = await eventually(
		() => pl.incidentFor(alert.fingerprint),
		(found) => found.length === 1,
		`the ${service} incident`,
		STEP_MS,
	);
	const [started] = await eventually(
		() => pl.investigations(incident.id),
		(runs) => runs.length === 1,
		`the ${service} run`,
		STEP_MS,
	);
	await heldAtTool(started.id);
	return started.id;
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
async function restart(): Promise<void> {
	await pl.ranSince(new Date(Date.now() - 10 * 60_000));
	await pl.stop();
	await pl.boot();
}

/** The 30 s wait for the alert catch-up is not what a scenario is about (#981). */
async function pullIn(id: string): Promise<void> {
	const db = await pl.prisma();
	await db.job.updateMany({
		where: { investigationId: id, status: "pending" },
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
		await pl.serviceWithRepo("asking");
		const alert = am.fire({
			labels: {
				alertname: "asking fake-session:ask-restart",
				service: "asking",
				severity: "medium",
			},
		});
		await am.post(pl.webhookUrl, pl.webhookToken, { only: [alert.fingerprint] });
		const [incident] = await eventually(
			() => pl.incidentFor(alert.fingerprint),
			(found) => found.length === 1,
			"the asking incident",
			STEP_MS,
		);
		await pl.api(`/incidents/${incident.id}/investigate`, {
			method: "POST",
			body: { accessLevel: "supervised" },
		});
		const [started] = await eventually(
			() => pl.investigations(incident.id),
			(runs) => runs.length === 1,
			"the asking run",
			STEP_MS,
		);
		const id = started.id;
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

// #1334: OpenCode holds its Ask-always rules in its launch config, not its session, so a resumed
// process without them runs the cut command unasked. This fake asks only when the config says so.
describe("Walk #1334: a resumed turn never runs a call its closed ask was gating", () => {
	it("Given OpenCode in Ask always and a thread started at the settings' level, When PrismaLens restarts with its ask pending, Then the resumed agent asks again and runs nothing until that ask is approved", async () => {
		const probes = () =>
			fakeEffects(pl.fakeState)
				.filter((e) => e.toolCallId.startsWith("call_probe_"))
				.map((e) => e.toolCallId);
		const before = (await pl.api<{ harness: string }>("/settings/harness")).harness;
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode", accessLevels: { opencode: "supervised" } } });
		try {
			await pl.serviceWithRepo("probing");
			const alert = am.fire({
				labels: { alertname: "probing fake-session:opencode-ask-restart", service: "probing", severity: "medium" },
			});
			await am.post(pl.webhookUrl, pl.webhookToken, { only: [alert.fingerprint] });
			const [incident] = await eventually(() => pl.incidentFor(alert.fingerprint), (found) => found.length === 1, "the probing incident", STEP_MS);
			// No level on the start: the run takes the settings' level, as a thread the composer starts does.
			await pl.api(`/incidents/${incident.id}/investigate`, { method: "POST", body: {} });
			const [started] = await eventually(() => pl.investigations(incident.id), (runs) => runs.length === 1, "the probing run", STEP_MS);
			const id = started.id;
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

describe("Walk #981: runs a restart cut off are taken up again", () => {
	it("Given a run working, When PrismaLens stops and starts, Then its row is held pending as interrupted until it resumes", async () => {
		const id = await work("held", "live-resume");

		await restart();

		expect((await run(id)).status).toBe("pending");
		// The API shows endReason on a failed run only; the pending row holds it (#981).
		expect(
			(await (await pl.prisma()).investigation.findUnique({ where: { id } }))
				?.endReason,
		).toBe("interrupted");

		// Let it end, so a later case's restart does not resume it again.
		await pullIn(id);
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
			where: { investigationId: id },
		});
		expect(job?.status).toBe("cancelled");
		expect(restartMessages(await eventsOf(id))).toEqual([]);
		expect((await summary()).resumed.map((r) => r.investigationId)).not.toContain(id);
	}, WALK_TEST_MS);

	it("Given a run whose workspace was deleted, When PrismaLens restarts, Then the run resumes in a rebuilt one", async () => {
		const id = await work("gone", "live-resume");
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

	it("Given four incidents each with a working run, When PrismaLens restarts once, Then all four resume within the dispatch cap of three", async () => {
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
		await restart();
		const rows = await Promise.all(ids.map(run));
		expect(rows.map((r) => r.status)).toEqual([
			"pending",
			"pending",
			"pending",
			"pending",
		]);
		expect((await summary()).resumed.map((r) => r.investigationId).sort()).toEqual(
			[...ids].sort(),
		);

		const db = await pl.prisma();
		await db.job.updateMany({
			where: { investigationId: { in: ids }, status: "pending" },
			data: { runAt: new Date() },
		});
		await pl.tick();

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
			await restart();
			expect((await run(id)).status).toBe("pending");
			await pullIn(id);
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

		await pl.api("/settings/harness", {
			method: "PATCH",
			body: { resumeAfterRestart: true },
		});
	}, WALK_TEST_MS);
});
