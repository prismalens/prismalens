// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pnpm sim import` puts stored conversations into the running sim; `pnpm sim replay` plays them
// back as live threads. How to use both: docs/contributing/replay.md.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pairClient } from "../fakes/conditions/lib.mjs";
import {
	listRecordings,
	loadRecording,
	readProgress,
	writeControl,
} from "../fakes/replay-player.mjs";
import { driveReplay, startReplay } from "./transcripts/drive.mjs";
import { fixtureThread } from "./transcripts/fixture.mjs";
import { findPoint, recordingName, STATES } from "./transcripts/recording.mjs";

/**
 * @typedef {import("../fakes/replay-player.mjs").Control} Control
 * @typedef {import("../fakes/replay-player.mjs").Point} Point
 * @typedef {{ thread: string, session: string, name: string }} Started
 * @typedef {{ pid: number, replays: Started[] }} Runs
 */

const API = resolve(import.meta.dirname, "../../packages/api");

const alive = (/** @type {number} */ pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

/** Runs the API's own script, which holds the database. */
function script(
	/** @type {string} */ home,
	/** @type {string} */ dir,
	/** @type {string[]} */ args,
) {
	const { status } = spawnSync(
		process.execPath,
		["--import", "tsx", "scripts/transcripts.ts", ...args, "--state-dir", dir],
		{
			cwd: API,
			env: { ...process.env, PRISMALENS_HOME: home },
			stdio: "inherit",
			windowsHide: true,
		},
	);
	return status ?? 1;
}

/** `<turn>:<frame>`, turns counted from 1 as the thread shows them. @returns {Point} */
export function pointOf(/** @type {string | undefined} */ said) {
	const m = /^(\d+)(?::(\d+))?$/.exec(said ?? "");
	if (!m || Number(m[1]) < 1)
		throw new Error(`"${said}" is no point: give <turn>:<frame>, such as 3:40`);
	return { turn: Number(m[1]) - 1, frame: Number(m[2] ?? 0) };
}

const speedOf = (/** @type {string | undefined} */ said) => {
	const n = Number(said ?? 1);
	if (!(n >= 0))
		throw new Error(`"${said}" is no speed: 1 is real time, 0 is at once`);
	return n;
};

/**
 * @param {string} command `import` or `replay`
 * @param {string[]} argv
 * @param {string} sim the sim's folder
 */
export async function main(command, argv, sim) {
	const stateFile = join(sim, "state.json");
	if (!existsSync(stateFile))
		throw new Error("no sim is up; run pnpm sim up --mode built first");
	const state = JSON.parse(readFileSync(stateFile, "utf8"));
	const dir = join(sim, "fakes-state");
	if (command === "import")
		return script(state.workspace, dir, [
			"import",
			// Relative to where the command was typed, not to the API's folder.
			...argv.map((a, i) => (argv[i - 1] === "--source" ? resolve(a) : a)),
		]);

	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			speed: { type: "string" },
			"max-gap": { type: "string" },
			"real-gaps": { type: "boolean" },
			at: { type: "string" },
			state: { type: "string" },
			copies: { type: "string", default: "1" },
		},
	});
	const runsFile = join(dir, "replay", "runs.json");
	/** @type {Runs} */
	const runs = existsSync(runsFile)
		? JSON.parse(readFileSync(runsFile, "utf8"))
		: { pid: 0, replays: [] };
	const [word, value] = positionals;

	if (word === "list") {
		for (const r of listRecordings(dir)) console.log(`${r.name}  ${r.title}`);
		for (const r of runs.replays) {
			const p = readProgress(dir, r.session);
			if (p)
				console.log(
					`playing ${r.name} in ${state.url}/threads/${r.thread}: ${p.turn + 1}:${p.frame} ${p.state}`,
				);
		}
		return 0;
	}
	if (word === "check") {
		if (!runs.replays.length) throw new Error("nothing was replayed yet");
		return script(state.workspace, dir, [
			"check",
			...runs.replays.map((r) => `${r.thread}=${r.name}`),
		]);
	}

	const { api } = await pairClient(state.url, {
		...process.env,
		PRISMALENS_HOME: state.workspace,
	});
	/** Drives every replay side by side, to the end or to where it holds. */
	const drive = async (/** @type {boolean} */ hold) => {
		writeFileSync(
			runsFile,
			JSON.stringify({ pid: process.pid, replays: runs.replays }),
		);
		const ends = await Promise.allSettled(
			runs.replays.map(async (r) => {
				const recording = loadRecording(dir, r.name);
				if (!recording) throw new Error(`no recording ${r.name}`);
				const end = await driveReplay({
					api,
					dir,
					replay: { thread: r.thread, session: r.session, recording },
					hold,
					log: (line) => console.log(`${r.name}: ${line}`),
				});
				const p = readProgress(dir, r.session);
				console.log(
					`${r.name}: ${end} at ${(p?.turn ?? 0) + 1}:${p?.frame ?? 0}  ${state.url}/threads/${r.thread}`,
				);
			}),
		);
		let code = 0;
		for (const e of ends)
			if (e.status === "rejected") {
				code = 1;
				console.error(e.reason instanceof Error ? e.reason.message : e.reason);
			}
		return code;
	};

	if (["play", "pause", "step", "speed", "jump"].includes(word ?? "")) {
		if (!runs.replays.length) throw new Error("nothing is playing");
		for (const r of runs.replays) {
			const p = readProgress(dir, r.session);
			if (!p) continue;
			const frames =
				loadRecording(dir, r.name)?.replay[p.turn]?.frames.length ?? 0;
			/** @type {Partial<Control>} */
			const patch =
				word === "play"
					? { paused: false, jump: null }
					: word === "pause"
						? { paused: true, jump: null }
						: word === "speed"
							? { speed: speedOf(value) }
							: {
									paused: true,
									jump:
										word === "jump"
											? pointOf(value)
											: p.state === "done"
												? { turn: p.turn + 1, frame: 1 }
												: {
														turn: p.turn,
														frame: Math.min(p.frame, frames) + 1,
													},
								};
			writeControl(dir, patch, r.session);
		}
		// Another `pnpm sim replay` still drives these: it follows the control it reads.
		if (word === "pause" || word === "speed" || alive(runs.pid)) return 0;
		return drive(word !== "play");
	}

	if (values.state && !STATES.includes(values.state))
		throw new Error(`no state ${values.state}: ${STATES.join(", ")}`);
	const names = positionals.length
		? positionals
		: [recordingName(fixtureThread().thread.id)];
	const hold = !!(values.at || values.state);
	// A held replay is a live run, and the app starts five at once unless told otherwise.
	await api("/settings/harness", {
		method: "PATCH",
		body: { concurrency: { total: 100 } },
	});
	/** @type {Started[]} */
	const replays = [];
	for (const name of names) {
		const recording = loadRecording(dir, name);
		if (!recording)
			throw new Error(`no recording ${name}: see pnpm sim replay list`);
		const jump = values.at
			? pointOf(values.at)
			: values.state
				? findPoint(recording, values.state)
				: null;
		if (values.state && !jump)
			throw new Error(`${name} is never in the state ${values.state}`);
		for (let i = 0; i < Number(values.copies); i++) {
			const { thread, session } = await startReplay({
				api,
				dir,
				recording,
				control: {
					speed: speedOf(values.speed),
					// People leave threads for hours; two seconds keeps the rhythm without the wait.
					maxGapMs: values["real-gaps"]
						? null
						: Number(values["max-gap"] ?? 2000),
					paused: hold,
					jump,
				},
			});
			replays.push({ thread, session, name });
			console.log(`${name}: ${state.url}/threads/${thread}`);
		}
	}
	runs.replays = replays;
	return drive(hold);
}
