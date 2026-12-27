// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 176 ms; 3x, rounded up to the second, at least 5 s (#1154)

const PACKAGES = resolve(__dirname, "../../../..");

/**
 * Launches whose env is passed in by their callers, each of which builds it with `gitEnv`
 * (agent-host `gitChildEnv` underneath). Anything else must build its env in the call.
 */
const ALLOWED: Record<string, string> = {
	"api/src/core/harness/git-spawn.ts":
		"spawnGit: callers pass gitEnv(...) or an env spread from it",
	"@prismalens/agent-host/src/workspace/git.ts":
		"git()/hasCommit(): workspace/index.ts passes gitEnv(...) only",
	"api/src/infrastructure/dispatch/checkout-status.ts":
		"readGit: checkoutStatus and gitIn pass gitEnv(...) or an env spread from it",
	"cli/src/cli/doctor.ts":
		"reads the user's credential.helper in their own shell; writes nothing",
};

/** A git child: by name or by the `git` path PATH resolved; spawn/execFile family, a promisified runner, or a shell string. */
const LAUNCH =
	/\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|run)\(\s*(?:"git"|'git'|`git[ `]|git\s*,)/g;
/** The env the call builds, through the one shared filter. */
const FILTERED = /env:\s*(?:{\s*\.\.\.)?(?:gitChildEnv|gitEnv)\(/;

function sources(dir: string, out: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const { name } = entry;
		if (["node_modules", "dist", "e2e", "test", "__fixtures__"].includes(name))
			continue;
		const path = join(dir, name);
		if (entry.isDirectory() || (entry.isSymbolicLink() && statSync(path).isDirectory()))
			sources(path, out);
		else if (
			/\.(c|m)?ts$/.test(name) &&
			!/\.(spec|test)\.(c|m)?ts$/.test(name) &&
			!name.endsWith(".d.ts")
		)
			out.push(path);
	}
	return out;
}

describe("every git launch filters its env (#1020)", () => {
	const roots = readdirSync(PACKAGES).flatMap((p) =>
		p.startsWith("@")
			? readdirSync(join(PACKAGES, p)).map((q) => join(PACKAGES, p, q, "src"))
			: [join(PACKAGES, p, "src")],
	);
	const files = roots.filter(existsSync).flatMap((root) => sources(root))
		.map((file) => relative(PACKAGES, file).split("\\").join("/"));

	it("finds Git launches in all four listed runners", () => {
		const runners = files.filter((file) =>
			ALLOWED[file] && readFileSync(join(PACKAGES, file), "utf8").match(LAUNCH),
		);
		expect(runners.sort()).toEqual(Object.keys(ALLOWED).sort());
	});

	// A cold Windows scan can spend 20 s opening 1,200 files. Bound each check independently.
	const batchSize = 32;
	for (let start = 0; start < files.length; start += batchSize) {
		const batch = files.slice(start, start + batchSize);
		it(`checks the Git env filter in sources starting at ${batch[0]}`, () => {
			const bad: string[] = [];
			for (const rel of batch) {
				if (ALLOWED[rel]) continue;
				const text = readFileSync(join(PACKAGES, rel), "utf8");
				for (const m of text.matchAll(LAUNCH)) {
					const call = text.slice(m.index, m.index + 600);
					if (!FILTERED.test(call)) bad.push(`${rel}:${text.slice(0, m.index).split("\n").length}`);
				}
			}
			expect(bad).toEqual([]);
		});
	}
});
