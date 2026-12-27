// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoriesService } from "../../projects/repositories/repositories.service.js";
import { GitMissingError, spawnGit } from "./git-spawn.js";
import { RepoSourceService, remoteFailure } from "./repo-source.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 20 ms; 3x, rounded up to the second, at least 5 s (#1154)

let dir: string;
let path: string | undefined;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pl-nogit-"));
	path = process.env.PATH;
});
afterEach(() => {
	process.env.PATH = path;
	rmSync(dir, { recursive: true, force: true });
});

describe("no git on the PATH (#1024)", () => {
	it("says git isn't installed instead of spawn git ENOENT", async () => {
		await expect(
			spawnGit(["--version"], { cwd: dir, env: { PATH: join(dir, "empty") }, timeoutMs: 5_000 }),
		).rejects.toBeInstanceOf(GitMissingError);
	});

	it("still reports a missing folder as a missing folder", async () => {
		await expect(
			spawnGit(["--version"], { cwd: join(dir, "gone"), env: process.env as Record<string, string>, timeoutMs: 5_000 }),
		).rejects.not.toBeInstanceOf(GitMissingError);
	});

	it("adding a git URL keeps the same words, not a remote diagnosis", () => {
		const err = new GitMissingError();
		expect(remoteFailure(err, { kind: "url", source: "https://github.com/a/b.git" } as never)).toBe(err);
	});

	it("adding a folder says so with a doctor hint", async () => {
		process.env.PATH = join(dir, "empty");
		await expect(new RepoSourceService().checkFolder(dir)).rejects.toThrow(
			/Git isn't installed.*pl doctor/,
		);
	});
});

describe.runIf(process.platform === "win32")("only a git.cmd on the PATH", () => {
	it("adds a repository as a git project that says git isn't installed, not as a plain folder", async () => {
		const repo = join(dir, "repo");
		mkdirSync(repo);
		await spawnGit(["init", "-q"], { cwd: repo, env: process.env as Record<string, string>, timeoutMs: 5_000 });
		writeFileSync(join(dir, "git.cmd"), "@exit /b 3\r\n");
		process.env.PATH = dir;
		const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => data);
		const prisma = {
			withRemoved: {
				$transaction: (fn: (tx: unknown) => unknown) => fn({ repository: { findFirst: async () => null, findMany: async () => [], create } }),
			},
		};
		const service = new RepositoriesService(prisma as never, new RepoSourceService(), {} as never, {} as never);
		expect(await service.addSource({ source: repo })).toMatchObject({
			sourceKind: "folder",
			plain: false,
			syncError: "Git isn't installed, or isn't on the PATH PrismaLens runs with. Install git, then run `pl doctor` to check.",
		});
	});
});

describe("git runs from PATH, never from the folder it works in", () => {
	it.runIf(process.platform === "win32")("runs git.exe when PATH holds a git.cmd before it", async () => {
		writeFileSync(join(dir, "git.cmd"), "@exit /b 3\r\n");
		const { PATH, Path, ...rest } = process.env as Record<string, string>;
		const out = await spawnGit(["--version"], { cwd: dir, env: { ...rest, PATH: `${dir}${delimiter}${PATH ?? Path}` }, timeoutMs: 5_000 });
		expect(out.stdout).toMatch(/^git version \d/);
	});

	it.runIf(process.platform === "win32")("runs the installed git, not a git.exe in the working folder or the current folder", async () => {
		copyFileSync(process.execPath, join(dir, "git.exe"));
		const startedIn = process.cwd();
		// A shell with this set hides the folder lookup; a person's app runs without it.
		const hiding = process.env.NoDefaultCurrentDirectoryInExePath;
		delete process.env.NoDefaultCurrentDirectoryInExePath;
		process.chdir(dir);
		try {
			const out = await spawnGit(["--version"], { cwd: dir, env: process.env as Record<string, string>, timeoutMs: 5_000 });
			expect(out.stdout).toMatch(/^git version \d/);
		} finally {
			process.chdir(startedIn);
			if (hiding !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = hiding;
		}
	});
});
