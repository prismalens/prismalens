// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	readProgress,
	saveRecording,
	writeControl,
} from "../../../../scripts/fakes/replay-player.mjs";
import {
	driveReplay,
	startReplay,
} from "../../../../scripts/sim/transcripts/drive.mjs";
import { fixtureThread } from "../../../../scripts/sim/transcripts/fixture.mjs";
import {
	findPoint,
	toRecording,
} from "../../../../scripts/sim/transcripts/recording.mjs";
import {
	comparable,
	recordingEvents,
} from "../../scripts/transcript-events.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });

const ANSWER = "I'll read the kettle log and the order queue side by side.";

const pl = new ScenarioApp();
const api: ScenarioApp["api"] = (path, init) => pl.api(path, init);
const { recording } = toRecording(fixtureThread());

beforeAll(async () => {
	await pl.boot();
	await saveRecording(pl.fakeState, recording);
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const live = (s: string) => ["pending", "running", "queued"].includes(s);

const status = async (id: string) =>
	(await api<{ status: string }>(threadPath(id))).status;

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	const page = await api<{
		events: CanonicalEvent[];
		nextCursor?: unknown;
	}>(`${threadPath(id)}/events?limit=200`);
	// One page holds the whole replay, so a comparison of it is a comparison of everything.
	expect(page.nextCursor ?? null).toBeNull();
	return page.events;
}

const start = (control: { paused?: boolean; jump?: unknown } = {}) =>
	startReplay({
		api,
		dir: pl.fakeState,
		recording,
		control: {
			speed: 0,
			maxGapMs: null,
			paused: false,
			jump: null,
			...control,
		},
	});

const drive = (replay: Awaited<ReturnType<typeof start>>, hold = false) =>
	driveReplay({ api, dir: pl.fakeState, replay, hold });

const heldAt = (state: "ask" | "output") =>
	start({ paused: true, jump: findPoint(recording, state) });

const messages = (events: CanonicalEvent[]) =>
	events.flatMap((e) => (e.kind === "operator_message" ? [e.text] : []));

/** How deep under the thread the step saying `text` sits; empty when none says it. */
const depthsOf = (events: CanonicalEvent[], text: string) =>
	events.flatMap((e) =>
		e.kind === "agent_step" && e.text === text ? [e.path.length] : [],
	);

describe("A recorded conversation replayed through the app", () => {
	it("Given the fixture, When it is replayed to the end, Then the stored events are the recording's", async () => {
		const replay = await start();

		expect(await drive(replay)).toBe("done");
		await eventually(
			() => status(replay.thread),
			(s) => !live(s),
			"the last turn to end",
		);
		const events = await eventsOf(replay.thread);

		expect(comparable(events)).toEqual(
			comparable(recordingEvents(recording, { runId: randomUUID() })),
		);
		expect(messages(events)).toEqual([
			"Orders at the tea shop are slow this morning. Find out why.",
			"Check the pour rate too, please.",
			"Fix the pour rate.",
			"Now descale kettle 0.",
			"Try the descaling once more.",
		]);
		const results = events.flatMap((e) =>
			e.kind === "tool_result" && e.path.length === 0 ? [e.result] : [],
		);
		const saying = (i: number, part: string) =>
			`${results[i]?.preview} ${results[i]?.error ?? ""}`.includes(part);
		expect([
			[saying(0, "export const queue = [];"), results[0]?.ok],
			[saying(1, "No such file or directory"), results[1]?.ok],
			[saying(2, "tea-shop kettle="), results[2]?.ok],
		]).toEqual([
			[true, true],
			[true, false],
			[true, true],
		]);
		expect(depthsOf(events, ANSWER)).toEqual([0]);
		expect(depthsOf(events, "Reading the kettle log.")).toEqual([1]);
		expect(depthsOf(events, "Kettle 0 needs descaling.")).toEqual([2]);
		expect(
			events.filter(
				(e) =>
					e.kind === "error" &&
					e.message.includes("The kettle controller closed the connection"),
			),
		).toHaveLength(1);
		expect(await status(replay.thread)).toBe("cancelled");
	});

	it("Given two copies, When they are driven at once, Then they store the same events", async () => {
		const first = await start();
		const second = await start();

		expect(await Promise.all([drive(first), drive(second)])).toEqual([
			"done",
			"done",
		]);
		for (const id of [first.thread, second.thread])
			await eventually(
				() => status(id),
				(s) => !live(s),
				"the last turn to end",
			);
		const one = await eventsOf(first.thread);
		const two = await eventsOf(second.thread);

		expect(second.thread).not.toBe(first.thread);
		expect(messages(one)).toHaveLength(5);
		expect(comparable(two)).toEqual(comparable(one));
	});

	it("Given a replay held at its ask, When nobody answers, Then it waits there, and it ends once released", async () => {
		const replay = await heldAt("ask");

		expect(await drive(replay, true)).toBe("held");
		const { asks } = await api<{
			asks: { ask: { threadId: string; title: string }; ended?: boolean }[];
		}>("/threads/asks");
		expect(
			asks
				.filter((a) => a.ask.threadId === replay.thread && !a.ended)
				.map((a) => a.ask.title),
		).toEqual(["Restart the kettle service"]);

		const before = (await eventsOf(replay.thread)).length;
		await new Promise((r) => setTimeout(r, 300));
		expect((await eventsOf(replay.thread)).length).toBe(before);

		await writeControl(
			pl.fakeState,
			{ paused: false, jump: null },
			replay.session,
		);
		expect(await drive(replay)).toBe("done");
	});

	it("Given a restart in the middle of turn 1, When PrismaLens is back, Then the replay finishes the turn and says its answer once", async () => {
		const replay = await heldAt("output");
		expect(await drive(replay, true)).toBe("held");

		await pl.stop();
		await writeControl(
			pl.fakeState,
			{ paused: false, jump: null },
			replay.session,
		);
		await pl.boot();

		const settled = () =>
			eventually(
				() => status(replay.thread),
				(s) => !live(s),
				"the thread to settle",
				10_000,
			);
		const progress = () => readProgress(pl.fakeState, replay.session);
		await settled();
		if ((await progress())?.state !== "done")
			await api(`${threadPath(replay.thread)}/messages`, {
				method: "POST",
				body: { text: "Go on." },
			});
		const end = await eventually(
			async () => progress(),
			(p) => p?.state === "done",
			"the replay to finish the turn",
			10_000,
		);
		await settled();

		expect(end?.turn).toBe(0);
		const said = (await eventsOf(replay.thread))
			.flatMap((e) => (e.kind === "agent_step" ? [e.text] : []))
			.join("\n");
		expect(said.split(ANSWER)).toHaveLength(2);
	});
});
