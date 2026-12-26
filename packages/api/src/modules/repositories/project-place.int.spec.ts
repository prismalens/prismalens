// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Where a folder stands, read from the files real git writes. */
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { forgetPlace, placeOf } from "./project-place.js";

vi.setConfig({ testTimeout: 15_000 });

let root = "";
beforeAll(() => {
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-place-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.email=t@t.local", "-c", "user.name=T", ...args],
		{ cwd, encoding: "utf8" },
	).trim();

function repo(name: string, commit = true): string {
	const dir = join(root, name);
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", "main");
	if (commit) {
		writeFileSync(join(dir, "a.txt"), "v1");
		git(dir, "add", "a.txt");
		git(dir, "commit", "-q", "-m", "init");
	}
	return dir;
}

/** A read that waits out a slow disk, so a loaded machine can't answer `unknown`. */
const place = (path: string) => placeOf(path, 10_000);

/** A path on a drive or mount this computer does not have. */
function awayPath(): string {
	if (process.platform !== "win32") return "/mnt/pl-absent-drive/repo";
	const letter = [..."QRSTUVWXYZ"].find((l) => !existsSync(`${l}:\\`));
	if (!letter) throw new Error("every drive letter is taken");
	return `${letter}:\\pl-absent\\repo`;
}

describe("placeOf", () => {
	it("is here with its branch and no remote for a repository never pushed", async () => {
		expect(await place(repo("local"))).toEqual({
			state: "here",
			branch: "main",
		});
	});

	it("names origin as owner/repository in the address's own spelling, over another remote", async () => {
		const dir = repo("pushed");
		git(dir, "remote", "add", "backup", "https://gitlab.com/other/copy.git");
		git(dir, "remote", "add", "origin", "git@github.com:Acme/Shop.git");

		expect(await place(dir)).toEqual({
			state: "here",
			branch: "main",
			remote: {
				host: "github.com",
				name: "Acme/Shop",
				url: "https://github.com/acme/shop",
			},
		});
	});

	it("is empty before the first commit, and not once the branch is only in packed refs", async () => {
		expect(await place(repo("empty", false))).toEqual({
			state: "here",
			branch: "main",
			empty: true,
		});
		const packed = repo("packed");
		git(packed, "pack-refs", "--all");
		expect(await place(packed)).toEqual({ state: "here", branch: "main" });
	});

	it("reads a linked worktree's own branch", async () => {
		const dir = repo("linked-main");
		const tree = join(root, "linked-tree");
		git(dir, "worktree", "add", "-q", "-b", "side", tree);

		expect(await place(tree)).toEqual({ state: "here", branch: "side" });
	});

	it("has no branch for a folder without git or a detached checkout", async () => {
		const plain = join(root, "plain");
		mkdirSync(plain);
		expect(await place(plain)).toEqual({ state: "here", branch: null });
		const detached = repo("detached");
		git(detached, "checkout", "-q", "--detach");
		expect(await place(detached)).toEqual({ state: "here", branch: null });
	});

	it("is gone for a folder that is not there, and for a file in its place", async () => {
		expect(await place(join(root, "nope"))).toEqual({
			state: "gone",
			branch: null,
		});
		const file = join(root, "a-file");
		writeFileSync(file, "x");
		expect(await place(file)).toEqual({ state: "gone", branch: null });
	});

	it("is away when the drive that would hold it is not connected", async () => {
		expect(await place(awayPath())).toEqual({ state: "away", branch: null });
	});

	it("keeps a read for a moment, and reads again once told the folder changed", async () => {
		const dir = repo("changed");
		await place(dir);
		git(dir, "checkout", "-q", "-b", "next");
		expect((await place(dir)).branch).toBe("main");
		forgetPlace(dir);
		expect((await place(dir)).branch).toBe("next");
	});
});
