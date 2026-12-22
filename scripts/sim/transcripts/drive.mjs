// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Plays the person in a replay: opens the thread, sends each recorded message once the turn before it
// ended, answers what the agent asks and presses Stop where the person did.
import {
	chooseRecording,
	readControl,
	readProgress,
	writeControl,
} from "../../fakes/replay-player.mjs";

/**
 * @typedef {import("./recording.mjs").Recording} Recording
 * @typedef {import("../../fakes/replay-player.mjs").Control} Control
 * @typedef {(path: string, init?: { method?: string, body?: any }) => Promise<any>} Api
 * @typedef {{ thread: string, session: string, recording: Recording }} Replay
 */

const POLL_MS = 100;
const LIVE = ["pending", "queued", "running"];
const sleep = (/** @type {number} */ ms) =>
	new Promise((r) => setTimeout(r, ms));

/** Reads until `ok`, or fails by name after `timeoutMs`. @template T */
async function until(
	/** @type {() => T | Promise<T>} */ read,
	/** @type {(v: T) => unknown} */ ok,
	/** @type {string} */ what,
	timeoutMs = 60_000,
) {
	const end = performance.now() + timeoutMs;
	for (;;) {
		const value = await read();
		if (ok(value)) return value;
		if (performance.now() > end) throw new Error(`timed out: ${what}`);
		await sleep(POLL_MS * 2);
	}
}

const title = (/** @type {Recording} */ r) =>
	r.title.trim().slice(0, 80) || r.name;

/**
 * Opens a thread that plays `recording`. Start several one after the other: until a session has picked
 * its recording, the default control and the chosen recording are its own.
 * @param {{ api: Api, dir: string, recording: Recording, control: Control }} opts
 * @returns {Promise<Replay>}
 */
export async function startReplay({ api, dir, recording, control }) {
	chooseRecording(dir, recording.name);
	const usual = readControl(dir);
	writeControl(dir, control);
	try {
		const { investigationId: thread } = await api("/threads", {
			method: "POST",
			body: {
				subject: { kind: "none" },
				text: recording.prompt,
				harness: "claude-code",
				// At full access the app answers the agent's asks itself, and none would show.
				accessLevel: "supervised",
			},
		});
		await api(`/threads/${thread}/title`, {
			method: "POST",
			body: { title: title(recording) },
		});
		const run = await until(
			() => api(`/threads/${thread}`),
			(r) =>
				(r.acpSessionId && readProgress(dir, r.acpSessionId)) ||
				!LIVE.includes(r.status),
			`thread ${thread} to start playing`,
		);
		const session = run.acpSessionId;
		if (!session || readProgress(dir, session)?.recording !== recording.name)
			throw new Error(
				`thread ${thread} is ${run.status} and does not play ${recording.name}: ${run.error ?? "the agent is not the fake one"}`,
			);
		writeControl(dir, control, session);
		return { thread, session, recording };
	} finally {
		writeControl(dir, usual);
	}
}

/**
 * Drives a replay to its end, or to where it holds when `hold` is set.
 * @param {{ api: Api, dir: string, replay: Replay, hold?: boolean, log?: (line: string) => void, lookMs?: number }} opts
 * @returns {Promise<"done" | "held">}
 */
export async function driveReplay({
	api,
	dir,
	replay,
	hold = false,
	log = () => {},
	lookMs = 5000,
}) {
	const { thread, session, recording } = replay;
	const turns = recording.replay;
	/** Where it last moved to, and when the thread is looked at next while it stands there. */
	let place = "";
	let lookAt = 0;
	let ended = false;
	/** The request or stop already dealt with, so a slow answer is not sent twice. */
	let handled = "";
	for (; ; await sleep(POLL_MS)) {
		const p = readProgress(dir, session);
		if (!p) throw new Error(`no replay is recorded for thread ${thread}`);
		const c = readControl(dir, session);
		const turn = turns[p.turn];
		if (!turn) throw new Error(`${recording.name} has no turn ${p.turn}`);
		/** Frames still ahead of the point it jumps to; at 1 it is the last one asked for. */
		const ahead = !c.jump
			? 0
			: c.jump.turn > p.turn
				? Number.POSITIVE_INFINITY
				: c.jump.turn === p.turn
					? c.jump.frame - p.frame
					: 0;
		if (p.state === "held" && ahead <= 0 && hold) return "held";
		const here = `${p.turn}:${p.frame}:${p.state}`;
		if (here !== place) {
			place = here;
			lookAt = performance.now() + lookMs;
			ended = false;
		} else if (p.state !== "done" && performance.now() > lookAt) {
			// The app may refuse to resume a run after a restart; a look that fails is the app being down.
			const run = await api(`/threads/${thread}`).catch(() => null);
			const over = !!run && !LIVE.includes(run.status);
			if (over && ended)
				throw new Error(
					`thread ${thread} is ${run.status} and stopped playing at ${p.turn + 1}:${p.frame}: the app did not resume it, so start the replay again`,
				);
			if (run) ended = over;
			lookAt = performance.now() + lookMs;
		}
		if (p.state === "asking") {
			if (c.paused && ahead <= 1) {
				if (hold) return "held";
				continue;
			}
			const key = `${p.turn}:${p.frame}`;
			if (handled === key) continue;
			const frame = turn.frames[p.frame];
			const what = frame?.ask ?? frame?.elicit;
			const wait =
				ahead > 1 || c.speed <= 0 ? 0 : (what?.waitMs ?? 0) / c.speed;
			await sleep(Math.min(wait, c.maxGapMs ?? wait));
			const { asks } = await api("/threads/asks");
			const open = asks.find(
				(/** @type {any} */ a) => a.ask.threadId === thread && !a.ended,
			);
			if (!open) continue;
			const said = frame?.elicit?.answer;
			await api(`/threads/${thread}/asks/${open.ask.askId}`, {
				method: "POST",
				body: {
					answer: frame?.ask
						? { kind: "permission", decision: frame.ask.answer }
						: open.ask.kind === "question" && said && Object.keys(said).length
							? { kind: "question", answers: said }
							: { kind: "decline" },
				},
			});
			handled = key;
			log(`answered ${open.ask.title}`);
		} else if (p.state === "stopping") {
			const key = `${p.turn}:stop`;
			if (handled === key) continue;
			await api(`/threads/${thread}/cancel`, { method: "POST" });
			handled = key;
			log("pressed Stop");
		} else if (p.state === "done") {
			const next = turns[p.turn + 1];
			const run = await until(
				() => api(`/threads/${thread}`),
				(r) => !LIVE.includes(r.status),
				`turn ${p.turn + 1} of thread ${thread} to end`,
			);
			if (!next) return "done";
			if (hold && c.paused && c.jump && c.jump.turn <= p.turn) return "held";
			log(`turn ${p.turn + 2} of ${turns.length} (after ${run.status})`);
			await api(`/threads/${thread}/messages`, {
				method: "POST",
				body: { text: next.message },
			});
			await until(
				() => readProgress(dir, session),
				(q) => q && q.turn > p.turn,
				`turn ${p.turn + 2} of thread ${thread} to start`,
			);
		}
	}
}
