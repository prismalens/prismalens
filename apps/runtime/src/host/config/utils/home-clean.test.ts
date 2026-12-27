// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	lstatSync,
	lutimesSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openHome } from "./home-marker.js";
import { cleanHomeCaches } from "./home-tree.js";

const overlap = vi.hoisted(() => ({ afterStat: null as null | ((path: unknown) => Promise<void>) }));
vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...actual,
		async lstat(...args: Parameters<typeof actual.lstat>) {
			const info = await actual.lstat(...args);
			await overlap.afterStat?.(args[0]);
			return info;
		},
	};
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MIB = 1024 * 1024;
const NOW = Date.now();

let root: string;
let home: string;
let osTemp: string;
let outside: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-clean-"));
	home = join(root, "home");
	osTemp = join(root, "os-temp");
	outside = join(root, "outside");
	for (const dir of [home, osTemp, outside]) mkdirSync(dir);
	openHome(home);
});

afterEach(() => {
	overlap.afterStat = null;
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

/** A file of `size` logical bytes; truncate keeps the large ones cheap. */
function file(path: string, size: number): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, "");
	truncateSync(path, size);
	return path;
}

/** Sets mtimes; call after all writes, children before their folder. */
function age(ms: number, ...paths: string[]): void {
	const when = new Date(NOW - ms);
	for (const path of paths) lutimesSync(path, when, when);
}

function link(target: string, path: string): string {
	mkdirSync(dirname(path), { recursive: true });
	symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
	return path;
}

const present = (...paths: string[]) => paths.map((p) => existsSync(p));
const linkPresent = (path: string) =>
	lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** An image cache entry: `<name>.bin` plus `<name>.json`, each with its own age. */
function image(
	name: string,
	binSize: number,
	jsonSize: number,
	binAge: number,
	jsonAge: number = binAge,
): [string, string] {
	const bin = file(join(home, "cache", "images", `${name}.bin`), binSize);
	const json = file(join(home, "cache", "images", `${name}.json`), jsonSize);
	age(binAge, bin);
	age(jsonAge, json);
	return [bin, json];
}

describe.each(["manual", "automatic"] as const)("%s clean: temp", (mode) => {
	it("removes home tmp children older than 1h, counting nested bytes, and keeps younger ones", async () => {
		const tmp = join(home, "tmp");
		const oldFile = file(join(tmp, "old-file"), 11);
		const oldNested = file(join(tmp, "old-dir", "a", "b"), 101);
		const oldSibling = file(join(tmp, "old-dir", "c"), 1009);
		const youngFile = file(join(tmp, "young-file"), 13);
		const youngNested = file(join(tmp, "young-dir", "d"), 17);
		age(
			2 * HOUR,
			oldFile,
			oldNested,
			oldSibling,
			dirname(oldNested),
			join(tmp, "old-dir"),
		);
		age(30 * MIN, youngFile, youngNested, join(tmp, "young-dir"));

		await expect(cleanHomeCaches(home, mode, NOW, osTemp)).resolves.toBe(1121);
		expect(present(oldFile, join(tmp, "old-dir"), youngFile, youngNested)).toEqual(
			[false, false, true, true],
		);
	});

	it("removes only OS temp prismalens-* entries older than 24h", async () => {
		const oldNested = file(join(osTemp, "prismalens-old", "n", "f"), 103);
		const oldFile = file(join(osTemp, "prismalens-file"), 7);
		const young = file(join(osTemp, "prismalens-young", "f"), 19);
		const other = file(join(osTemp, "other-old", "f"), 23);
		const near = file(join(osTemp, "xprismalens-old", "f"), 29);
		const nameOnly = file(join(osTemp, "prismalens", "f"), 31);
		age(
			25 * HOUR,
			oldNested,
			dirname(oldNested),
			join(osTemp, "prismalens-old"),
			oldFile,
			other,
			dirname(other),
			near,
			dirname(near),
			nameOnly,
			dirname(nameOnly),
		);
		age(23 * HOUR, young, dirname(young));

		await expect(cleanHomeCaches(home, mode, NOW, osTemp)).resolves.toBe(110);
		expect(
			present(
				join(osTemp, "prismalens-old"),
				oldFile,
				young,
				other,
				near,
				nameOnly,
			),
		).toEqual([false, false, true, true, true, true]);
	});

	it("leaves data, state, config, logs, worktrees, repos and the home marker alone", async () => {
		const kept = ["data", "state", "config", "logs", "worktrees", "repos"].map(
			(dir) => file(join(home, dir, "tmp", "keep"), 37),
		);
		for (const path of kept) age(30 * DAY, path, dirname(path));
		const marker = readFileSync(join(home, "home.json"), "utf8");
		age(30 * DAY, join(home, "home.json"));

		await expect(cleanHomeCaches(home, mode, NOW, osTemp)).resolves.toBe(0);
		expect(present(...kept)).toEqual([true, true, true, true, true, true]);
		expect(readFileSync(join(home, "home.json"), "utf8")).toBe(marker);
	});

	it("does not follow links or junctions to outside from tmp, OS temp or the image cache", async () => {
		const target = file(join(outside, "deep", "precious"), 4099);
		age(30 * DAY, target, dirname(target));
		const tmpDir = join(home, "tmp", "old-dir");
		const tmpFile = file(join(tmpDir, "f"), 41);
		const osDir = join(osTemp, "prismalens-old");
		const osFile = file(join(osDir, "f"), 43);
		const links = [
			link(outside, join(home, "tmp", "old-link")),
			link(outside, join(tmpDir, "nested")),
			link(outside, join(osTemp, "prismalens-link")),
			link(outside, join(osDir, "nested")),
			link(outside, join(home, "cache", "images", "nested")),
		];
		age(30 * DAY, ...links, tmpFile, tmpDir, osFile, osDir);

		await expect(cleanHomeCaches(home, mode, NOW, osTemp)).resolves.toBe(84);
		expect(present(tmpDir, osDir, target)).toEqual([false, false, true]);
		expect(lstatSync(target).size).toBe(4099);
	});

	it("does not follow a home tmp or cache folder that is itself a link to outside", async () => {
		const inTmp = file(join(outside, "tmp", "old"), 47);
		const inCache = file(join(outside, "cache", "images", "a.bin"), 53);
		age(30 * DAY, inTmp, inCache, dirname(inCache));
		const tmp = link(join(outside, "tmp"), join(home, "tmp"));
		const cache = link(join(outside, "cache"), join(home, "cache"));
		age(30 * DAY, tmp, cache);

		await expect(cleanHomeCaches(home, mode, NOW, osTemp)).resolves.toBe(0);
		expect(present(inTmp, inCache)).toEqual([true, true]);
		expect([linkPresent(tmp), existsSync(join(outside, "cache"))]).toEqual([
			true,
			true,
		]);
	});
});

describe.each(["manual", "automatic"] as const)("%s clean: overlap", (mode) => {
	it("counts zero when another clean removes the inspected file and its parent before unlink", async () => {
		const dir = join(home, "tmp", "old-dir");
		const target = file(join(dir, "nested"), 71);
		age(30 * DAY, target, dir);
		let competingBytes: number | undefined;
		overlap.afterStat = async (path) => {
			if (path !== target) return;
			overlap.afterStat = null;
			competingBytes = await cleanHomeCaches(home, mode, NOW, osTemp);
		};

		const bytes = await cleanHomeCaches(home, mode, NOW, osTemp);
		expect([bytes, competingBytes, existsSync(dir)]).toEqual([0, 71, false]);
	});

	it("lets two overlapping cleans of the same nested entries both finish and count each byte once", async () => {
		const tops = [
			join(home, "tmp", "old-dir"),
			join(osTemp, "prismalens-old"),
			...(mode === "manual" ? [join(home, "cache", "other")] : []),
		];
		const files: string[] = [];
		const dirs: string[] = [];
		for (const top of tops) {
			for (let i = 0; i < 20; i++)
				files.push(file(join(top, "a", "b", `f${i}`), 10));
			dirs.push(join(top, "a", "b"), join(top, "a"), top);
		}
		age(30 * DAY, ...files, ...dirs);

		const [first, second] = await Promise.all([
			cleanHomeCaches(home, mode, NOW, osTemp),
			cleanHomeCaches(home, mode, NOW, osTemp),
		]);

		expect(first + second).toBe(files.length * 10);
		expect(present(...tops)).toEqual(tops.map(() => false));
	});
});

describe("manual clean: cache", () => {
	it("removes images and update files at once, whatever their age", async () => {
		const [bin, json] = image("fresh", 59, 61, 0);
		const update = file(join(home, "cache", "update", "check.json"), 67);
		const other = file(join(home, "cache", "other", "deep", "f"), 71);

		await expect(cleanHomeCaches(home, "manual", NOW, osTemp)).resolves.toBe(
			258,
		);
		expect(present(bin, json, update, other)).toEqual([
			false,
			false,
			false,
			false,
		]);
	});
});

describe("automatic clean: images", () => {
	it("keeps update files however old", async () => {
		const update = file(join(home, "cache", "update", "check.json"), 73);
		age(30 * DAY, update, dirname(update));

		await expect(
			cleanHomeCaches(home, "automatic", NOW, osTemp),
		).resolves.toBe(0);
		expect(present(update)).toEqual([true]);
	});

	it("expires a pair last used over 7 days ago and keeps a newer one", async () => {
		const stale = image("stale", 79, 83, 8 * DAY);
		const recent = image("recent", 89, 97, 6 * DAY);

		await expect(
			cleanHomeCaches(home, "automatic", NOW, osTemp),
		).resolves.toBe(162);
		expect(present(...stale, ...recent)).toEqual([false, false, true, true]);
	});

	it("keeps both halves of a pair when either one was used within 7 days", async () => {
		const binUsed = image("bin-used", 101, 103, DAY, 30 * DAY);
		const jsonUsed = image("json-used", 107, 109, 30 * DAY, DAY);

		await expect(
			cleanHomeCaches(home, "automatic", NOW, osTemp),
		).resolves.toBe(0);
		expect(present(...binUsed, ...jsonUsed)).toEqual([true, true, true, true]);
	});

	it("keeps images totalling exactly 256 MiB", async () => {
		const a = image("a", 128 * MIB - 5, 5, 2 * DAY);
		const b = image("b", 128 * MIB - 5, 5, DAY);

		await expect(
			cleanHomeCaches(home, "automatic", NOW, osTemp),
		).resolves.toBe(0);
		expect(present(...a, ...b)).toEqual([true, true, true, true]);
	});

	it("trims the least recently used pair, both halves, when 1 byte over 256 MiB", async () => {
		// "a-mixed" has the oldest .bin but the newest .json, so "z-oldest" goes.
		const mixed = image("a-mixed", 100 * MIB, 5, 6 * DAY, HOUR);
		const oldest = image("z-oldest", 100 * MIB, 7, 3 * DAY);
		const middle = image("m-middle", 56 * MIB - 11, 0, 2 * DAY);

		await expect(
			cleanHomeCaches(home, "automatic", NOW, osTemp),
		).resolves.toBe(100 * MIB + 7);
		expect(present(...oldest, ...mixed, ...middle)).toEqual([
			false,
			false,
			true,
			true,
			true,
			true,
		]);
	});

	it("keeps trimming oldest first until the total is within 256 MiB", async () => {
		const first = image("first", 100 * MIB, 3, 4 * DAY);
		const second = image("second", 100 * MIB, 3, 3 * DAY);
		const third = image("third", 200 * MIB, 3, 2 * DAY);
		const fourth = image("fourth", 50 * MIB, 3, DAY);

		await expect(
			cleanHomeCaches(home, "automatic", NOW, osTemp),
		).resolves.toBe(200 * MIB + 6);
		expect(present(...first, ...second, ...third, ...fourth)).toEqual([
			false,
			false,
			false,
			false,
			true,
			true,
			true,
			true,
		]);
	});
});
