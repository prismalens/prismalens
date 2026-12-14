// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	pruneInstalledUpdate,
	rememberPendingUpdate,
} from "./pending-update.js";

const info = {
	fileName: "PrismaLens-Setup.exe",
	sha512: "ZGlnZXN0LW9uZQ==",
	isAdminRightsRequired: false,
};

let base: string;
let cacheDir: string;

/** Every file and link under `dir`, with its bytes; a link is named, not followed. */
function snapshot(dir: string): Record<string, string> {
	const found: Record<string, string> = {};
	const walk = (current: string) => {
		for (const name of readdirSync(current)) {
			const path = join(current, name);
			const key = relative(dir, path).replaceAll("\\", "/");
			const stat = lstatSync(path);
			if (stat.isSymbolicLink()) found[key] = "<link>";
			else if (stat.isDirectory()) {
				found[`${key}/`] = "<dir>";
				walk(path);
			} else found[key] = readFileSync(path, "utf8");
		}
	};
	walk(dir);
	return found;
}

function writeInfo(value: unknown) {
	writeFileSync(
		join(cacheDir, "pending", "update-info.json"),
		typeof value === "string" ? value : JSON.stringify(value),
	);
}

/** A `junction` needs no elevation on Windows; the type is ignored elsewhere. */
function link(target: string, path: string) {
	symlinkSync(target, path, "junction");
	expect(lstatSync(path).isSymbolicLink()).toBe(true);
}

beforeEach(() => {
	base = mkdtempSync(join(tmpdir(), "pending-update-"));
	cacheDir = join(base, "prismalens-updater");
	mkdirSync(join(cacheDir, "pending"), { recursive: true });
	writeInfo(info);
	writeFileSync(join(cacheDir, "pending", info.fileName), "payload");
	// Neighbors the prune never owns: the root installer, its blockmap and lookalikes.
	writeFileSync(join(cacheDir, "installer.exe"), "root installer");
	writeFileSync(join(cacheDir, "current.blockmap"), "root blockmap");
	mkdirSync(join(cacheDir, "pending-other"));
	writeFileSync(join(cacheDir, "pending-other", "keep"), "cache neighbor");
	mkdirSync(join(base, "neighbor"));
	writeFileSync(join(base, "neighbor", "keep"), "outer neighbor");
});

afterEach(() => {
	rmSync(base, { recursive: true, force: true });
});

/** `base` as it is, less the pending directory and anything added to it by the helpers. */
function withoutPending(tree: Record<string, string>) {
	return Object.fromEntries(
		Object.entries(tree).filter(
			([key]) => !key.startsWith("prismalens-updater/pending/"),
		),
	);
}

function expectKept(currentVersion: string) {
	const before = snapshot(base);
	pruneInstalledUpdate(cacheDir, currentVersion);
	expect(snapshot(base)).toStrictEqual(before);
}

describe("pruneInstalledUpdate", () => {
	it.each([
		["the same stable version", "0.6.0", "0.6.0"],
		["an older stable version", "0.5.11", "0.6.0"],
		["an older version by numeric order", "0.9.0", "0.10.0"],
		[
			"the same nightly",
			"0.6.0-nightly.20261207.1",
			"0.6.0-nightly.20261207.1",
		],
		[
			"an older nightly by numeric order",
			"0.6.0-nightly.20261207.9",
			"0.6.0-nightly.20261207.10",
		],
		[
			"a nightly of the installed stable release",
			"0.6.0-nightly.20261207.1",
			"0.6.0",
		],
	])(
		"removes only the whole pending directory for %s",
		(_name, pending, current) => {
			const expected = withoutPending(snapshot(base));
			delete expected["prismalens-updater/pending/"];
			rememberPendingUpdate(cacheDir, pending);

			pruneInstalledUpdate(cacheDir, current);

			expect(existsSync(join(cacheDir, "pending"))).toBe(false);
			const after = snapshot(base);
			// The helper may leave its own evidence in the cache root; every earlier entry is intact.
			expect(after).toMatchObject(expected);
		},
	);

	it.each([
		["a newer stable version", "0.6.1", "0.6.0"],
		["a newer version by numeric order", "0.10.0", "0.9.0"],
		["a newer nightly over stable", "0.6.1-nightly.20261207.1", "0.6.0"],
		[
			"a newer nightly over nightly",
			"0.6.0-nightly.20261207.10",
			"0.6.0-nightly.20261207.9",
		],
		[
			"a stable release over its installed nightly",
			"0.6.0",
			"0.6.0-nightly.20261207.1",
		],
	])("keeps %s", (_name, pending, current) => {
		rememberPendingUpdate(cacheDir, pending);
		expectKept(current);
	});

	it.each(["", "latest", "0.6", "0.5.x", "0.5.0garbage", "not-a-version"])(
		"keeps a download remembered with the unrecognized version %j",
		(pending) => {
			rememberPendingUpdate(cacheDir, pending);
			expectKept("0.6.0");
		},
	);

	it.each(["", "unknown", "0.6"])(
		"keeps the download when the current version is %j",
		(current) => {
			rememberPendingUpdate(cacheDir, "0.5.0");
			expectKept(current);
		},
	);

	it("keeps a download that was never remembered", () => {
		expectKept("0.6.0");
	});

	it.each([
		["truncated JSON", '{"fileName":'],
		["null", "null"],
		["no digest", { fileName: info.fileName }],
		["no file name", { sha512: info.sha512 }],
		["non-string fields", { fileName: 1, sha512: 2 }],
	])("keeps a download whose info is %s when remembered", (_name, value) => {
		writeInfo(value);
		rememberPendingUpdate(cacheDir, "0.5.0");
		expectKept("0.6.0");
	});

	it.each([
		["a different digest", { ...info, sha512: "ZGlnZXN0LXR3bw==" }],
		[
			"a different file name",
			{ ...info, fileName: "PrismaLens-Setup-next.exe" },
		],
		["malformed JSON", "{"],
	])("keeps a download whose info was replaced by %s", (_name, value) => {
		rememberPendingUpdate(cacheDir, "0.5.0");
		writeInfo(value);
		expectKept("0.6.0");
	});

	it("keeps a download whose info has gone", () => {
		rememberPendingUpdate(cacheDir, "0.5.0");
		rmSync(join(cacheDir, "pending", "update-info.json"));
		expectKept("0.6.0");
	});

	it("keeps a pending link to a directory outside the cache, and its target", () => {
		rememberPendingUpdate(cacheDir, "0.5.0");
		const outside = join(base, "outside");
		renameSync(join(cacheDir, "pending"), outside);
		link(outside, join(cacheDir, "pending"));
		expectKept("0.6.0");
	});

	it("keeps everything behind a linked cache root", () => {
		rememberPendingUpdate(cacheDir, "0.5.0");
		const outside = join(base, "outside");
		renameSync(cacheDir, outside);
		link(outside, cacheDir);
		expectKept("0.6.0");
	});
});

describe("best effort", () => {
	it.each([
		["the cache root is missing", () => rmSync(cacheDir, { recursive: true })],
		[
			"the cache root is a file",
			() => {
				rmSync(cacheDir, { recursive: true });
				writeFileSync(cacheDir, "not a directory");
			},
		],
		[
			"pending is missing",
			() => rmSync(join(cacheDir, "pending"), { recursive: true }),
		],
		[
			"pending is a file",
			() => {
				rmSync(join(cacheDir, "pending"), { recursive: true });
				writeFileSync(join(cacheDir, "pending"), "not a directory");
			},
		],
		[
			"update-info.json is a directory",
			() => {
				rmSync(join(cacheDir, "pending", "update-info.json"));
				mkdirSync(join(cacheDir, "pending", "update-info.json"));
			},
		],
	])("neither helper throws or removes anything when %s", (_name, arrange) => {
		arrange();
		const before = snapshot(base);

		expect(rememberPendingUpdate(cacheDir, "0.5.0")).toBeUndefined();
		expect(pruneInstalledUpdate(cacheDir, "0.6.0")).toBeUndefined();

		expect(snapshot(base)).toMatchObject(before);
	});
});
