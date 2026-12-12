// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	type FakeAlertmanager,
	startFakeAlertmanager,
} from "../../../../scripts/fakes/fake-alertmanager.mjs";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { type AppClock, installAppClock } from "./support/app-clock.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 20_000 }); // slowest test 6666 ms; 3x, rounded up to the second, at least 5 s (#1154)

const MINUTE = 60_000;
/** Each wait stays under the 20 s test timeout, so a hang names its step. */
const END_MS = 15_000;

const pl = new ScenarioApp();
let am: FakeAlertmanager;
let appClock: AppClock;

beforeAll(async () => {
	am = await startFakeAlertmanager();
	await pl.boot();
	// One finished thread first, so the first test does not pay for the agent's and the app's cold start.
	const warm = await personThread("Warm up");
	await until(() => status(warm), (st) => !live(st), "the warm-up thread to end", 50_000);
	// The services an alert's runs belong to, made before the clock is faked.
	await pl.serviceWithRepo("ledger");
	await pl.serviceWithRepo("inventory");
	// The app's timers move on demand and with real time, so the 15-minute kill and the ask windows
	// arm under this clock; Prisma, Node and Date stay real, so no write sees time jump under it.
	appClock = installAppClock();
}, 60_000);

afterAll(async () => {
	appClock?.restore();
	await am.close();
	await pl.dispose();
});

const POLL_MS = 200;

/** Reads until `ok`; a sooner poll than the helper's 500 ms, within the 10-a-second throttle. */
async function until<T>(
	read: () => Promise<T>,
	ok: (value: T) => boolean,
	what: string,
	timeoutMs = END_MS,
	advanceMs = 0,
): Promise<T> {
	const end = performance.now() + timeoutMs;
	for (;;) {
		const value = await read();
		if (ok(value)) return value;
		if (performance.now() > end)
			throw new Error(`timed out waiting for ${what} (${appClock.pending()} app timers pending)`);
		if (advanceMs > 0) await appClock.tick(advanceMs);
		else await new Promise<void>((r) => setTimeout(r, POLL_MS));
	}
}

const live = (s: string) => ["pending", "running", "queued"].includes(s);

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	const page = await pl.api<{ events: CanonicalEvent[] }>(
		`${threadPath(id)}/events?limit=200`,
	);
	return page.events;
}

const kinds = (evs: CanonicalEvent[], kind: string) =>
	evs.filter((e) => e.kind === kind);

/** A thread a person starts from the composer: no subject, one first message. */
async function personThread(
	text: string,
	accessLevel?: "supervised",
): Promise<string> {
	const started = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text, ...(accessLevel ? { accessLevel } : {}) },
	});
	return started.investigationId;
}

async function status(id: string): Promise<string> {
	return (await pl.investigation(id)).status;
}

/** Past `minutes` of timers: what a launcher kill, a prompt timeout or an ask window would do. */
const pass = (minutes: number) => appClock.tick(minutes * MINUTE);

/** The turn has spoken: its first tool call is on the record, so the agent holds in the turn. */
function turnHeld(id: string, toolCallId: string) {
	return until(
		async () => (await eventsOf(id)).some((e) => e.kind === "tool_result" && (e.result as { toolCallId?: string })?.toolCallId === toolCallId),
		Boolean,
		"the turn to be under way",
		END_MS,
	);
}

describe("A thread a person started has no turn clock (#1334)", () => {
	it("Given a turn streaming past 15 minutes, When it goes on, Then it is not cut and it completes", async () => {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const id = await personThread(`Please look into books fake-session:live ${hold}`);
		await turnHeld(id, "toolu_live");

		// A kill or a prompt timeout at 15 minutes would have failed it here; the turn finishing proves neither fired.
		await pass(16);
		await pass(60);
		releaseRun(hold, pl.fakeState);
		const done = await until(
			() => pl.investigation(id),
			(i) => !live(i.status),
			"the turn to end",
		);
		expect(done.status).toBe("completed");
		const evs = await eventsOf(id);
		expect(kinds(evs, "error")).toEqual([]);
		expect(
			evs.some((e) => e.kind === "agent_step" && e.text.includes("Commit `d37d888` dropped an index")),
		).toBe(true);
		expect(kinds(evs, "session_opened")).toHaveLength(1);
	});

	it("Given a turn past 15 minutes, When the person presses Stop, Then it ends cancelled", async () => {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const id = await personThread(`Please look into the ledger fake-session:live ${hold}`);
		await turnHeld(id, "toolu_live");
		await pass(16);
		expect(await status(id)).toBe("running");

		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
		const stopped = await until(
			() => pl.investigation(id),
			(i) => !live(i.status),
			"Stop to end the turn",
		);
		expect(stopped.status).toBe("cancelled");
		releaseRun(hold, pl.fakeState);
	});
});

describe("An ask on a thread a person started waits for an answer (#1334)", () => {
	async function askedThread(name: string) {
		const id = await personThread(`Please look into ${name} fake-session:ask`, "supervised");
		const ask = await until(
			async () => (await eventsOf(id)).find((e) => e.kind === "permission_ask"),
			(e) => e !== undefined,
			"the agent's ask",
		);
		if (ask?.kind !== "permission_ask") throw new Error("no permission_ask");
		return { id, ask };
	}

	it("Given an ask held past 10 minutes, When the person answers, Then the same turn continues and completes", async () => {
		const { id, ask } = await askedThread("payments");
		expect(ask).not.toHaveProperty("expiresAt");
		expect(ask).not.toHaveProperty("clamped");
		expect(ask.title).toBe("Write /tmp/pl-ask-probe.txt");

		await pass(11);
		expect(kinds(await eventsOf(id), "permission_answer")).toEqual([]);

		const answered = await pl.api<{ outcome: string }>(`${threadPath(id)}/asks/${ask.askId}`, {
			method: "POST",
			body: { decision: "approve" },
		});
		expect(answered).toEqual({ outcome: "approved" });

		const done = await until(
			() => pl.investigation(id),
			(i) => !live(i.status),
			"the turn to complete",
		);
		expect(done.status).toBe("completed");
		const evs = await eventsOf(id);
		expect(kinds(evs, "permission_answer")).toMatchObject([{ askId: ask.askId, outcome: "approved" }]);
		expect(
			evs.some((e) => e.kind === "tool_result" && (e.result as { toolCallId?: string })?.toolCallId === "toolu_02"),
		).toBe(true);
		expect(
			evs.some((e) => e.kind === "agent_step" && e.text.includes("Commit `d37d888` dropped an index")),
		).toBe(true);
		expect(kinds(evs, "session_opened")).toHaveLength(1);
		expect(kinds(evs, "resumed")).toEqual([]);
		expect(kinds(evs, "error")).toEqual([]);
	});

	it("Given an ask held past 10 minutes, When the person presses Stop, Then the ask closes stopped and the thread is cancelled", async () => {
		const { id, ask } = await askedThread("billing");
		await pass(11);
		expect(await status(id)).toBe("running");

		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
		const stopped = await until(
			() => pl.investigation(id),
			(i) => !live(i.status),
			"Stop to end the thread",
		);
		expect(stopped.status).toBe("cancelled");
		expect(kinds(await eventsOf(id), "permission_answer")).toMatchObject([
			{ askId: ask.askId, outcome: "stopped" },
		]);
	});
});

// Alert runs take about 5.7 s here (webhook, agent spawn, kill); CI runs slower, so 30 s.
describe("An alert's run keeps the Unattended turn limit (#1334)", { timeout: 30_000 }, () => {
	/** An alert that starts its own run, which holds in its turn on `hold`. */
	async function alertRun(service: string, hold: string) {
		const alert = am.fire({
			labels: {
				alertname: `${service}Slow fake-session:live ${hold}`,
				service,
				severity: "critical",
			},
			annotations: { summary: `${service} latency` },
		});
		expect((await am.post(pl.webhookUrl, pl.webhookToken)).status).toBeLessThan(300);
		const [incident] = await until(
			() => pl.incidentFor(alert.fingerprint),
			(found) => found.length === 1,
			"an incident carrying the alert",
		);
		if (!incident) throw new Error("no incident");
		const [run] = await until(
			() => pl.investigations(incident.id),
			(runs) => runs.length === 1,
			"the run the alert started",
		);
		if (!run) throw new Error("no run");
		await turnHeld(run.id, "toolu_live");
		return run.id;
	}

	/** The stop the turn limit wrote, naming the limit that fired; written as the limit fires. */
	function limitStop(minutes: number) {
		const ms = minutes * MINUTE;
		return new RegExp(
			`^(ACP session/prompt timed out after ${ms}ms|harness exceeded its wall-clock limit \\(${ms}ms\\) and was killed.*)$`,
		);
	}
	const stoppedBy = (id: string, minutes: number) =>
		until(
			async () => kinds(await eventsOf(id), "error").map((e) => (e as { message: string }).message),
			(messages) => messages.some((m) => limitStop(minutes).test(m)),
			`the ${minutes}-minute limit's stop on the record`,
		);
	// The stop is proved above; the agent's shutdown tail waits on the fake clock, so it is run through.
	const ended = (id: string) =>
		until(() => pl.investigation(id), (i) => !live(i.status), "the stopped run to end", END_MS, 1_000);

	it("Given an alert's run past the default 15 minutes, When the limit passes, Then it ends failed as it does today", async () => {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const id = await alertRun("ledger", hold);
		await pass(14);
		expect(await status(id)).toBe("running");

		await pass(2);
		await stoppedBy(id, 15);
		const done = await ended(id);
		expect(done.status).toBe("failed");
		expect(done.error).toMatch(limitStop(15));
		releaseRun(hold, pl.fakeState);
	});

	it("Given the host set the limit to 5 minutes, When the alert's run passes it, Then it ends there", async () => {
		// As the host, through the settings route a click would call.
		const setLimit = (unattendedTurnMinutes: number | null) =>
			pl.api("/settings/harness", { method: "PATCH", body: { unattendedTurnMinutes } });
		await setLimit(5);
		try {
			const hold = `hold-${randomUUID().slice(0, 8)}`;
			const id = await alertRun("inventory", hold);
			await pass(4);
			expect(await status(id)).toBe("running");

			await pass(2);
			await stoppedBy(id, 5);
			const done = await ended(id);
			expect(done.status).toBe("failed");
			expect(done.error).toMatch(limitStop(5));
			releaseRun(hold, pl.fakeState);
		} finally {
			await setLimit(null);
		}
	});
});
