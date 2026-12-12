// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const DB_PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(DB_PKG_DIR, "../../..");
const DB_INIT = join(DB_PKG_DIR, "scripts", "db-init.ts");

const scratch = mkdtempSync(join(tmpdir(), "pl-home0-dbinit-"));
// db-init.ts imports dotenv/config with the package as cwd: point it at an empty file so a developer's .env cannot set a home.
const EMPTY_ENV = join(scratch, "empty.env");
writeFileSync(EMPTY_ENV, "");
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function runDbInit(extraEnv: Record<string, string | undefined>) {
	const userHome = join(scratch, "default-user");
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (v === undefined) continue;
		if (
			k === "VITEST" ||
			k === "JEST_WORKER_ID" ||
			k === "PRISMALENS_TEST_ROOT" ||
			k === "PRISMALENS_WORKSPACE_DIR" ||
			k === "PRISMALENS_HOME" ||
			k === "PRISMALENS_INSTALL_DIR"
		) {
			continue;
		}
		env[k] = v;
	}
	env.HOME = userHome;
	env.USERPROFILE = userHome;
	env.XDG_DATA_HOME = join(scratch, "xdg-data");
	env.LOCALAPPDATA = join(scratch, "localappdata");
	env.NODE_ENV = "production";
	env.PRISMALENS_SEED_DEMO = "0";
	env.DOTENV_CONFIG_PATH = EMPTY_ENV;
	for (const [k, v] of Object.entries(extraEnv)) {
		if (v === undefined) delete env[k];
		else env[k] = v;
	}
	return spawnSync(process.execPath, ["--import", "tsx", DB_INIT], {
		cwd: DB_PKG_DIR,
		env,
		encoding: "utf8",
		timeout: 30_000,
		windowsHide: true,
	});
}

describe("HOME0: pnpm db:init home resolution and refusals (§3, §9.6)", () => {
	it(
		"refuses PRISMALENS_WORKSPACE_DIR (R1) with exit 1 and writes no database",
		() => {
			const oldWs = join(scratch, "r1-ws");
			const r = runDbInit({ PRISMALENS_WORKSPACE_DIR: oldWs });
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				`PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to ${oldWs}; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default`,
			);
			expect(existsSync(join(oldWs, "prismalens.db"))).toBe(false);
		},
		30_000,
	);

	it(
		"refuses relative PRISMALENS_HOME (R2) with exit 1",
		() => {
			const r = runDbInit({ PRISMALENS_HOME: "rel-db-home" });
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				'PRISMALENS_HOME must be an absolute path, got "rel-db-home"',
			);
		},
		30_000,
	);

	it(
		"refuses overlapping PRISMALENS_HOME and PRISMALENS_INSTALL_DIR (R3) with exit 1",
		() => {
			const same = join(scratch, "r3-same");
			const r = runDbInit({
				PRISMALENS_HOME: same,
				PRISMALENS_INSTALL_DIR: same,
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				`The home (${same}) and the install folder (${same}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
			);
			expect(existsSync(join(same, "prismalens.db"))).toBe(false);
		},
		30_000,
	);

	it(
		"writes prismalens.db to the source checkout dev home rather than ~/.prismalens when PRISMALENS_HOME is unset",
		() => {
			const userHome = join(scratch, "dev-user");
			const hash8 = createHash("sha256")
				.update(REPO_ROOT)
				.digest("hex")
				.slice(0, 8);
			const expectedDevHome = join(
				userHome,
				".prismalens-dev",
				`${basename(REPO_ROOT)}-${hash8}`,
			);

			const r = runDbInit({
				HOME: userHome,
				USERPROFILE: userHome,
			});
			expect(r.status).toBe(0);
			expect(existsSync(join(expectedDevHome, "data", "prismalens.db"))).toBe(true);
			expect(existsSync(join(userHome, ".prismalens", "data", "prismalens.db"))).toBe(
				false,
			);
		},
		30_000,
	);

	it(
		"writes prismalens.db to H/data/prismalens.db when PRISMALENS_HOME is set",
		() => {
			const explicitHome = join(scratch, "explicit-db-home");
			const r = runDbInit({ PRISMALENS_HOME: explicitHome });
			expect(r.status).toBe(0);
			expect(existsSync(join(explicitHome, "data", "prismalens.db"))).toBe(true);
		},
		30_000,
	);

	it(
		"reads PRISMALENS_HOME from the .env DOTENV_CONFIG_PATH names (the control: the empty-file default is what keeps a developer .env out)",
		() => {
			const outside = mkdtempSync(join(tmpdir(), "pl-home0-dbinit-outside-"));
			const hostileHome = join(outside, "from-dotenv");
			const hostileEnv = join(scratch, "hostile-pointed.env");
			writeFileSync(hostileEnv, `PRISMALENS_HOME=${hostileHome}\n`);
			try {
				const r = runDbInit({ DOTENV_CONFIG_PATH: hostileEnv });
				expect(r.status).toBe(0);
				expect(existsSync(join(hostileHome, "data", "prismalens.db"))).toBe(true);
			} finally {
				rmSync(outside, { recursive: true, force: true });
			}
		},
		30_000,
	);
});
