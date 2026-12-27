// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Electron's `fs` inside an archive: every stat makes up a new inode and new times, and the
 * archive itself is a folder unless `process.noAsar` is set.
 */
const disk = vi.hoisted(() => ({
	reads: 0n,
	innerSize: 10n,
	archive: { ino: 7n, size: 1000n, mtimeNs: 5n, ctimeNs: 6n },
	archiveIsFolder: false,
	adapter: "",
}));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const statSync = (path: string, options?: unknown) => {
		const stat = (file: boolean, facts: object) => ({ dev: 1n, ...facts, isFile: () => file });
		if (path.endsWith(".asar")) {
			const raw = (process as { noAsar?: boolean }).noAsar === true && !disk.archiveIsFolder && !path.endsWith("folder.asar");
			return stat(raw, disk.archive);
		}
		// A link before the `..`: only the path as given reaches the file.
		if (path.includes("..")) return stat(true, { ino: 3n, size: 3n, mtimeNs: 3n, ctimeNs: 3n });
		if (/\.asar[\\/]/.test(path)) {
			const made = ++disk.reads;
			return stat(true, { ino: made, size: disk.innerSize, mtimeNs: made, ctimeNs: made });
		}
		return fs.statSync(path, options as never);
	};
	return { ...fs, default: { ...fs, statSync }, statSync };
});

const archive = resolve("app", "resources", "prismalens.asar");
const adapter = join(archive, "prismalens", "adapter.mjs");
vi.mock("../../host/config/harness-selection.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../host/config/harness-selection.js")>()),
	harnessLaunch: () => ({ shipped: true, command: process.execPath, args: [disk.adapter] }),
}));

const { agentPair, checkRuntimeKey } = await import("./agent-readiness.js");
const claude = { key: "claude-code", harness: "claude-code", id: null, home: null } as const;
const settings = { binaryPaths: { "claude-code": process.execPath } };
const key = () => checkRuntimeKey(claude as never, settings as never, {});

beforeEach(() => {
	disk.adapter = adapter;
	disk.innerSize = 10n;
	disk.archive = { ino: 7n, size: 1000n, mtimeNs: 5n, ctimeNs: 6n };
	disk.archiveIsFolder = false;
});

describe("the runtime key of an agent whose adapter is inside the desktop app's archive", () => {
	it("stays the same from one read to the next", () => {
		const before = disk.reads;
		const first = key();
		expect(key()).toBe(first);
		expect(disk.reads - before).toBe(2n);
		expect(agentPair("claude-code", settings as never).adapter?.[0]).toBe(adapter);
	});

	it("changes when an update replaces the archive", () => {
		const first = key();
		disk.archive = { ...disk.archive, mtimeNs: 50n };
		expect(key()).not.toBe(first);
	});

	it("changes when the adapter's size does", () => {
		const first = key();
		disk.innerSize = 11n;
		expect(key()).not.toBe(first);
	});

	it("reads a real folder named .asar as any other folder: a rewritten adapter changes the key", () => {
		disk.archiveIsFolder = true;
		const first = key();
		expect(key()).not.toBe(first);
	});

	it("stays the same when a folder above the archive is named .asar too", () => {
		disk.adapter = resolve("folder.asar", "resources", "prismalens.asar", "adapter.mjs");
		const first = key();
		expect(key()).toBe(first);
	});

	it("leaves archive support as it found it", () => {
		const electron = process as { noAsar?: boolean };
		const was = electron.noAsar;
		electron.noAsar = false;
		try {
			key();
			expect(electron.noAsar).toBe(false);
		} finally {
			electron.noAsar = was;
		}
	});
});

it("reads an adapter by the path as given, so a link before a .. is followed", () => {
	disk.adapter = `${resolve("tools", "current")}/../adapter.mjs`;
	expect(agentPair("claude-code", settings as never)).toMatchObject({
		adapter: [resolve("tools", "adapter.mjs"), "1", "3", "3", "3", "3"],
		missing: null,
	});
});
