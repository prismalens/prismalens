// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as player from "./replay-player.mjs";

function tempDir(t) {
	const dir = mkdtempSync(join(tmpdir(), "replay-player-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

const chunk = (at, text) => ({
	at,
	update: {
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text },
	},
});
const turn = (frames, end = "end_turn") => ({
	message: "Go",
	startedAt: "2026-01-05T09:00:00.000Z",
	end,
	frames,
});
const FRAMES = [chunk(100, "a"), chunk(400, "b"), chunk(1400, "c")];

/**
 * Plays one turn on a clock only `sleep` moves. `control` and `cancelled` are read with the clock
 * and the number of frames sent; a player still sleeping at 60 s of it is stuck.
 */
async function play(played, { control = () => ({}), cancelled, ...opts } = {}) {
	let clock = 0;
	const sent = [];
	const reports = [];
	const result = await player.playTurn(played, {
		index: 0,
		control: () => ({
			speed: 1,
			maxGapMs: null,
			paused: false,
			jump: null,
			...control(clock, sent.length),
		}),
		emit: (frame) => {
			sent.push({ frame, clock });
		},
		progress: (report) => reports.push({ ...report, clock }),
		cancelled: () => cancelled?.(clock) ?? false,
		now: () => clock,
		sleep: async (ms) => {
			clock += ms;
			if (clock > 60_000) throw new Error("the player never finished");
		},
		...opts,
	});
	return {
		result,
		reports,
		clock,
		frames: sent.map((s) => s.frame),
		times: sent.map((s) => s.clock),
	};
}

/** Each wait, replaced by the expected one when it is no earlier and at most 20 ms late. */
const waits = (times, expected) =>
	times.map((time, i) => {
		const wait = time - (times[i - 1] ?? 0);
		return wait >= expected[i] && wait <= expected[i] + 20 ? expected[i] : wait;
	});

test("a recording is found by the longest prompt contained, equal prompts by the last chosen", async (t) => {
	const dir = tempDir(t);
	const recording = (name, prompt) => ({
		name,
		title: name,
		prompt,
		replay: [turn([chunk(1, "a")])],
	});
	const short = recording("rec-00000000000a", "Fix the kettle");
	const long = recording("rec-00000000000b", "Fix the kettle now");
	const twin = recording("rec-00000000000c", "Fix the kettle");

	assert.equal(await player.loadRecording(dir, short.name), null);
	await player.saveRecording(dir, short);
	await player.saveRecording(dir, long);
	await player.saveRecording(dir, twin);

	assert.deepStrictEqual(await player.loadRecording(dir, long.name), long);
	assert.equal(
		await player.recordingFor(dir, "Please: Fix the kettle now."),
		long.name,
	);
	assert.equal(await player.recordingFor(dir, "Paint the wall"), null);
	await player.chooseRecording(dir, short.name);
	assert.equal(await player.recordingFor(dir, "Fix the kettle"), short.name);
	await player.chooseRecording(dir, twin.name);
	assert.equal(await player.recordingFor(dir, "Fix the kettle"), twin.name);
});

test("control patches merge, a session's fields lie over the default's, and progress is kept per session", async (t) => {
	const dir = tempDir(t);
	const defaults = { speed: 1, maxGapMs: null, paused: false, jump: null };

	assert.deepStrictEqual(await player.readControl(dir), defaults);
	await player.writeControl(dir, { speed: 2, paused: true });
	await player.writeControl(dir, { maxGapMs: 50 });
	await player.writeControl(
		dir,
		{ paused: false, jump: { turn: 1, frame: 2 } },
		"s1",
	);

	const shared = { speed: 2, maxGapMs: 50, paused: true, jump: null };
	assert.deepStrictEqual(await player.readControl(dir), shared);
	assert.deepStrictEqual(await player.readControl(dir, "s2"), shared);
	assert.deepStrictEqual(await player.readControl(dir, "s1"), {
		speed: 2,
		maxGapMs: 50,
		paused: false,
		jump: { turn: 1, frame: 2 },
	});

	const progress = { turn: 1, frame: 3, state: "held" };
	assert.equal(await player.readProgress(dir, "s1"), null);
	await player.writeProgress(dir, "s1", progress);
	assert.deepStrictEqual(await player.readProgress(dir, "s1"), progress);
	assert.equal(await player.readProgress(dir, "s2"), null);
});

test("frames keep their order and wait their gap, divided by speed, capped, or not at all", async () => {
	const at = async (control) => {
		const run = await play(turn(FRAMES), { control: () => control });
		assert.deepStrictEqual(run.frames, FRAMES);
		assert.equal(run.result, "end_turn");
		return run.times;
	};
	const normal = await at({ speed: 1 });
	const double = await at({ speed: 2 });
	const capped = await at({ maxGapMs: 200 });
	const instant = await at({ speed: 0 });

	assert.deepStrictEqual(waits(normal, [100, 300, 1000]), [100, 300, 1000]);
	assert.deepStrictEqual(waits(double, [50, 150, 500]), [50, 150, 500]);
	assert.deepStrictEqual(waits(capped, [100, 200, 200]), [100, 200, 200]);
	assert.deepStrictEqual(instant, [0, 0, 0]);
});

test("`from` skips the frames already played and waits only the next gap", async () => {
	const run = await play(turn(FRAMES), { from: 2 });

	assert.deepStrictEqual(run.frames, [FRAMES[2]]);
	assert.deepStrictEqual(waits(run.times, [1000]), [1000]);
});

test("a pause holds before the next frame, reports held, and goes on once lifted", async () => {
	const run = await play(turn(FRAMES.slice(0, 2)), {
		index: 2,
		control: (clock, sent) => ({ paused: sent === 1 && clock < 1000 }),
	});
	const held = run.reports.find((r) => r.state === "held");

	assert.deepStrictEqual(run.frames, FRAMES.slice(0, 2));
	assert.deepStrictEqual([held?.turn, held?.frame], [2, 1]);
	assert.equal(run.times[1] >= 1000 && run.times[1] <= 1320, true);
	assert.deepStrictEqual(
		[run.reports[0].state, run.reports.at(-1).state],
		["playing", "done"],
	);
});

test("a jump sends the frames before its point at once while paused, and the end only past them", async () => {
	const paused = (frame) => (clock) => ({
		paused: clock < 5000,
		jump: { turn: 0, frame },
	});
	const middle = await play(turn(FRAMES), { control: paused(2) });
	const last = await play(turn(FRAMES), { control: paused(3) });
	const past = await play(turn(FRAMES), {
		control: () => ({ paused: true, jump: { turn: 0, frame: 4 } }),
	});

	assert.deepStrictEqual(middle.times.slice(0, 2), [0, 0]);
	assert.equal(middle.times[2] >= 5000 && middle.times[2] <= 6020, true);
	assert.deepStrictEqual(last.times, [0, 0, 0]);
	assert.equal(last.clock >= 5000 && last.clock <= 5020, true);
	assert.deepStrictEqual(past.frames, FRAMES);
	assert.deepStrictEqual([past.result, past.clock], ["end_turn", 0]);
});

test("each emit is awaited before the next frame, and a request is reported as asking before it goes out", async () => {
	const frames = [
		chunk(1, "a"),
		{ at: 2, ask: { toolCall: {}, answer: "approve", waitMs: 5 } },
		{
			at: 3,
			elicit: { message: "?", requestedSchema: {}, answer: null, waitMs: 5 },
		},
	];
	const log = [];
	await play(turn(frames), {
		control: () => ({ speed: 0 }),
		emit: async (frame) => {
			log.push(`sent ${frame.at}`);
			await new Promise((resolve) => setImmediate(resolve));
			log.push(`resolved ${frame.at}`);
		},
		progress: (report) => {
			if (report.state === "asking") log.push(`asking at ${report.frame}`);
		},
	});

	assert.deepStrictEqual(log, [
		"sent 1",
		"resolved 1",
		"asking at 1",
		"sent 2",
		"resolved 2",
		"asking at 2",
		"sent 3",
		"resolved 3",
	]);
});

test("a cancel part way resolves cancelled and no more frames go out", async () => {
	const run = await play(turn(FRAMES), {
		cancelled: (clock) => clock >= 200,
	});

	assert.equal(run.result, "cancelled");
	assert.deepStrictEqual(run.frames, [FRAMES[0]]);
	assert.equal(run.clock >= 200 && run.clock <= 220, true);
});

test("a stopped turn reports stopping and waits for the cancel, a failed one resolves its error", async () => {
	const stopped = await play(turn([FRAMES[0]], "cancelled"), {
		cancelled: (clock) => clock >= 800,
	});
	const end = { error: { code: -32603, message: "The kettle gave up" } };
	const failed = await play(turn([FRAMES[0]], end));

	assert.equal(stopped.result, "cancelled");
	assert.deepStrictEqual(stopped.frames, [FRAMES[0]]);
	assert.equal(
		stopped.reports.some((r) => r.state === "stopping" && r.clock < 800),
		true,
	);
	assert.equal(stopped.clock >= 800 && stopped.clock <= 820, true);
	assert.deepStrictEqual(failed.result, end);
});

test("the wait after a request leaves out the time its answer took, never below zero", async () => {
	const requests = {
		ask: { toolCall: {}, answer: "approve", waitMs: 14_000 },
		elicit: { message: "?", requestedSchema: {}, answer: null, waitMs: 14_000 },
	};
	const times = async (field, next, { from, ...control } = {}) => {
		const frames = [
			{ at: 6000, [field]: requests[field] },
			chunk(next, "a"),
			chunk(next + 3000, "b"),
		];
		const run = await play(turn(frames), { from, control: () => control });
		return run.times;
	};
	const all = async (field) => ({
		normal: await times(field, 25_000),
		double: await times(field, 25_000, { speed: 2 }),
		capped: await times(field, 25_000, { maxGapMs: 4000 }),
		longer: await times(field, 12_000),
		resumed: await times(field, 25_000, { from: 1 }),
	});
	const expected = {
		normal: [6000, 11_000, 14_000],
		double: [3000, 5500, 7000],
		capped: [4000, 8000, 11_000],
		longer: [6000, 6000, 9000],
		resumed: [5000, 8000],
	};

	assert.deepStrictEqual(await all("ask"), expected);
	assert.deepStrictEqual(await all("elicit"), expected);
});
