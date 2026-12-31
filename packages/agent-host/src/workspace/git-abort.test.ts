// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentHostError } from "../errors.js";
import { pathOf, programOnPath } from "../path-lookup.js";
import { git, gitEnv } from "./git.js";

describe("git() abort rejects at once (#937)", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "ah-git-abort-"));
	});

	afterEach(() => {
		if (process.platform !== "win32") {
			try {
				execFileSync("pkill", ["-f", "sleep 30"]);
			} catch {
				// pkill exits 1 when nothing matched.
			}
		}
		rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	});

	// #937: a Windows shim needs a real .exe, so the helper-outlives-git case runs on POSIX only.
	it.skipIf(process.platform === "win32")(
		"rejects within 3 s when a helper holds git's pipes open after the abort",
		async () => {
			const bin = join(dir, "bin");
			mkdirSync(bin);
			const fake = join(bin, "git");
			writeFileSync(fake, "#!/bin/sh\nsleep 30 &\nsleep 30\n");
			chmodSync(fake, 0o755);
			const env = gitEnv(process.env);
			env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`;
			const ctl = new AbortController();
			setTimeout(() => ctl.abort(), 200);

			const started = Date.now();
			const err = await git(["status"], {
				cwd: dir,
				env,
				signal: ctl.signal,
			}).catch((e: unknown) => e);
			const elapsed = Date.now() - started;

			expect(elapsed).toBeLessThan(3000);
			expect(err).toMatchObject({ name: "AgentHostError", code: "git-failed" });
			expect((err as AgentHostError).code).toBe("git-failed");
			expect((err as AgentHostError).message).toMatch(/^git status:/);
		},
	);

	it("rejects an already-aborted signal at once with git-failed", async () => {
		// The first PATH lookup of git is not what this times.
		programOnPath("git", pathOf(gitEnv(process.env)));
		const started = Date.now();
		const err = await git(["--version"], {
			cwd: dir,
			env: gitEnv(process.env),
			signal: AbortSignal.abort(),
		}).catch((e: unknown) => e);
		const elapsed = Date.now() - started;

		expect(elapsed).toBeLessThan(3000);
		expect(err).toMatchObject({ name: "AgentHostError", code: "git-failed" });
		expect((err as AgentHostError).code).toBe("git-failed");
		expect((err as AgentHostError).message).toMatch(/^git --version:/);
	});

	// #937: execFile leaves stdin an open pipe, so hash-object --stdin blocks until the abort on every platform.
	it("rejects within 3 s when an abort fires on a git that is blocked reading stdin", async () => {
		const ctl = new AbortController();
		setTimeout(() => ctl.abort(), 200);

		const started = Date.now();
		const err = await git(["hash-object", "--stdin"], {
			cwd: dir,
			env: gitEnv(process.env),
			signal: ctl.signal,
		}).catch((e: unknown) => e);
		const elapsed = Date.now() - started;

		expect(elapsed).toBeLessThan(3000);
		expect(err).toMatchObject({ name: "AgentHostError", code: "git-failed" });
		expect((err as AgentHostError).code).toBe("git-failed");
		expect((err as AgentHostError).message).toMatch(/^git hash-object:/);
	});
});
