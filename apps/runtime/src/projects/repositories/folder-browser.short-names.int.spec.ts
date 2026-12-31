// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { browseFolders } from "./folder-browser.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 97 ms; 3x, rounded up to the second, at least 5 s (#1154)

let root: string;
beforeEach(() => {
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-short-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.runIf(process.platform === "win32")(
	"on Windows, lists a folder under a short 8.3 name by its name on disk",
	async (ctx) => {
		const long = join(root, "a folder with a long name");
		mkdirSync(join(long, "inner"), { recursive: true });
		const short = spawnSync(
			"cmd.exe",
			["/d", "/s", "/c", `"for %I in ("${long}") do @echo %~sI"`],
			{ encoding: "utf8", windowsHide: true, windowsVerbatimArguments: true },
		).stdout.trim();
		if (!short.includes("~")) ctx.skip("this volume makes no short names");
		expect(await browseFolders(short)).toMatchObject({
			ok: true,
			path: long,
			entries: [{ name: "inner", path: join(long, "inner") }],
		});
	},
);
