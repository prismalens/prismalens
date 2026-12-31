// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	lstatSync,
	lutimesSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openHome } from "./home-marker.js";
import { cleanRunFiles } from "./home-tree.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const MODES = ["manual", "automatic"] as const;
const DISPOSABLE = ["config", "gh", "home"] as const;
const RECEIPTS = ["harness.pid", "harness.left"] as const;

type State = "active" | "recoverable" | "settled" | "missing";

let root: string;
let home: string;
let outside: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-run-clean-"));
	home = join(root, "home");
	outside = join(root, "outside");
	for (const dir of [home, outside]) mkdirSync(dir);
	openHome(home);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

function file(path: string, size: number): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, Buffer.alloc(size, "x"));
	return path;
}

/** Sets the mtime of `path` and everything under it, children first; links are not followed. */
function age(ms: number, path: string): void {
	const info = lstatSync(path);
	if (info.isDirectory())
		for (const name of readdirSync(path)) age(ms, join(path, name));
	const when = new Date(NOW - ms);
	lutimesSync(path, when, when);
}

function link(target: string, path: string): void {
	mkdirSync(dirname(path), { recursive: true });
	symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
}

const stateRun = (id: string, ...rest: string[]) =>
	join(home, "state", "runs", id, ...rest);
const dataRun = (id: string, ...rest: string[]) =>
	join(home, "data", "runs", id, ...rest);
const snapshot = (id: string, ...rest: string[]) =>
	join(home, "data", "snapshots", id, ...rest);

const present = (paths: string[]) =>
	Object.fromEntries(paths.map((p) => [p, existsSync(p)]));
const all = (paths: string[], value: boolean) =>
	Object.fromEntries(paths.map((p) => [p, value]));

/** An id the test never declared fails the call, so no case passes by a default. */
const classifier =
	(states: Record<string, State>) =>
	async (id: string): Promise<State> => {
		const state = states[id];
		if (!state) throw new Error(`unexpected run id: ${id}`);
		return state;
	};

/** The three disposable folders of a run, `size + 0..2` logical bytes, one nested level deep. */
function disposable(id: string, size: number) {
	const paths = DISPOSABLE.map((name, i) => {
		file(stateRun(id, name, "nested", "f"), size + i);
		return stateRun(id, name);
	});
	return { paths, bytes: 3 * size + 3 };
}

describe.each(MODES)("%s run clean: state/runs", (mode) => {
	it("removes config, gh and home of settled and missing runs and returns their logical bytes", async () => {
		const settled = disposable("settled-run", 100);
		const missing = disposable("missing-run", 1000);
		age(30 * DAY, join(home, "state"));

		await expect(
			cleanRunFiles(
				home,
				mode,
				NOW,
				classifier({ "settled-run": "settled", "missing-run": "missing" }),
			),
		).resolves.toBe(303 + 3003);
		const gone = [...settled.paths, ...missing.paths];
		expect(present(gone)).toEqual(all(gone, false));
	});

	it("removes the files a deleted thread's agent made without a repository, never a kept thread's", async () => {
		const kept = file(stateRun("settled-run", "unmapped", "plan.md"), 73);
		const gone = file(stateRun("missing-run", "unmapped", "plan.md"), 79);
		age(30 * DAY, join(home, "state"));

		await expect(
			cleanRunFiles(
				home,
				mode,
				NOW,
				classifier({ "settled-run": "settled", "missing-run": "missing" }),
			),
		).resolves.toBe(79);
		expect(present([kept, gone])).toEqual({ [kept]: true, [gone]: false });
	});

	it("keeps every file of active and recoverable runs beside a removed settled run", async () => {
		const active = disposable("active-run", 10);
		const recoverable = disposable("recoverable-run", 20);
		const settled = disposable("settled-run", 30);
		age(30 * DAY, join(home, "state"));

		await expect(
			cleanRunFiles(
				home,
				mode,
				NOW,
				classifier({
					"active-run": "active",
					"recoverable-run": "recoverable",
					"settled-run": "settled",
				}),
			),
		).resolves.toBe(93);
		const kept = [...active.paths, ...recoverable.paths].map((p) =>
			join(p, "nested", "f"),
		);
		expect(present(kept)).toEqual(all(kept, true));
		expect(present(settled.paths)).toEqual(all(settled.paths, false));
	});

	it("keeps unknown files and folders in a settled run", async () => {
		const run = disposable("settled-run", 40);
		const unknown = [
			file(stateRun("settled-run", "notes.txt"), 7),
			file(stateRun("settled-run", "other", "f"), 11),
			file(stateRun("settled-run", "config.bak"), 13),
		];
		age(30 * DAY, join(home, "state"));

		await expect(
			cleanRunFiles(home, mode, NOW, classifier({ "settled-run": "settled" })),
		).resolves.toBe(123);
		expect(present(unknown)).toEqual(all(unknown, true));
		expect(present(run.paths)).toEqual(all(run.paths, false));
	});

	describe.each(RECEIPTS)("with %s", (receipt) => {
		it.each([
			["settled", '{"pid":1,"startedAt":1}'],
			["missing", "{malformed"],
			["missing", ""],
		] as const)(
			"keeps all of a %s run whose receipt is %j, and returns only the other run's bytes",
			async (state, body) => {
				const held = disposable("held-run", 50);
				writeFileSync(stateRun("held-run", receipt), body);
				disposable("free-run", 60);
				age(30 * DAY, join(home, "state"));

				await expect(
					cleanRunFiles(
						home,
						mode,
						NOW,
						classifier({ "held-run": state, "free-run": "settled" }),
					),
				).resolves.toBe(183);
				const kept = held.paths.map((p) => join(p, "nested", "f"));
				expect(present(kept)).toEqual(all(kept, true));
				expect(readFileSync(stateRun("held-run", receipt), "utf8")).toBe(body);
			},
		);
	});

	it("preserves state/update/trial however old", async () => {
		const trial = file(join(home, "state", "update", "trial", "deep", "f"), 17);
		age(30 * DAY, join(home, "state"));

		await expect(
			cleanRunFiles(home, mode, NOW, classifier({})),
		).resolves.toBe(0);
		expect(present([trial])).toEqual({ [trial]: true });
	});

	it("does not follow a disposable folder, or a folder inside one, that links outside", async () => {
		const top = file(join(outside, "top", "precious"), 4099);
		const nested = file(join(outside, "nested", "precious"), 4111);
		link(dirname(top), stateRun("settled-run", "config"));
		file(stateRun("settled-run", "gh", "f"), 19);
		link(dirname(nested), stateRun("settled-run", "gh", "link"));
		age(30 * DAY, outside);
		age(30 * DAY, join(home, "state"));

		await expect(
			cleanRunFiles(home, mode, NOW, classifier({ "settled-run": "settled" })),
		).resolves.toBe(19);
		expect(present([top, nested])).toEqual(all([top, nested], true));
	});

	it.each(["state", "state/runs", "state/runs/linked"])(
		"does not follow %s when it is a link to outside",
		async (linked) => {
			const parts = linked.split("/");
			const rest = ["state", "runs", "linked", "config", "f"].slice(parts.length);
			const target = file(join(outside, ...rest), 23);
			link(outside, join(home, ...parts));
			age(30 * DAY, outside);

			await expect(
				cleanRunFiles(home, mode, NOW, classifier({ linked: "missing" })),
			).resolves.toBe(0);
			expect(present([target])).toEqual({ [target]: true });
		},
	);
});

describe("automatic run clean: data", () => {
	it("removes a missing run's data and snapshot folders older than 7 days and keeps younger ones", async () => {
		const oldData = file(dataRun("old-run", "deep", "f"), 101);
		const oldSnap = file(snapshot("old-run", "objects", "f"), 103);
		const youngData = file(dataRun("young-run", "f"), 107);
		const youngSnap = file(snapshot("young-run", "f"), 109);
		age(7 * DAY + HOUR, dataRun("old-run"));
		age(7 * DAY + HOUR, snapshot("old-run"));
		age(7 * DAY - HOUR, dataRun("young-run"));
		age(7 * DAY - HOUR, snapshot("young-run"));

		await expect(
			cleanRunFiles(
				home,
				"automatic",
				NOW,
				classifier({ "old-run": "missing", "young-run": "missing" }),
			),
		).resolves.toBe(204);
		expect(present([dataRun("old-run"), snapshot("old-run")])).toEqual(
			all([dataRun("old-run"), snapshot("old-run")], false),
		);
		expect(present([youngData, youngSnap])).toEqual(
			all([youngData, youngSnap], true),
		);
		expect(present([oldData, oldSnap])).toEqual(
			all([oldData, oldSnap], false),
		);
	});

	it("keeps old data and snapshots of active, recoverable and settled runs", async () => {
		const ids = ["active-run", "recoverable-run", "settled-run"];
		const kept = ids.flatMap((id) => [
			file(dataRun(id, "f"), 29),
			file(snapshot(id, "f"), 31),
		]);
		age(30 * DAY, join(home, "data"));

		await expect(
			cleanRunFiles(
				home,
				"automatic",
				NOW,
				classifier({
					"active-run": "active",
					"recoverable-run": "recoverable",
					"settled-run": "settled",
				}),
			),
		).resolves.toBe(0);
		expect(present(kept)).toEqual(all(kept, true));
	});

	it.each(RECEIPTS)(
		"keeps a missing run's state, data and snapshot while its malformed %s remains",
		async (receipt) => {
			const kept = [
				file(stateRun("held-run", "config", "f"), 37),
				file(dataRun("held-run", "f"), 41),
				file(snapshot("held-run", "f"), 43),
				file(stateRun("held-run", receipt), 3),
			];
			age(30 * DAY, join(home, "state"));
			age(30 * DAY, join(home, "data"));

			await expect(
				cleanRunFiles(
					home,
					"automatic",
					NOW,
					classifier({ "held-run": "missing" }),
				),
			).resolves.toBe(0);
			expect(present(kept)).toEqual(all(kept, true));
		},
	);

	it("does not follow a data or snapshot folder, or one inside it, that links outside", async () => {
		const top = file(join(outside, "top", "precious"), 4099);
		const nested = file(join(outside, "nested", "precious"), 4111);
		link(dirname(top), dataRun("linked-run"));
		link(dirname(top), snapshot("linked-run"));
		file(dataRun("gone-run", "f"), 47);
		link(dirname(nested), dataRun("gone-run", "link"));
		age(30 * DAY, outside);
		age(30 * DAY, join(home, "data"));

		await expect(
			cleanRunFiles(
				home,
				"automatic",
				NOW,
				classifier({ "linked-run": "missing", "gone-run": "missing" }),
			),
		).resolves.toBe(47);
		expect(present([top, nested, dataRun("gone-run")])).toEqual({
			[top]: true,
			[nested]: true,
			[dataRun("gone-run")]: false,
		});
	});

	it.each(["data", "data/runs", "data/snapshots"])(
		"does not follow %s when it is a link to outside",
		async (linked) => {
			const parts = linked.split("/");
			const full = linked === "data/snapshots" ? linked : "data/runs";
			const rest = [...full.split("/"), "linked-run", "f"].slice(parts.length);
			const target = file(join(outside, ...rest), 53);
			link(outside, join(home, ...parts));
			age(30 * DAY, outside);

			await expect(
				cleanRunFiles(
					home,
					"automatic",
					NOW,
					classifier({ "linked-run": "missing" }),
				),
			).resolves.toBe(0);
			expect(present([target])).toEqual({ [target]: true });
		},
	);
});

describe("run clean: the same id across roots", () => {
	it.each([
		["manual", "missing", 183],
		["automatic", "missing", 183 + 59 + 61],
		["manual", "settled", 183],
		["automatic", "settled", 183],
	] as const)(
		"%s with a %s run removes exactly %i bytes",
		async (mode, state, bytes) => {
			const run = disposable("same-run", 60);
			const data = file(dataRun("same-run", "config", "f"), 59);
			const snap = file(snapshot("same-run", "home", "f"), 61);
			age(30 * DAY, join(home, "state"));
			age(30 * DAY, join(home, "data"));

			await expect(
				cleanRunFiles(home, mode, NOW, classifier({ "same-run": state })),
			).resolves.toBe(bytes);
			const dataKept = !(mode === "automatic" && state === "missing");
			expect(present([...run.paths, data, snap])).toEqual({
				...all(run.paths, false),
				[data]: dataKept,
				[snap]: dataKept,
			});
		},
	);

	it.each(MODES)(
		"%s keeps a missing run's data and snapshot (manual: 30 days old, automatic: 1 day old)",
		async (mode) => {
			const data = file(dataRun("fresh-run", "f"), 67);
			const snap = file(snapshot("fresh-run", "f"), 71);
			const old = mode === "manual" ? 30 * DAY : DAY;
			age(old, join(home, "data"));

			await expect(
				cleanRunFiles(home, mode, NOW, classifier({ "fresh-run": "missing" })),
			).resolves.toBe(0);
			expect(present([data, snap])).toEqual(all([data, snap], true));
		},
	);
});
