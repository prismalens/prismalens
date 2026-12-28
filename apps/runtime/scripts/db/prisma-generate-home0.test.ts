// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const DB_PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PRISMA_BIN = createRequire(import.meta.url).resolve(
	"prisma/build/index.js",
);

const scratch = mkdtempSync(join(tmpdir(), "pl-home0-generate-"));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

/** Every file or folder under `dir` that a PrismaLens home would hold: a secret file or a `.prismalens*` folder. */
function homeStrays(dir: string, root = dir): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const at = join(dir, entry.name);
		if (/^PRISMALENS_.*_FILE$/.test(entry.name) || /^\.prismalens/.test(entry.name))
			found.push(relative(root, at).replaceAll("\\", "/"));
		if (entry.isDirectory()) found.push(...homeStrays(at, root));
	}
	return found.sort();
}

describe("HOME0: prisma generate writes no home secrets (PR #1422)", () => {
	it("pnpm db:generate (prisma generate --config prisma.config.ts) exits 0 and leaves no PRISMALENS_*_FILE secret and no .prismalens* folder under the ambient home", () => {
		const user = join(scratch, "user");
		const dirs = {
			APPDATA: join(scratch, "appdata"),
			LOCALAPPDATA: join(scratch, "localappdata"),
			XDG_CONFIG_HOME: join(scratch, "xdg-config"),
			XDG_DATA_HOME: join(scratch, "xdg-data"),
			XDG_STATE_HOME: join(scratch, "xdg-state"),
			XDG_CACHE_HOME: join(scratch, "xdg-cache"),
		};
		for (const d of [user, ...Object.values(dirs)])
			mkdirSync(d, { recursive: true });
		const env: Record<string, string> = {};
		for (const [k, v] of Object.entries(process.env)) {
			if (v === undefined) continue;
			if (k === "VITEST" || k === "JEST_WORKER_ID" || k.startsWith("PRISMALENS_"))
				continue;
			env[k] = v;
		}
		Object.assign(env, dirs, { HOME: user, USERPROFILE: user });
		writeFileSync(join(scratch, "empty.env"), "");
		env.DOTENV_CONFIG_PATH = join(scratch, "empty.env");

		const r = spawnSync(
			process.execPath,
			[PRISMA_BIN, "generate", "--config", "prisma.config.ts"],
			{ cwd: DB_PKG_DIR, env, encoding: "utf8", timeout: 120_000, windowsHide: true },
		);

		expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
		expect(r.stdout).toContain("Generated Prisma Client");
		expect(homeStrays(scratch)).toEqual([]);
	}, 150_000);
});
