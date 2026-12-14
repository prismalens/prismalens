// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Where a git URL is cloned once, and moving that folder (#925), on real git. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { objectDirFor } from "../../modules/investigations/evidence-blob.js";
import {
	mirrorRoot,
	setMirrorLocations,
	sweepOldMirrors,
	sweepUnusedMirrors,
} from "./mirror-location.js";
import { mirrorPathFor, RepoSourceService } from "./repo-source.service.js";
import { DEFAULT_RUN_WORKSPACE_SETTINGS } from "@prismalens/contracts";
import { releaseWorktreesIn, setRunWorkspaceSource } from "./run-worktree.js";

vi.setConfig({ testTimeout: 16_000 }); // slowest test 5307 ms; 3x, rounded up to the second, at least 5 s (#1154)

const git = (args: string[], cwd: string) =>
	execFileSync("git", args, {
		cwd,
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
	})
		.toString()
		.trim();

let tmp: string;
let restoreHome: () => void;

/** A remote with one commit on main, served from `tmp`. */
function remote(name = "remote"): string {
	const work = join(tmp, `${name}-work`);
	git(["init", "-q", "-b", "main", work], tmp);
	writeFileSync(join(work, "a.txt"), "v1");
	git(["add", "a.txt"], work);
	git(["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "-m", "init"], work);
	const bare = join(tmp, `${name}.git`);
	git(["clone", "-q", "--bare", work, bare], tmp);
	return `https://git.test/${name}.git`;
}

const snap = (url: string, dest: string, run: string) =>
	new RepoSourceService().snapshot(
		{ kind: "url", source: url, defaultBranch: "main" },
		dest,
		undefined,
		undefined,
		run,
	);

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "pl-copies-"));
	// A short URL read from `tmp`: a file:// URL nests its whole path in the copy's, past Git's Windows limit.
	const config = join(tmp, "gitconfig");
	const base = `file://${tmp.replaceAll("\\", "/")}/`;
	git(["config", "--file", config, `url.${base}.insteadOf`, "https://git.test/"], tmp);
	vi.stubEnv("GIT_CONFIG_GLOBAL", config);
	restoreHome = openTestHome(join(tmp, "app")).restore;
	setMirrorLocations(null);
	// Remove unless changed, so a released worktree lets go of its copy (the default keeps it).
	setRunWorkspaceSource({
		global: () => ({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "remove-unless-changed" } }),
		override: () => undefined,
		locations: () => [],
		serviceIdOf: async () => null,
		record: () => {},
	});
});

afterEach(() => {
	setRunWorkspaceSource(null);
	setMirrorLocations(null);
	restoreHome();
	vi.unstubAllEnvs();
	rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe("the cloned copies folder", () => {
	it("defaults to repos in the data folder, and a new folder takes the next clone", async () => {
		const url = remote();
		expect(mirrorRoot()).toBe(join(tmp, "app", "repos"));
		await snap(url, join(tmp, "ws", "pl-r1"), "r1");
		expect(existsSync(join(mirrorPathFor(url, join(tmp, "app", "repos")), "HEAD"))).toBe(true);

		const moved = join(tmp, "copies");
		setMirrorLocations(moved, [join(tmp, "app", "repos")]);
		await snap(url, join(tmp, "ws", "pl-r2"), "r2");
		expect(existsSync(join(mirrorPathFor(url, moved), "HEAD"))).toBe(true);
		await releaseWorktreesIn(join(tmp, "ws", "pl-r1"));
		await releaseWorktreesIn(join(tmp, "ws", "pl-r2"));
	});

	it("an old copy is still read for evidence, and removed once no worktree uses it", async () => {
		const url = remote();
		const old = join(tmp, "app", "repos");
		const kept = join(tmp, "ws", "pl-r1");
		await snap(url, kept, "r1");
		setMirrorLocations(join(tmp, "copies"), [old]);
		const recorded = { sourceKind: "url", url } as Parameters<typeof objectDirFor>[0];
		expect(objectDirFor(recorded)).toBe(mirrorPathFor(url, old));

		// The run's worktree still hangs off the old copy: it stays.
		expect(await sweepOldMirrors()).toEqual([old]);
		expect(existsSync(mirrorPathFor(url, old))).toBe(true);

		await releaseWorktreesIn(kept);
		expect(await sweepOldMirrors()).toEqual([]);
		expect(existsSync(mirrorPathFor(url, old))).toBe(false);
	});

	it("keeps the current copies when the new folder sits inside an old one", async () => {
		const url = remote();
		const old = join(tmp, "copies");
		const now = join(old, "nested");
		setMirrorLocations(now, [old]);
		const ws = join(tmp, "ws", "pl-r1");
		await snap(url, ws, "r1");
		await releaseWorktreesIn(ws);
		await sweepOldMirrors();
		expect(existsSync(join(mirrorPathFor(url, now), "HEAD"))).toBe(true);
	});

	it("never deletes a folder in an old location that is not a copy it made", async () => {
		const old = join(tmp, "old");
		const theirs = join(old, "host", "theirs.git");
		mkdirSync(theirs, { recursive: true });
		git(["init", "-q", "--bare", theirs], tmp);
		setMirrorLocations(join(tmp, "copies"), [old]);
		await sweepOldMirrors();
		expect(existsSync(join(theirs, "HEAD"))).toBe(true);
	});

	it("never deletes a --mirror clone the user made in an old location", async () => {
		const url = remote();
		const old = join(tmp, "old");
		const theirs = join(old, "host", "personal.git");
		mkdirSync(join(old, "host"), { recursive: true });
		git(["clone", "-q", "--mirror", url, theirs], tmp);
		setMirrorLocations(join(tmp, "copies"), [old]);
		await sweepOldMirrors();
		expect(existsSync(join(theirs, "HEAD"))).toBe(true);
	});
});

/** A copy the product made in the default folder, with no worktree left on it. */
async function copy(name: string): Promise<string> {
	const url = remote(name);
	const ws = join(tmp, "ws", `pl-${name}`);
	await snap(url, ws, name);
	await releaseWorktreesIn(ws);
	return mirrorPathFor(url, join(tmp, "app", "repos"));
}

const referencing =
	(...paths: string[]) =>
	async (): Promise<ReadonlySet<string>> =>
		new Set(paths);

describe("sweeping unused copies", () => {
	it("removes an unreferenced copy and keeps a referenced one", async () => {
		const used = await copy("used");
		const unused = await copy("unused");
		expect(existsSync(join(used, "HEAD"))).toBe(true);
		expect(existsSync(join(unused, "HEAD"))).toBe(true);

		await sweepUnusedMirrors(referencing(used));

		expect(existsSync(unused)).toBe(false);
		expect(existsSync(join(used, "HEAD"))).toBe(true);
	});

	it("keeps an unreferenced copy a linked worktree still hangs off", async () => {
		const unused = await copy("unused");
		const url = remote("busy");
		const ws = join(tmp, "ws", "pl-busy");
		await snap(url, ws, "busy");
		const busy = mirrorPathFor(url, join(tmp, "app", "repos"));

		await sweepUnusedMirrors(referencing());

		expect(existsSync(unused)).toBe(false);
		expect(existsSync(join(busy, "HEAD"))).toBe(true);
		expect(git(["rev-parse", "--is-inside-work-tree"], ws)).toBe("true");
		expect(git(["log", "-1", "--format=%s"], ws)).toBe("init");
		await releaseWorktreesIn(ws);
	});

	it("removes an unreferenced copy under a team.git namespace and keeps the repositories it did not make there", async () => {
		const nested = await copy("team.git/repo");
		const namespace = join(tmp, "app", "repos", "git.test", "team.git");
		expect(dirname(nested)).toBe(namespace);
		const bare = join(namespace, "theirs.git");
		const mirrored = join(namespace, "personal.git");
		git(["init", "-q", "--bare", bare], tmp);
		git(["clone", "-q", "--mirror", remote("personal"), mirrored], tmp);

		await sweepUnusedMirrors(referencing());

		expect(existsSync(nested)).toBe(false);
		expect(existsSync(join(bare, "HEAD"))).toBe(true);
		expect(existsSync(join(mirrored, "HEAD"))).toBe(true);
	});

	it("never deletes a repository it did not make", async () => {
		const unused = await copy("unused");
		const host = join(tmp, "app", "repos", "host");
		const bare = join(host, "theirs.git");
		const mirrored = join(host, "personal.git");
		mkdirSync(bare, { recursive: true });
		git(["init", "-q", "--bare", bare], tmp);
		git(["clone", "-q", "--mirror", remote("personal"), mirrored], tmp);

		await sweepUnusedMirrors(referencing());

		expect(existsSync(unused)).toBe(false);
		expect(existsSync(join(bare, "HEAD"))).toBe(true);
		expect(existsSync(join(mirrored, "HEAD"))).toBe(true);
	});

	it("never deletes what a link in the folder points to", async () => {
		const unused = await copy("unused");
		// Two real copies moved outside: one linked as a copy, one inside a linked folder.
		const direct = join(tmp, "outside", "direct.git");
		const nested = join(tmp, "outside", "folder", "nested.git");
		mkdirSync(dirname(nested), { recursive: true });
		renameSync(await copy("direct"), direct);
		renameSync(await copy("nested"), nested);
		const repos = join(tmp, "app", "repos");
		symlinkSync(direct, join(repos, "linked.git"), "junction");
		symlinkSync(dirname(nested), join(repos, "linked-folder"), "junction");

		await sweepUnusedMirrors(referencing());

		expect(existsSync(unused)).toBe(false);
		expect(existsSync(join(direct, "HEAD"))).toBe(true);
		expect(existsSync(join(nested, "HEAD"))).toBe(true);
	});
});
