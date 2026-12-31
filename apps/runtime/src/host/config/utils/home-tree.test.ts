// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openHome } from "./home-marker.js";
import { backupsNewestFirst, homeTree, retainHomeFiles } from "./home-tree.js";

const disk = vi.hoisted(() => ({ full: "", refused: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof FsPromises>();
	const writeFile: typeof actual.writeFile = async (file, data, options) => {
		if (file !== disk.full) return actual.writeFile(file, data, options);
		disk.refused.push(disk.full);
		throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
	};
	return { ...actual, writeFile };
});

it("lists only backup files in timestamp order and handles a missing directory", () => {
	const root = mkdtempSync(join(tmpdir(), "pl-backups-"));
	try {
		expect(backupsNewestFirst(join(root, "missing"))).toEqual([]);
		writeFileSync(join(root, "prismalens.20260301_z-20260401_y.1000.db"), "");
		writeFileSync(join(root, "prismalens.20260101_a-20260201_b.2000.db"), "");
		writeFileSync(join(root, "prismalens.invalid.3000.db"), "");
		mkdirSync(join(root, "prismalens.a-b.4000.db"));
		expect(backupsNewestFirst(root)).toEqual([
			{ name: "prismalens.20260101_a-20260201_b.2000.db", at: 2000 },
			{ name: "prismalens.20260301_z-20260401_y.1000.db", at: 1000 },
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});


it("opens a fresh home and returns the data, state, cache and workspace paths", () => {
	const home = mkdtempSync(join(tmpdir(), "pl-home-tree-"));
	vi.stubEnv("PRISMALENS_HOME", home);
	try {
		expect(homeTree.database()).toBe(join(home, "data", "prismalens.db"));
		expect(existsSync(join(home, "home.json"))).toBe(true);
		expect(statSync(join(home, "data")).isDirectory()).toBe(true);
		expect(homeTree.tmp(false)).toBe(join(home, "tmp"));
		expect(existsSync(join(home, "tmp"))).toBe(false);
		expect(homeTree.tmp()).toBe(join(home, "tmp"));
		expect(statSync(join(home, "tmp")).isDirectory()).toBe(true);
		expect(homeTree.dataRuns("r1")).toBe(join(home, "data", "runs", "r1"));
		expect(homeTree.stateRuns("r1")).toBe(join(home, "state", "runs", "r1"));
		const marker = JSON.parse(readFileSync(join(home, "home.json"), "utf8")) as { instanceId: string };
		expect(homeTree.browserWeb()).toBe(join(home, "data", "browser", "web", marker.instanceId));
		expect(homeTree.endedAppSignIns()).toBe(join(home, "state", "ended-sign-ins.json"));
		expect(statSync(join(home, "state")).isDirectory()).toBe(true);
		expect(homeTree.attachments()).toBe(join(home, "data", "attachments"));
		expect(homeTree.endedToolSignIns()).toBe(join(home, "state", "ended-tool-sign-ins.json"));
		expect(homeTree.snapshots()).toBe(join(home, "data", "snapshots"));
		expect(homeTree.imageCache()).toBe(join(home, "cache", "images"));
		expect(homeTree.repos()).toBe(join(home, "repos"));
		expect(homeTree.worktrees()).toBe(join(home, "worktrees"));
	} finally {
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	}
});

const CAP = 8 * 1024 * 1024;

/** Non-repeating 4-byte counters, so a tail taken at the wrong offset differs. */
function pattern(bytes: number): Buffer {
	const out = Buffer.alloc(bytes);
	for (let i = 0; i + 4 <= bytes; i += 4) out.writeUInt32BE(i / 4 + 1, i);
	return out;
}

const fileSymlinks = (() => {
	const dir = mkdtempSync(join(tmpdir(), "pl-link-probe-"));
	try {
		writeFileSync(join(dir, "a"), "");
		symlinkSync(join(dir, "a"), join(dir, "b"), "file");
		return true;
	} catch {
		return false;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
})();

describe("retainHomeFiles (#1487)", () => {
	let root: string;
	let home: string;
	let log: string;
	let backups: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "pl-retain-"));
		home = join(root, "home");
		openHome(home);
		log = join(home, "logs", "service.log");
		backups = join(home, "data", "backups");
	});
	afterEach(() => {
		disk.full = "";
		disk.refused.length = 0;
		rmSync(root, { recursive: true, force: true });
	});

	const backup = (at: number) => `prismalens.a-b.${at}.db`;

	it("writes the last 8 MiB of an oversized log over .1, truncates the same inode and returns the bytes removed", async () => {
		mkdirSync(join(home, "logs"), { recursive: true });
		const content = pattern(CAP + 4096);
		writeFileSync(log, content);
		writeFileSync(`${log}.1`, "stale");
		const inode = statSync(log, { bigint: true }).ino;

		expect(await retainHomeFiles(home)).toBe(4096 + 5);

		expect(statSync(log).size).toBe(0);
		expect(statSync(log, { bigint: true }).ino).toBe(inode);
		expect(statSync(`${log}.1`).size).toBe(CAP);
		expect(readFileSync(`${log}.1`).equals(content.subarray(4096))).toBe(true);
	});

	it("returns the logical bytes removed from a log with no previous .1", async () => {
		mkdirSync(join(home, "logs"), { recursive: true });
		writeFileSync(log, pattern(CAP + 4096));
		expect(await retainHomeFiles(home)).toBe(4096);
	});

	it("leaves an open append descriptor writing at offset 0, with no sparse hole", async () => {
		mkdirSync(join(home, "logs"), { recursive: true });
		writeFileSync(log, pattern(CAP + 4));
		const fd = openSync(log, "a");
		try {
			await retainHomeFiles(home);
			writeSync(fd, "after");
		} finally {
			closeSync(fd);
		}
		expect(statSync(log).size).toBe(5);
		expect(readFileSync(log, "utf8")).toBe("after");
	});

	it("leaves a log of exactly 8 MiB alone", async () => {
		mkdirSync(join(home, "logs"), { recursive: true });
		const content = pattern(CAP);
		writeFileSync(log, content);
		expect(await retainHomeFiles(home)).toBe(0);
		expect(readFileSync(log).equals(content)).toBe(true);
		expect(existsSync(`${log}.1`)).toBe(false);
	});

	it("a repeat removes nothing and keeps .1", async () => {
		mkdirSync(join(home, "logs"), { recursive: true });
		const content = pattern(CAP + 4);
		writeFileSync(log, content);
		await retainHomeFiles(home);
		writeFileSync(log, "new line\n");
		expect(await retainHomeFiles(home)).toBe(0);
		expect(readFileSync(log, "utf8")).toBe("new line\n");
		expect(readFileSync(`${log}.1`).equals(content.subarray(4))).toBe(true);
	});

	it("keeps the 3 newest backups by filename timestamp, leaves unknown entries and counts the removed bytes", async () => {
		mkdirSync(backups, { recursive: true });
		// Older names get newer mtimes, so ordering by mtime keeps the wrong files.
		for (const [at, size] of [[900, 11], [1000, 13], [2000, 17], [3000, 19], [10000, 23]]) {
			writeFileSync(join(backups, backup(at)), Buffer.alloc(size));
			const mtime = new Date(2_000_000_000_000 - at * 1_000_000);
			utimesSync(join(backups, backup(at)), mtime, mtime);
		}
		writeFileSync(join(backups, "notes.txt"), "mine");
		writeFileSync(join(backups, "prismalens.invalid.1.db"), "mine");
		writeFileSync(join(backups, `${backup(1)}.bak`), "mine");
		mkdirSync(join(backups, backup(2)));

		expect(await retainHomeFiles(home)).toBe(24);

		expect(readdirSync(backups).sort()).toEqual(
			[
				backup(10000),
				backup(2000),
				backup(3000),
				backup(2),
				`${backup(1)}.bak`,
				"notes.txt",
				"prismalens.invalid.1.db",
			].sort(),
		);
		expect(await retainHomeFiles(home)).toBe(0);
		expect(readdirSync(backups)).toHaveLength(7);
	});

	it("still prunes the fourth and older backups and keeps the live log when writing service.log.1 hits ENOSPC", async () => {
		mkdirSync(join(home, "logs"), { recursive: true });
		const content = pattern(CAP + 4);
		writeFileSync(log, content);
		mkdirSync(backups, { recursive: true });
		for (const at of [1000, 2000, 3000, 4000, 5000]) writeFileSync(join(backups, backup(at)), "copy");
		disk.full = `${log}.1`;

		// It may reject, but only with the disk's error and only after both paths ran.
		const code = await retainHomeFiles(home).then(
			() => "resolved",
			(error: NodeJS.ErrnoException) => error.code,
		);

		expect(["resolved", "ENOSPC"]).toContain(code);
		expect(disk.refused).toEqual([`${log}.1`]);
		expect(readdirSync(backups).sort()).toEqual([3000, 4000, 5000].map(backup));
		expect(readFileSync(log).equals(content)).toBe(true);
	});

	it("does not follow a linked backups directory", async () => {
		const outside = join(root, "outside");
		mkdirSync(outside);
		for (const at of [1, 2, 3, 4, 5]) writeFileSync(join(outside, backup(at)), "theirs");
		mkdirSync(join(home, "data"), { recursive: true });
		rmSync(backups, { recursive: true, force: true });
		symlinkSync(outside, backups, "junction");
		expect(await retainHomeFiles(home)).toBe(0);
		expect(readdirSync(outside).sort()).toEqual([1, 2, 3, 4, 5].map(backup));
	});

	it("does not follow a linked logs directory", async () => {
		const outside = join(root, "outside");
		mkdirSync(outside);
		const content = pattern(CAP + 4);
		writeFileSync(join(outside, "service.log"), content);
		rmSync(join(home, "logs"), { recursive: true, force: true });
		symlinkSync(outside, join(home, "logs"), "junction");
		expect(await retainHomeFiles(home)).toBe(0);
		expect(readFileSync(join(outside, "service.log")).equals(content)).toBe(true);
		expect(readdirSync(outside)).toEqual(["service.log"]);
	});

	it.skipIf(!fileSymlinks)("does not follow a linked service.log (skipped: this account cannot create file symlinks)", async () => {
		mkdirSync(join(home, "logs"), { recursive: true });
		const outside = join(root, "outside.log");
		const content = pattern(CAP + 4);
		writeFileSync(outside, content);
		symlinkSync(outside, log, "file");
		expect(await retainHomeFiles(home)).toBe(0);
		expect(readFileSync(outside).equals(content)).toBe(true);
		expect(existsSync(`${log}.1`)).toBe(false);
	});

	it.skipIf(!fileSymlinks)("does not write through a linked service.log.1 (skipped: this account cannot create file symlinks)", async () => {
		mkdirSync(join(home, "logs"), { recursive: true });
		writeFileSync(log, pattern(CAP + 4));
		const outside = join(root, "outside.log");
		writeFileSync(outside, "theirs");
		symlinkSync(outside, `${log}.1`, "file");
		await retainHomeFiles(home);
		expect(readFileSync(outside, "utf8")).toBe("theirs");
	});
});
