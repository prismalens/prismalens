// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	clearQueue,
	pauseDispatch,
	readJobPayload,
	readThreadEvents,
	readThreadRow,
	rewriteStoredEvents,
	runPendingJobNow,
	runWakePass,
	sendAsPrismaLens,
	storeCronJob,
	storeWake,
	updateThreadJob,
} from "./support/helpers-threads.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 29_000 }); // slowest test 9360 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();
const STEP = 90_000;

/** A thread's message as a release before senders stored it: an envelope in the text, no origin. */
const HEADED = "[From Peer (/threads/p1), another thread, not the user]";
const envelope = (text: string) => `[Message from Peer (/threads/p1)] ${text}`;
const PEER = { kind: "thread", id: "p1", name: "Peer", link: "/threads/p1" };

beforeAll(async () => {
	await pl.boot();
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code" },
	});
}, 90_000);

afterAll(async () => {
	await pl.dispose();
});

const row = (id: string) => readThreadRow(pl, id);

const eventsOf = (id: string): Promise<CanonicalEvent[]> => readThreadEvents(pl, id);

/** Every prompt sent to any of this thread's agent sessions that holds `marker`. */
function promptsWith(marker: string): string[] {
	const log = join(pl.fakeState, "prompts.jsonl");
	if (!existsSync(log)) return [];
	return readFileSync(log, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) =>
			(JSON.parse(l) as { prompt: { text?: string }[] }).prompt
				.map((b) => b.text ?? "")
				.join(""),
		)
		.filter((t) => t.includes(marker));
}

const ended = (id: string) =>
	eventually(
		() => row(id),
		(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
		"the turn to end",
		STEP,
	);

async function finishedThread(): Promise<string> {
	const id = await pl.startChat(`Look at the pool ${Math.random()}`, "auto");
	await ended(id);
	return id;
}

const payloadOf = (id: string) => readJobPayload(pl, id);

/** Rewrites the thread's job to the old shape: no origin or parts anywhere, `text` as its follow-up. */
async function oldShape(id: string, text: string): Promise<void> {
	const { origin: _origin, resume, ...rest } = await payloadOf(id);
	const { origin: _o, parts: _p, asSent: _s, ...kept } = resume ?? {};
	await updateThreadJob(pl, id, {
			payload: JSON.stringify({
				...rest,
				resume: {
					mode: "queue",
					kind: "chat",
					restore: { status: "completed", completedAt: null, error: null },
					...kept,
					text,
				},
			}),
	});
}

/** Strips the sender from the thread's recorded messages and gives `from` the old envelope. */
async function oldEvents(id: string, from: string, to: string): Promise<void> {
	await rewriteStoredEvents(pl, id, (event) => {
		if (event.kind !== "operator_message" && event.kind !== "message_queued")
			return undefined;
		const { origin: _o, parts: _p, ...kept } = event;
		if (kept.text === from) kept.text = to;
		return kept;
	});
}

async function restart(): Promise<void> {
	await pl.ranSince(new Date(Date.now() - 10 * 60_000));
	await pl.stop();
	await pl.boot();
}

async function pullIn(id: string): Promise<void> {
	await runPendingJobNow(pl, id);
}

const headers = (prompt: string) => prompt.split("[From ").length - 1;

describe("Work stored before messages named their sender, after an upgrade", () => {
	it("a pending job claimed after boot delivers once, headed as the other thread", async () => {
		const id = await finishedThread();
		await pauseDispatch(pl);
		await sendAsPrismaLens(pl, 
			id,
			{ text: "upgrade-pending", origin: { kind: "system" } },
			"queue",
		);
		await oldShape(id, envelope("upgrade-pending"));
		expect((await row(id)).status).toBe("pending");

		await pl.stop();
		await pl.boot();
		await pullIn(id);
		await ended(id);

		expect(promptsWith("upgrade-pending")).toEqual([
			`${HEADED}\nupgrade-pending`,
		]);
		expect(
			(await eventsOf(id)).flatMap((e) =>
				e.kind === "operator_message" && e.text === "upgrade-pending"
					? [e.origin]
					: [],
			),
		).toEqual([PEER]);
	});

	it("boot recovery of a cut turn quotes the message once, headed as the other thread", async () => {
		const id = await pl.startChat("Held fake-session:live-resume", "auto");
		await eventually(
			() => eventsOf(id),
			(all) =>
				all.some(
					(e) => e.kind === "tool_result" && e.result.toolCallId === "toolu_live",
				),
			"the run to reach its held step",
			STEP,
		);
		await oldShape(id, envelope("upgrade-restart"));

		await restart();
		await pullIn(id);
		await ended(id);

		const prompts = promptsWith("upgrade-restart");
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toContain(`${HEADED}\nupgrade-restart`);
		expect(prompts[0]).not.toContain("[Message from");
		// The restart note is PrismaLens's and quotes the message under its own sender, once.
		expect(prompts[0]).toMatch(/^\[From PrismaLens, not the user\]\n/);
		expect((prompts[0] as string).split(HEADED)).toHaveLength(2);
		expect(headers(prompts[0] as string)).toBe(2);
		expect((await payloadOf(id)).resume.origin).toEqual(PEER);
	});

	it("Resume of a turn the provider cut sends the message once more, headed as the other thread", async () => {
		const hold = `upgrade-hold-${Date.now()}`;
		const id = await pl.startChat(`${hold} fake-session:provider-poison-held`, "auto");
		await eventually(
			() => eventsOf(id),
			(all) => all.some((e) => e.kind === "tool_result"),
			"the first turn to reach its held step",
			STEP,
		);
		const poison = "PL-POISON upgrade-provider";
		await pl.api(`${threadPath(id)}/messages`, {
			method: "POST",
			body: { text: poison, mode: "queue" },
		});
		releaseRun(hold, pl.fakeState);
		const cut = await eventually(
			() => row(id),
			(r) => r.liveTurn === null && r.cutTurnId !== null,
			"the provider to cut the turn",
			STEP,
		);
		expect(cut.cutCause).toBe("provider");
		const { origin: _o, ...job } = await payloadOf(id);
		await updateThreadJob(pl, id, { payload: JSON.stringify(job) });
		await oldEvents(id, poison, envelope(poison));
		// The queue wasn't stored then.
		await clearQueue(pl, id);
		const before = promptsWith("upgrade-provider").length;
		expect(before).toBe(1);

		await pl.api(`${threadPath(id)}/resume`, {
			method: "POST",
			body: { turnId: cut.cutTurnId },
		});
		await eventually(
			async () => promptsWith("upgrade-provider"),
			(p) => p.length > before,
			"the resent prompt",
			STEP,
		);
		await ended(id);

		expect(promptsWith("upgrade-provider").slice(before)).toEqual([
			`${HEADED}\n${poison}`,
		]);
		const { resume } = await payloadOf(id);
		expect([resume.restart.cause, resume.text, resume.origin]).toEqual([
			"provider",
			poison,
			PEER,
		]);
	});

	it("a pending cron wake with no parts delivers once, from a schedule", async () => {
		const id = await finishedThread();
		const since = new Date(Date.now() - 60_000);
		const job = await storeCronJob(pl, {
				threadId: id,
				name: "nightly",
				prompt: "upgrade-cron",
				schedule: "0 0 1 1 *",
				recurring: true,
				nextAt: new Date(Date.now() + 86_400_000),
				pendingSince: since,
			});
		const wake = await storeWake(pl, {
				threadId: id,
				kind: "cron",
				at: new Date(Date.now() - 1000),
				reason: "Scheduled: nightly\nupgrade-cron",
				payload: JSON.stringify({
					from: "cron",
					jobs: [{ id: job.id, since: since.toISOString() }],
					units: 1,
				}),
			});
				await runWakePass(pl, new Date());
		await eventually(
			async () => promptsWith("upgrade-cron"),
			(p) => p.length >= 1,
			"the wake's prompt",
			STEP,
		);
		await ended(id);
		await runWakePass(pl, new Date());
		await ended(id);

		expect(promptsWith("upgrade-cron")).toEqual([
			"[From a schedule, not the user]\nScheduled: nightly\nupgrade-cron",
		]);
		expect(
			(await eventsOf(id)).flatMap((e) =>
				e.kind === "operator_message" && e.text.includes("upgrade-cron")
					? [e.origin]
					: [],
			),
		).toEqual([{ kind: "schedule", id: wake.id }]);
	});
});
