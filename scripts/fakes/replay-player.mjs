// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Plays a recorded turn (scripts/sim/transcripts/recording.mjs) frame by frame, and holds the files
// the fake agent and `pnpm sim replay` share under the fake's state directory: the recordings, how
// fast to play them and how far each session is.
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

/**
 * @typedef {import("../sim/transcripts/recording.mjs").Recording} Recording
 * @typedef {import("../sim/transcripts/recording.mjs").RecordedTurn} RecordedTurn
 * @typedef {import("../sim/transcripts/recording.mjs").Frame} Frame
 * @typedef {{ turn: number, frame: number }} Point `turn` from 0; `frame` is how many of its frames have played
 * @typedef {{ speed: number, maxGapMs: number | null, paused: boolean, jump: Point | null }} Control
 * @typedef {Point & { state: "playing" | "held" | "asking" | "stopping" | "done", recording?: string }} Progress
 */

const TICK_MS = 20;
/** @type {Control} */
const DEFAULTS = { speed: 1, maxGapMs: null, paused: false, jump: null };

const root = (/** @type {string} */ dir, /** @type {string[]} */ ...rest) =>
	join(dir, "replay", ...rest);

/** Written whole, then renamed: the other process may read at any moment. */
function writeJson(/** @type {string} */ file, /** @type {unknown} */ value) {
	mkdirSync(join(file, ".."), { recursive: true });
	const own = `${file}.${process.pid}.tmp`;
	writeFileSync(own, JSON.stringify(value));
	for (let left = 20; ; left--)
		try {
			renameSync(own, file);
			return;
		} catch (e) {
			// Windows refuses a rename onto a file another process has open; it closes it at once.
			if (left === 0) throw e;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
		}
}

/** @returns {any} null when there is no such file */
function readJson(/** @type {string} */ file) {
	if (!existsSync(file)) return null;
	return JSON.parse(readFileSync(file, "utf8"));
}

/** @returns {{ name: string, title: string, prompt: string }[]} */
export const listRecordings = (/** @type {string} */ dir) =>
	readJson(root(dir, "index.json")) ?? [];

/** Adds recordings to the ones already saved, or replaces those of the same name. */
export function saveRecordings(
	/** @type {string} */ dir,
	/** @type {Recording[]} */ recordings,
) {
	const names = new Set(recordings.map((r) => r.name));
	for (const r of recordings)
		writeJson(root(dir, "recordings", `${r.name}.json`), r);
	writeJson(root(dir, "index.json"), [
		...recordings.map(({ name, title, prompt }) => ({ name, title, prompt })),
		...listRecordings(dir).filter((r) => !names.has(r.name)),
	]);
}

export const saveRecording = (
	/** @type {string} */ dir,
	/** @type {Recording} */ recording,
) => saveRecordings(dir, [recording]);

/** @returns {Recording | null} */
export const loadRecording = (
	/** @type {string} */ dir,
	/** @type {string} */ name,
) => readJson(root(dir, "recordings", `${name}.json`));

/** The next session whose prompt fits several recordings plays this one. */
export function chooseRecording(
	/** @type {string} */ dir,
	/** @type {string} */ name,
) {
	const all = listRecordings(dir);
	writeJson(root(dir, "index.json"), [
		...all.filter((r) => r.name === name),
		...all.filter((r) => r.name !== name),
	]);
}

/** The recording whose opening message `prompt` carries; the longest message wins. */
export function recordingFor(
	/** @type {string} */ dir,
	/** @type {string} */ prompt,
) {
	let best = null;
	for (const r of listRecordings(dir))
		if (
			r.prompt &&
			prompt.includes(r.prompt) &&
			r.prompt.length > (best?.prompt.length ?? 0)
		)
			best = r;
	return best?.name ?? null;
}

const controlFile = (
	/** @type {string} */ dir,
	/** @type {string | undefined} */ sessionId,
) => root(dir, sessionId ? `control-${sessionId}.json` : "control.json");

/** @returns {Control} */
export const readControl = (
	/** @type {string} */ dir,
	/** @type {string | undefined} */ sessionId = undefined,
) => ({
	...DEFAULTS,
	...readJson(controlFile(dir, undefined)),
	...(sessionId ? readJson(controlFile(dir, sessionId)) : {}),
});

/** Changes how every replay plays, or one session's. */
export function writeControl(
	/** @type {string} */ dir,
	/** @type {Partial<Control>} */ patch,
	/** @type {string | undefined} */ sessionId = undefined,
) {
	const file = controlFile(dir, sessionId);
	writeJson(file, { ...readJson(file), ...patch });
}

const progressFile = (
	/** @type {string} */ dir,
	/** @type {string} */ sessionId,
) => root(dir, "progress", `${sessionId}.json`);

export const writeProgress = (
	/** @type {string} */ dir,
	/** @type {string} */ sessionId,
	/** @type {Progress} */ progress,
) => writeJson(progressFile(dir, sessionId), progress);

/** @returns {Progress | null} */
export const readProgress = (
	/** @type {string} */ dir,
	/** @type {string} */ sessionId,
) => readJson(progressFile(dir, sessionId));

/**
 * Which recorded turn a prompt plays, and from which frame: the next one when the prompt carries its
 * message; the same one from where it broke off after a restart; the same end again when the app sends a
 * refused message once more. Null when the prompt is none of the recording's.
 * @returns {{ turn: number, from: number } | null}
 */
export function turnFor(
	/** @type {Recording} */ recording,
	/** @type {string} */ prompt,
	/** @type {Progress | null} */ last,
) {
	if (!last) return recording.replay.length ? { turn: 0, from: 0 } : null;
	const next = recording.replay[last.turn + 1];
	if (next && prompt.includes(next.message))
		return { turn: last.turn + 1, from: 0 };
	if (last.state !== "done") return { turn: last.turn, from: last.frame };
	const same = recording.replay[last.turn];
	return same && typeof same.end === "object" && prompt.includes(same.message)
		? { turn: last.turn, from: same.frames.length }
		: null;
}

/**
 * Plays one turn. Frames keep their order at any speed, and an ask holds everything behind it until it
 * is answered, so two runs of a recording never differ.
 * @param {RecordedTurn} turn
 * @param {{ index: number, from?: number, control: () => Control, emit: (frame: Frame) => unknown, progress: (p: Progress) => void, cancelled: () => boolean, now?: () => number, sleep?: (ms: number) => Promise<unknown> }} opts
 * @returns {Promise<RecordedTurn["end"]>}
 */
export async function playTurn(turn, opts) {
	const {
		index,
		from = 0,
		control,
		emit,
		progress,
		cancelled,
		now = () => performance.now(),
		sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
	} = opts;
	let frame = from;
	/** @type {Progress["state"] | null} */
	let state = null;
	const say = (/** @type {Progress["state"]} */ to) => {
		state = to;
		progress({ turn: index, frame, state: to });
	};
	/** Real time a late tick overslept, taken off the next wait so the whole keeps its length. */
	let over = 0;

	/** Waits out `gap` recorded ms; false when the turn was stopped meanwhile. */
	const wait = async (/** @type {number} */ gap) => {
		/** Recorded ms passed so far, so a change of speed counts from where it is. */
		let passed = 0;
		for (;;) {
			if (cancelled()) return false;
			const c = control();
			const jump = c.jump;
			if (
				jump &&
				(jump.turn > index || (jump.turn === index && jump.frame > frame))
			) {
				over = 0;
				return true;
			}
			if (c.paused) {
				over = 0;
				if (state !== "held") say("held");
				await sleep(TICK_MS);
				continue;
			}
			if (state === "held") say("playing");
			const real =
				c.speed > 0
					? Math.min(gap / c.speed, c.maxGapMs ?? Number.POSITIVE_INFINITY)
					: 0;
			if (real <= 0) {
				over = 0;
				return true;
			}
			const rate = gap / real;
			const left = (gap - passed) / rate - over;
			// Below a microsecond is rounding: a sleep that short may never move the clock.
			if (left < 0.001) {
				over = Math.max(0, -left);
				return true;
			}
			const before = now();
			await sleep(Math.min(TICK_MS, left));
			passed += (now() - before + over) * rate;
			over = 0;
		}
	};

	say("playing");
	while (frame < turn.frames.length) {
		const f = /** @type {Frame} */ (turn.frames[frame]);
		const last = frame > 0 ? turn.frames[frame - 1] : undefined;
		// Whoever answered a request already took its wait.
		const answered = (last?.ask ?? last?.elicit)?.waitMs ?? 0;
		const gap = Math.max(0, f.at - (last?.at ?? 0) - answered);
		if (!(await wait(gap))) {
			say("done");
			return "cancelled";
		}
		// Counted once it is answered, so a restart asks again.
		if (f.ask || f.elicit) say("asking");
		await emit(f);
		frame += 1;
		say("playing");
	}
	if (!(await wait(0))) {
		say("done");
		return "cancelled";
	}
	if (turn.end === "cancelled") {
		say("stopping");
		while (!cancelled()) await sleep(TICK_MS);
	}
	frame = turn.frames.length + 1;
	say("done");
	return turn.end;
}
