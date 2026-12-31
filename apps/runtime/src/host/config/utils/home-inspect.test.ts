// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openHome } from "./home-marker.js";
import { cleanHome } from "./home-tree.js";

const DAY = 86_400_000;

let root: string;
let home: string;
let osTemp: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-inspect-"));
	home = join(root, "home");
	osTemp = join(root, "os-temp");
	mkdirSync(home);
	mkdirSync(osTemp);
	for (const key of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(key, osTemp);
	openHome(home);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

function put(path: string, size: number, ageDays = 0): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, "x".repeat(size));
	const when = new Date(Date.now() - ageDays * DAY);
	utimesSync(path, when, when);
}

const files = () =>
	Object.fromEntries(
		readdirSync(root, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => join(entry.parentPath, entry.name))
			.sort()
			.map((path) => [
				relative(root, path),
				createHash("sha256").update(readFileSync(path)).digest("hex"),
			]),
	);

it("cleanHome inspect returns the bytes of the caches, old tmp files, excess backups and settled run config, and removes none of them", async () => {
	put(join(home, "cache", "images", "a.bin"), 11);
	put(join(home, "cache", "update", "check.json"), 13);
	put(join(home, "tmp", "old-file"), 17, 2);
	put(join(osTemp, "prismalens-old"), 19, 2);
	for (const ms of [1, 2, 3, 4, 5])
		put(join(home, "data", "backups", `prismalens.a-b.${ms}.db`), 20 + ms);
	put(join(home, "state", "runs", "done", "config", "settings.json"), 29, 30);
	const before = files();

	const bytes = await cleanHome(home, "inspect", async () => "settled");

	expect(files()).toEqual(before);
	// cache 11+13, tmp 17, OS temp 19, backups 21+22, run config 29
	expect(bytes).toBe(132);
});

it("cleanHome inspect counts the files a thread's agent made without a repository only once the thread is deleted", async () => {
	put(join(home, "state", "runs", "one", "unmapped", "plan.md"), 31, 30);
	const before = files();

	expect(await cleanHome(home, "inspect", async () => "settled")).toBe(0);
	expect(await cleanHome(home, "inspect", async () => "missing")).toBe(31);
	expect(files()).toEqual(before);
});
