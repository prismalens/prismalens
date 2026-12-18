// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { rmSync } from "@prismalens/config/held-files";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitActionsService } from "./git-actions.service.js";

vi.setConfig({ testTimeout: 18_000 }); // slowest test 5940 ms under load; 3x, rounded up to the second, at least 5 s (#1154)

const ID = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const service = (dir: string) =>
	new GitActionsService(
		{
			investigation: {
				findUnique: async () => ({
					status: "idle",
					workspace: JSON.stringify({
						layout: "single",
						cwd: dir,
						repos: [
							{
								name: "repo",
								dir,
								sourceKind: "url",
								url: "https://github.com/acme/shop.git",
								subPath: null,
								connectionId: null,
								head: "",
								branch: "feat",
								services: [],
							},
						],
					}),
				}),
			},
			job: { count: async () => 0 },
		} as never,
		{} as never,
		{} as never,
		{ withAdmission: (_id: string, work: () => Promise<unknown>) => work() } as never,
	);

describe("GitActionsService.execute: commit hooks", () => {
	let root: string;
	let dir: string;
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
	const write = (name: string, body: string) =>
		writeFileSync(join(dir, name), body);
	const hook = (name: string, body: string) => {
		const path = join(dir, ".git", "hooks", name);
		writeFileSync(path, "#!/bin/sh\n" + body + "\n");
		chmodSync(path, 0o755);
	};

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "pl-git-actions-hook-"));
		const home = join(root, "home");
		mkdirSync(home);
		writeFileSync(join(home, ".gitconfig"), "");
		for (const [k, v] of Object.entries({
			HOME: home,
			USERPROFILE: home,
			GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_TERMINAL_PROMPT: "0",
		}))
			vi.stubEnv(k, v);
		for (const k of Object.keys(process.env))
			if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY)/.test(k))
				vi.stubEnv(k, undefined);
		dir = join(root, "repo");
		execFileSync("git", ["init", "-q", "-b", "feat", dir]);
		git("config", "user.name", "Test User");
		git("config", "user.email", "test@example.com");
		git("config", "core.autocrlf", "false");
		write("a.txt", "a0\n");
		write("b.txt", "b0\n");
		git("add", ".");
		git("commit", "-q", "-m", "initial");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});

	const commit = async (files: string[]) => {
		const svc = service(dir);
		const shown = await svc.execute(ID, { action: "preview" });
		const revision = (shown as { preview: { revision: string } }).preview.revision;
		return svc.execute(ID, { action: "commit", files, revision, message: "pick a" });
	};

	it("accepts a hook that restages a selected file and commits the restaged content", async () => {
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		hook("pre-commit", "echo a2 > a.txt\ngit add a.txt");
		const before = git("rev-parse", "HEAD");
		expect(await commit(["a.txt"])).toEqual({
			message: "Committed the selected files.",
		});
		expect(git("rev-parse", "HEAD~1")).toBe(before);
		expect(git("show", "--name-only", "--format=", "HEAD")).toBe("a.txt");
		expect(git("show", "HEAD:a.txt")).toBe("a2");
		expect(git("show", "HEAD:b.txt")).toBe("b0");
	});

	it("rejects a hook that writes a non-selected file, names it and commits nothing", async () => {
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		hook("pre-commit", "echo b2 > b.txt\ngit add b.txt");
		const before = git("rev-parse", "HEAD");
		const result = await commit(["a.txt"]);
		expect(result).toMatchObject({ error: true });
		expect((result as { message: string }).message).toContain("b.txt");
		expect(git("rev-parse", "HEAD")).toBe(before);
	});

	it("rejects a hook that leaves a non-selected file modified but unstaged, names it and commits nothing", async () => {
		write("a.txt", "a1\n");
		write("b.txt", "b1\n");
		hook("pre-commit", "echo b2 > b.txt");
		const before = git("rev-parse", "HEAD");
		const result = await commit(["a.txt"]);
		expect(result).toMatchObject({ error: true });
		expect((result as { message: string }).message).toContain("b.txt");
		expect(git("rev-parse", "HEAD")).toBe(before);
	});
});
