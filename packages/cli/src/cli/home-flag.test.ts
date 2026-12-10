// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The bin settles the home before any command runs: --home sets it, --workspace and the retired
// variable are refused, and so is a home overlapping the install folder (fslayout1 §2.1).
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const BIN = fileURLToPath(new URL("../../bin/prismalens.ts", import.meta.url));
const TSX = pathToFileURL(
	createRequire(import.meta.url).resolve("tsx/esm"),
).href;

function pl(args: string[], env: Record<string, string | undefined> = {}, cwd?: string) {
	const run = spawnSync(process.execPath, ["--import", TSX, BIN, ...args], {
		encoding: "utf8",
		cwd,
		env: { ...process.env, NO_COLOR: "1", ...env },
		timeout: 60_000,
	});
	return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

describe("the bin's home", () => {
	it("refuses --workspace, naming --home, and changes nothing", () => {
		const run = pl(["reset", "--yes", "--workspace", join(tmpdir(), "w")]);
		expect(run.status).toBe(1);
		expect(run.out).toContain(
			"--workspace was replaced by --home in 0.6.0; pass --home <same folder>",
		);
	});

	it("refuses PRISMALENS_WORKSPACE_DIR with the message that names PRISMALENS_HOME", () => {
		const old = join(tmpdir(), "old-ws");
		const run = pl(["reset", "--yes"], { PRISMALENS_WORKSPACE_DIR: old });
		expect(run.status).toBe(1);
		expect(run.out).toContain(
			`PRISMALENS_WORKSPACE_DIR was replaced by PRISMALENS_HOME in 0.6.0; set PRISMALENS_HOME=${old} (a 0.5.x workspace there is not opened by 0.6.0)`,
		);
	});

	it("refuses a home equal to the install folder before the command runs", () => {
		const shared = mkdtempSync(join(tmpdir(), "shared-"));
		const run = pl(["reset", "--yes", "--home", shared], {
			PRISMALENS_INSTALL_DIR: shared,
		});
		expect(run.status).toBe(1);
		expect(run.out).toContain(
			`PRISMALENS_HOME (${shared}) and the install folder (${shared}) overlap; choose two separate folders, neither inside the other. Nothing was changed.`,
		);
	});

	it("makes a relative --home absolute from the working directory, and the command uses it", () => {
		const cwd = mkdtempSync(join(tmpdir(), "cwd-"));
		const run = pl(["reset", "--yes", "--home", "nowhere"], {}, cwd);
		expect(run.status).toBe(1);
		expect(run.out).toContain(
			`${join(cwd, "nowhere")} does not exist; nothing to reset`,
		);
	});
});
