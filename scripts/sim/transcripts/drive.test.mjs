// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	saveRecording,
	writeControl,
	writeProgress,
} from "../../fakes/replay-player.mjs";
import { driveReplay } from "./drive.mjs";

const THREAD = "thread-1";
const SESSION = "session-1";
const DEADLINE = 8000;

const chunk = (at) => ({
	at,
	update: {
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text: "Looking." },
	},
});
const recording = {
	name: "rec-00000000000a",
	title: "Slow kettles",
	prompt: "Go",
	replay: [
		{
			message: "Go",
			startedAt: "2026-01-05T09:00:00.000Z",
			end: "end_turn",
			frames: [1, 2, 3, 4, 5].map(chunk),
		},
	],
};

/** `promise`, or a failure naming what never happened. */
function within(promise, what) {
	const timer = new AbortController();
	return Promise.race([
		promise,
		sleep(DEADLINE, undefined, { signal: timer.signal }).then(() => {
			throw new Error(`timed out waiting for ${what}`);
		}),
	]).finally(() => timer.abort());
}

/**
 * A replay held part way through its turn, against a fake app. `look(n)` is the status the n-th
 * read of the thread finds, counted from 1; it throws for an app that is down.
 */
async function stalled(t, look, control = {}) {
	const dir = mkdtempSync(join(tmpdir(), "replay-drive-"));
	const progress = (frame, state) =>
		writeProgress(dir, SESSION, {
			recording: recording.name,
			turn: 0,
			frame,
			state,
		});
	await saveRecording(dir, recording);
	await writeControl(
		dir,
		{ speed: 0, maxGapMs: null, paused: false, jump: null, ...control },
		SESSION,
	);
	await progress(4, "held");

	let reads = 0;
	let finished = false;
	const waiting = [];
	const api = async (path) => {
		if (path === `/threads/${THREAD}`) {
			reads += 1;
			for (const w of waiting) if (reads >= w.count) w.resolve();
			const status = finished ? "completed" : look(reads);
			return { status, title: recording.title };
		}
		if (path === "/threads/asks") return { asks: [] };
		if (path.startsWith(`/threads/${THREAD}/events`))
			return { events: [], nextCursor: null };
		return {};
	};
	const driving = driveReplay({
		api,
		dir,
		replay: { thread: THREAD, session: SESSION, recording },
		lookMs: 20,
	});
	driving.catch(() => {});

	const finish = async () => {
		finished = true;
		await progress(recording.replay[0].frames.length, "done");
	};
	// A driver still running is ended before its dir goes, or the runner never exits.
	t.after(async () => {
		await finish();
		await within(driving, "the driver to end").catch(() => {});
		rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
	});

	return {
		driving,
		finish,
		/** Resolves once the thread was read `count` times; rejects if the driver rejects first. */
		looked: (count) =>
			within(
				Promise.race([
					new Promise((resolve) => waiting.push({ count, resolve })),
					driving.then(() => {
						throw new Error("the driver ended while the replay stood still");
					}),
				]),
				`${count} looks at the thread`,
			),
	};
}

test("a replay standing still on a thread found not live twice is rejected, naming where it stopped", async (t) => {
	const replay = await stalled(t, () => "completed");

	await assert.rejects(within(replay.driving, "the driver to reject"), {
		message: `thread ${THREAD} is completed and stopped playing at 1:4: the app did not resume it, so start the replay again`,
	});
});

test("one look finding the thread not live, then live again, does not reject", async (t) => {
	const replay = await stalled(t, (n) => (n === 3 ? "completed" : "running"));

	await replay.looked(8);
	await replay.finish();

	assert.equal(await within(replay.driving, "done"), "done");
});

test("looks that fail while the app is down count for nothing, and the driver goes on", async (t) => {
	const replay = await stalled(t, (n) => {
		if (n === 3) return "completed";
		if (n >= 4 && n <= 7) throw new Error("fetch failed");
		return "running";
	});

	await replay.looked(10);
	await replay.finish();

	assert.equal(await within(replay.driving, "done"), "done");
});

test("a replay paused on a live thread is waited for", async (t) => {
	const replay = await stalled(t, () => "running", { paused: true });

	await replay.looked(8);
	await replay.finish();

	assert.equal(await within(replay.driving, "done"), "done");
});
