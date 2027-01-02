// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi, onTestFinished } from "vitest";
import {
	endRemovalUndoWindow,
	failRecordingRemovals,
	holdCronPass,
	overrideThreadSettings,
	readCronJob,
	readCronJobDefinitions,
	readQueuedMessageState,
	readThreadEvents,
	readWake,
	readWakes,
	reconcileCronFires,
	runCronPass,
	runTeardownPass,
	runWakePass,
	seedCronJob,
	seedThread,
	seedWake,
	waitForTurnEnd,
} from "./support/helpers-schedules.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { toolClient } from "./support/tool-client.js";
import { threadPath } from "@prismalens/wire/thread-paths";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 1121 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

describe("Cron job fire scenario (#1024 surface F)", () => {
	it("a cron job on a finished thread fires and resumes it with the job's prompt, from the schedule by name", async () => {
		const now = new Date();
		const promptText = "Inspect memory usage and error rates";
		const jobName = "nightly check";

		// Create finished thread
		const thread = await seedThread(pl, {
			status: "completed",
			harness: "claude-code",
			title: "Finished cron thread",
			lastTurnOutcome: "answered",
			workspace: JSON.stringify({
				layout: "single",
				cwd: pl.workspace,
				repos: [],
			}),
		});

		// Create a due cron job on the finished thread
		const cronJob = await seedCronJob(pl, {
			threadId: thread.id,
			name: jobName,
			schedule: "0 0 * * *",
			prompt: promptText,
			recurring: true,
			nextAt: now,
		});

		// 1. Cron tick picks up the due job and schedules the cron wake
		await runCronPass(pl, now);

		const [scheduledWake = null] = await readWakes(pl, thread.id, { kind: "cron", state: "pending" });
		expect(scheduledWake).not.toBeNull();
		expect(scheduledWake?.reason).toBe(promptText);

		// 2. Session lifecycle fires the wake and resumes the finished thread
		await runWakePass(pl, now);

		// Wake marked done
		const wakeAfter = await readWake(pl, scheduledWake!.id);
		expect(wakeAfter?.state).toBe("done");

		// Thread resumed with the prompt text and completes
		await eventually(
			() => pl.api<{ status: string }>(`${threadPath(thread.id)}`),
			(i) => i.status === "completed",
			"the resumed cron turn to finish",
			30_000,
		);

		const events = await readThreadEvents(pl, thread.id);
		const msgEvent = events.find((e) => e.kind === "operator_message");
		expect(msgEvent).toBeDefined();
		const parsedEvent = (msgEvent ?? {}) as { text?: string; origin?: unknown };
		expect(parsedEvent.text).toBe(promptText);
		expect(parsedEvent.origin).toEqual({ kind: "schedule", id: cronJob.id, name: jobName });
	}, 90_000);

	it("a job that comes due as the wakes are looked at is sent on that beat, not the next", async () => {
		const thread = await seedThread(pl, { status: "completed", harness: "claude-code", title: "Same beat", lastTurnOutcome: "answered" });
		await seedCronJob(pl, { threadId: thread.id, name: "hourly", schedule: "0 * * * *", prompt: "Same beat", recurring: true, nextAt: new Date() });
		const { tick, kick, release, idle, restore } = await holdCronPass(pl);
		onTestFinished(restore);

		const ticked = tick();
		const kicked = kick();
		await vi.waitFor(() => expect(idle).toHaveBeenCalledOnce(), 3_000);
		release();
		await Promise.all([ticked, kicked]);

		const wakes = (await readWakes(pl, thread.id)).map(({ kind, state }) => ({ kind, state }));
		expect(wakes).toEqual([{ kind: "cron", state: "done" }]);
	});
});

describe("A schedule's waiting message the person deletes", () => {
	it("ends that fire without sending it, and the schedule sends again at its next time", async () => {
		const events = (id: string) => readThreadEvents(pl, id);
		const ended = (id: string) => waitForTurnEnd(pl, id);

		const id = await pl.startChat("BooksSlow fake-session:ask");
		const asked = await eventually(
			() => events(id),
			(es) => es.some((e) => e.kind === "permission_ask"),
			"the ask",
			30_000,
		);
		const ask = asked.find((e) => e.kind === "permission_ask");
		if (ask?.kind !== "permission_ask") throw new Error("no ask");

		const first = new Date();
		const job = await seedCronJob(pl, { threadId: id, name: "hourly", schedule: "0 * * * *", prompt: "Check the pool", recurring: true, nextAt: first });
		await runCronPass(pl, first);
		await runWakePass(pl, first);
		const [wake] = await readWakes(pl, id, { kind: "cron" });
		if (!wake) throw new Error("no cron wake");
		const waiting = async () =>
			(await pl.api<{ messages: { messageId: string }[] }>(`${threadPath(id)}/line`)).messages.map((m) => m.messageId);
		expect(await eventually(waiting, (ids) => ids.length > 0, "the waiting message", 10_000)).toEqual([wake.id]);

		expect(await pl.api(`${threadPath(id)}/messages/${wake.id}`, { method: "DELETE" })).toMatchObject({ state: "withdrawn" });
		await endRemovalUndoWindow(pl, wake.id);
		await pl.api(`${threadPath(id)}/asks/${ask.askId}`, { method: "POST", body: { decision: "approve" } });
		await ended(id);
		await runWakePass(pl, first);
		await runCronPass(pl, first);

		const sent = async () => (await events(id)).flatMap((e) => (e.kind === "operator_message" && e.messageId ? [[e.messageId, e.delivered]] : []));
		expect(await sent()).toEqual([]);
		const { pendingSince, nextAt, skipped } = (await readCronJob(pl, job.id))!;
		expect([pendingSince, skipped]).toEqual([null, 0]);
		const inbox = (await events(id)).flatMap((e) => (e.kind === "message_inbound" && e.messageId === wake.id ? [[e.state, e.line]] : []));
		expect(inbox.at(-1)).toEqual(["failed", "Not delivered: The message was removed"]);

		const next = nextAt as Date;
		await runCronPass(pl, next);
		await runWakePass(pl, next);
		await pl.tick();
		await ended(id);
		const [second] = await readWakes(pl, id, { kind: "cron", id: { not: wake.id } });
		if (!second) throw new Error("no second cron wake");
		expect(await sent()).toEqual([[second.id, true]]);
		expect(second.reason).toBe("Check the pool");
	}, 90_000);

	/** A thread waiting on an approval, with a schedule's message queued behind it and removed by the person. */
	const removedOne = async (opts: { unrecorded?: boolean } = {}) => {
		const events = () => readThreadEvents(pl, id);
		const id = await pl.startChat("BooksSlow fake-session:ask");
		const asked = await eventually(events, (es) => es.some((e) => e.kind === "permission_ask"), "the ask", 30_000);
		const ask = asked.find((e) => e.kind === "permission_ask");
		if (ask?.kind !== "permission_ask") throw new Error("no ask");
		const at = new Date();
		const job = await seedCronJob(pl, { threadId: id, name: "hourly", schedule: "0 * * * *", prompt: "Check the pool", recurring: true, nextAt: at });
		await runCronPass(pl, at);
		await runWakePass(pl, at);
		const [wake] = await readWakes(pl, id, { kind: "cron" });
		if (!wake) throw new Error("no cron wake");
		const mend = opts.unrecorded ? await failRecordingRemovals(pl) : () => {};
		onTestFinished(mend);
		expect(await pl.api(`${threadPath(id)}/messages/${wake.id}`, { method: "DELETE" })).toMatchObject({ state: "withdrawn" });
		await endRemovalUndoWindow(pl, wake.id);
		const causes = async () =>
			(await events()).flatMap((e) => (e.kind === "message_inbound" && e.messageId === wake.id ? [e.cause] : []));
		const approve = async () => {
			await pl.api(`${threadPath(id)}/asks/${ask.askId}`, { method: "POST", body: { decision: "approve" } });
			await waitForTurnEnd(pl, id);
		};
		const state = async () => (await readWake(pl, wake.id))?.state;
		/** How the removed message stands, and how often the agent got it. */
		const kept = async () => ({
			state: await readQueuedMessageState(pl, wake.id),
			said: (await events()).filter((e) => e.kind === "operator_message" && e.messageId === wake.id).length,
		});
		return { id, at, job, causes, state, kept, approve, mend };
	};

	const saysRemoved = (t: Awaited<ReturnType<typeof removedOne>>) =>
		eventually(t.causes, (c) => c.at(-1) === "removed", "the thread to say it was removed", 10_000);

	it("says it was removed when the thread is settled right after, through Undo's window and past it", async () => {
		const t = await removedOne();
		await t.approve();
		const { undoUntil } = await pl.api<{ undoUntil: string }>(`/threads/${t.id}/settle`, { method: "POST", body: { settled: true } });
		await runWakePass(pl, t.at);
		await saysRemoved(t);

		await runTeardownPass(pl, new Date(Date.parse(undoUntil) + 1));
		await runWakePass(pl, t.at);

		expect([(await t.causes()).at(-1), await t.state()]).toEqual(["removed", "skipped"]);
	}, 90_000);

	it("says it was removed when the thread is stopped right after", async () => {
		const t = await removedOne();
		await pl.api(`${threadPath(t.id)}/cancel`, { method: "POST" });
		await runWakePass(pl, t.at);
		await saysRemoved(t);
		expect(await t.state()).toBe("skipped");

		// Continue brings back what the Stop held, never what the person removed.
		await pl.api(`/threads/${t.id}/scheduled/resume`, { method: "POST" });
		await runCronPass(pl, t.at);
		await runWakePass(pl, t.at);
		expect(await t.kept()).toEqual({ state: "taken_back", said: 0 });
		expect((await readWakes(pl, t.id, { kind: "cron" })).length).toBe(1);
	}, 90_000);

	it("is looked at again when its removal could not be recorded", async () => {
		const t = await removedOne({ unrecorded: true });
		await runWakePass(pl, t.at);
		expect([(await t.causes()).includes("removed"), await t.state()]).toEqual([false, "pending"]);

		t.mend();
		await runWakePass(pl, t.at);
		expect([(await t.causes()).at(-1), await t.state()]).toEqual(["removed", "skipped"]);
	}, 90_000);

	it("doesn't cost the schedule its next time when that is the first pass after", async () => {
		const t = await removedOne();
		await t.approve();
		await runWakePass(pl, t.at);
		expect(await t.state()).toBe("skipped");

		const { nextAt } = (await readCronJob(pl, t.job.id))!;
		await runCronPass(pl, nextAt as Date);

		const { pendingSince, skipped } = (await readCronJob(pl, t.job.id))!;
		expect([pendingSince, skipped]).toEqual([nextAt, 0]);
	}, 90_000);
});

describe("A schedule whose agent is turned off", () => {
	it("keeps its one-time fire for later when the message was refused", async () => {
		const since = new Date();
		const thread = await seedThread(pl, { status: "completed", harness: "claude-code", title: "Off agent", lastTurnOutcome: "answered" });
		const job = await seedCronJob(pl, { threadId: thread.id, name: "once", schedule: "0 0 * * *", prompt: "Check once", recurring: false, nextAt: null, pendingSince: since });
		await seedWake(pl, {
			threadId: thread.id,
			kind: "cron",
			at: since,
			reason: "Check once",
			state: "skipped",
			doneAt: since,
			payload: JSON.stringify({ jobs: [{ id: job.id, since: since.toISOString() }], skipped: "Claude Code is off.", gaveUp: true }),
		});

		await reconcileCronFires(pl, thread.id, since);

		expect((await readCronJob(pl, job.id))?.pendingSince).toEqual(since);
	});
});

describe("Cron job limit", () => {
	it("of two creates at one below the limit, one is made and the other refused", async () => {
		const restore = await overrideThreadSettings(pl, JSON.stringify({ settleAfterDays: 3, cron: { jobs: 2 } }));
		try {
			const { id } = await seedThread(pl, { status: "completed", harness: "claude-code", title: "Cron limit thread", lastTurnOutcome: "answered" });
			const call = await toolClient(pl, id);
			const create = (name: string) => call("pl_cron_create", { name, schedule: "0 0 * * *", prompt: "Check memory", recurring: true });
			expect((await create("first")).isError).toBe(false);
			const answers = await Promise.all([create("second"), create("third")]);
			expect(answers.filter((x) => !x.isError)).toHaveLength(1);
			expect(answers.filter((x) => x.isError).map((x) => x.value)).toEqual([
				{ error: "limit_reached", message: "This thread already has 2 schedules, its limit.", next: "Delete one with `pl_cron_delete`." },
			]);
			const made = answers[0]?.isError ? "third" : "second";
			expect(answers.find((x) => !x.isError)?.value.name).toBe(made);
			const jobs = await readCronJobDefinitions(pl, id);
			const sent = { schedule: "0 0 * * *", prompt: "Check memory", recurring: true };
			expect(jobs).toEqual([{ name: "first", ...sent }, { name: made, ...sent }]);
		} finally {
			await restore();
		}
	});
});
