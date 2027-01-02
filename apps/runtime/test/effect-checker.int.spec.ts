// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it, vi } from "vitest";

// Spawns the compiler, which loads cold.
vi.setConfig({ testTimeout: 30_000 });

const RUNTIME = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "pl-effect-checker-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The shipped config over a copy of the repo's layout: a glob that matches nothing reports nothing. */
function flagged(files: Record<string, string>): string[] {
	copyFileSync(join(RUNTIME, "../../tsconfig.effect.json"), join(dir, "tsconfig.effect.json"));
	const project = join(dir, "apps/runtime");
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(dirname(join(project, file)), { recursive: true });
		writeFileSync(join(project, file), text);
	}
	writeFileSync(
		join(project, "tsconfig.json"),
		JSON.stringify({
			extends: "../../tsconfig.effect.json",
			compilerOptions: { noEmit: true, lib: ["es2023", "dom"], types: [] },
			include: ["src/**/*"],
		}),
	);
	let out = "";
	try {
		execFileSync(
			process.execPath,
			[join(RUNTIME, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"), "tsc", "--pretty", "false"],
			{ cwd: project, encoding: "utf8", stdio: "pipe" },
		);
	} catch (e) {
		out = (e as { stdout: string }).stdout;
	}
	return [...out.matchAll(/^(src\/\S+?)\(.*effect\((\w+)\)/gm)].map((m) => `${m[1]} ${m[2]}`).sort();
}

it("the Effect checker refuses outside access in a listed folder, and a bare timer wherever the app clock reaches", () => {
	const both = "setTimeout(() => {}, 1);\nconsole.log(1);\n";
	expect(
		flagged({
			"src/host/previews/probe.ts": both,
			"src/bootstrap/probe.ts": both,
			"src/cli/probe.ts": both,
			"src/agents/engine/probe.spec.ts": both,
		}),
	).toEqual([
		"src/agents/engine/probe.spec.ts globalTimers",
		"src/bootstrap/probe.ts globalTimers",
		"src/host/previews/probe.ts globalConsole",
		"src/host/previews/probe.ts globalTimers",
	]);
});
