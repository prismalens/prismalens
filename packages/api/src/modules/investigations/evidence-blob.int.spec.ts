// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The evidence blob read (proposal item 2): real git on mkdtemp repos, no
 * spawn mock, so each fence is what git did, not the argv we built.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVIDENCE_BLOB_MAX_BYTES, type RunWorkspace } from "@prismalens/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mirrorPathFor } from "../../core/harness/repo-source.service.js";
import { EvidenceRequestRefused, readEvidenceBlob } from "./evidence-blob.js";

vi.setConfig({ testTimeout: 10_000 }); // slowest test 3027 ms; 3x, rounded up to the second, at least 5 s (#1154)

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
const ID = ["-c", "user.email=t@t.local", "-c", "user.name=T"];

function git(args: string[], cwd: string, input?: string): string {
	return execFileSync("git", [...ID, ...args], { cwd, env: GIT_ENV, input })
		.toString()
		.trim();
}

function commitAll(dir: string, msg: string): string {
	git(["add", "--", "."], dir);
	git(["commit", "-q", "-m", msg], dir);
	return git(["rev-parse", "HEAD"], dir);
}

/** A symlink entry written straight into the index: no filesystem symlink needed. */
function addSymlink(dir: string, name: string, target: string): void {
	const oid = git(["hash-object", "-w", "--stdin"], dir, target);
	git(["update-index", "--add", "--cacheinfo", `120000,${oid},${name}`], dir);
}

function workspace(
	head: string,
	repo: Partial<RunWorkspace["repos"][number]>,
): RunWorkspace {
	return {
		layout: "single",
		cwd: "/gone/run/repo",
		repos: [
			{
				name: "repo",
				dir: "/gone/run/repo",
				sourceKind: "folder",
				url: "",
				subPath: null,
				connectionId: null,
				head,
				branch: "main",
				services: ["checkout"],
				...repo,
			},
		],
	};
}

let fixture: string;
let root: string;
let src: string;
let head: string;
let ws: RunWorkspace;

beforeAll(() => {
	fixture = mkdtempSync(join(tmpdir(), "pl-evidence-template-"));
	const src = join(fixture, "src-repo");
	mkdirSync(join(src, "src", "db"), { recursive: true });
	git(["init", "-q", "-b", "main", src], fixture);
	writeFileSync(join(src, "src", "db", "pool.ts"), "const max = 10;\n");
	writeFileSync(join(src, "logo.png"), Buffer.from([0x89, 0x50, 0, 0, 1, 2]));
	git(["add", "-A"], src);
	addSymlink(src, "escape", "../../../../etc/passwd");
	addSymlink(src, "dirlink", "src");
	// Committed from the index as is: `add -A` would drop links the checkout never made.
	git(["commit", "-q", "-m", "init"], src);
	head = git(["rev-parse", "HEAD"], src);
	const modes = git(["ls-tree", head, "--", "escape", "dirlink"], src)
		.split("\n")
		.map((l) => l.slice(0, 6));
	expect(modes).toEqual(["120000", "120000"]);
});

afterAll(() => rmSync(fixture, { recursive: true, force: true }));

beforeEach(() => {
	// Copy the index and object store too. Tests commit changes and remove .git independently.
	root = mkdtempSync(join(tmpdir(), "pl-evidence-"));
	src = join(root, "src-repo");
	cpSync(join(fixture, "src-repo"), src, { recursive: true });
	ws = workspace(head, { url: src });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("readEvidenceBlob: a folder source", () => {
	it("serves the tracked blob at the recorded commit, not what the folder holds now", async () => {
		writeFileSync(join(src, "src", "db", "pool.ts"), "const max = 50;\n");
		commitAll(src, "later");
		writeFileSync(join(src, "src", "db", "pool.ts"), "WIP edit\n");
		const blob = await readEvidenceBlob(ws, head, "src/db/pool.ts");
		expect(blob).toEqual({
			state: "ok",
			repo: "repo",
			sha: head,
			path: "src/db/pool.ts",
			kind: "file",
			size: 16,
			oid: git(["rev-parse", `${head}:src/db/pool.ts`], src),
			content: "const max = 10;\n",
			omitted: null,
		});
	});

	it("an untracked or uncommitted file was never in the commit: not retained", async () => {
		writeFileSync(join(src, "notes.txt"), "scratch");
		const blob = await readEvidenceBlob(ws, head, "notes.txt");
		expect(blob).toMatchObject({ state: "unavailable", reason: "not-retained" });
	});

	it("a directory or a submodule is not a file", async () => {
		const blob = await readEvidenceBlob(ws, head, "src/db");
		expect(blob).toMatchObject({ state: "unavailable", reason: "not-a-file" });
	});

	it("a binary blob is named, not sent", async () => {
		const blob = await readEvidenceBlob(ws, head, "logo.png");
		expect(blob).toMatchObject({ state: "ok", content: null, omitted: "binary", size: 6 });
	});

	it("a committed file of Latin-1 bytes with no NUL reads as binary", async () => {
		writeFileSync(join(src, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
		const nextHead = commitAll(src, "add latin1");
		const nextWs = workspace(nextHead, { url: src });
		const blob = await readEvidenceBlob(nextWs, nextHead, "latin1.txt");
		expect(blob).toMatchObject({
			state: "ok",
			content: null,
			omitted: "binary",
		});
	});

	it("a committed UTF-8 file with multibyte text reads back exactly that string with omitted null", async () => {
		const text = "caf\u00e9 \u2713\n";
		writeFileSync(join(src, "utf8.txt"), text);
		const nextHead = commitAll(src, "add utf8");
		const nextWs = workspace(nextHead, { url: src });
		const blob = await readEvidenceBlob(nextWs, nextHead, "utf8.txt");
		expect(blob).toMatchObject({
			state: "ok",
			content: text,
			omitted: null,
		});
	});

	it("the oid of an ok blob equals git rev-parse in the source repo for text and binary", async () => {
		const textBlob = await readEvidenceBlob(ws, head, "src/db/pool.ts");
		const logoBlob = await readEvidenceBlob(ws, head, "logo.png");
		expect(textBlob.state).toBe("ok");
		expect(logoBlob.state).toBe("ok");
		if (textBlob.state === "ok" && logoBlob.state === "ok") {
			expect(textBlob.oid).toBe(git(["rev-parse", `${head}:src/db/pool.ts`], src));
			expect(logoBlob.oid).toBe(git(["rev-parse", `${head}:logo.png`], src));
		}
	});

	it("a file larger than EVIDENCE_BLOB_MAX_BYTES reads omitted too-large, content null, and carries oid", async () => {
		const largeBuffer = Buffer.alloc(EVIDENCE_BLOB_MAX_BYTES + 1, 0x61);
		writeFileSync(join(src, "large.txt"), largeBuffer);
		const nextHead = commitAll(src, "add large");
		const nextWs = workspace(nextHead, { url: src });
		const blob = await readEvidenceBlob(nextWs, nextHead, "large.txt");
		expect(blob).toMatchObject({
			state: "ok",
			content: null,
			omitted: "too-large",
			oid: git(["rev-parse", `${nextHead}:large.txt`], src),
		});
	});

	it("a folder that is gone, or no longer a repository, reads as source removed", async () => {
		rmSync(join(src, ".git"), { recursive: true, force: true });
		expect(await readEvidenceBlob(ws, head, "src/db/pool.ts")).toMatchObject({
			state: "unavailable",
			reason: "source-removed",
		});
		rmSync(src, { recursive: true, force: true });
		expect(await readEvidenceBlob(ws, head, "src/db/pool.ts")).toMatchObject({
			state: "unavailable",
			reason: "source-removed",
		});
	});

	it("a commit the repository no longer has reads as commit gone", async () => {
		const lost = "0123456789abcdef0123456789abcdef01234567";
		const blob = await readEvidenceBlob(workspace(lost, { url: src }), lost, "src/db/pool.ts");
		expect(blob).toMatchObject({ state: "unavailable", reason: "commit-gone" });
	});
});

describe("readEvidenceBlob: symlinks are text, never followed", () => {
	it("a symlink's content is its target, even one pointing out of the repo", async () => {
		const blob = await readEvidenceBlob(ws, head, "escape");
		expect(blob).toMatchObject({
			state: "ok",
			kind: "symlink",
			content: "../../../../etc/passwd",
		});
	});

	it("a path through a symlinked directory does not resolve", async () => {
		const blob = await readEvidenceBlob(ws, head, "dirlink/db/pool.ts");
		expect(blob).toMatchObject({ state: "unavailable", reason: "not-retained" });
	});
});

describe("readEvidenceBlob: refused before git runs", () => {
	it("path traversal, absolute and backslash paths are refused", async () => {
		for (const path of ["../src-repo/src/db/pool.ts", "src/../../x", "/etc/passwd", "C:/Windows/win.ini", "src\\db\\pool.ts", ""])
			await expect(readEvidenceBlob(ws, head, path), path).rejects.toBeInstanceOf(
				EvidenceRequestRefused,
			);
	});

	it("a sha that is an option, a ref, an expression or an abbreviation is refused", async () => {
		for (const sha of ["--output=/tmp/x", "HEAD", "main", `${head}^{tree}`, head.slice(0, 7), `${head} --all`, head.toUpperCase()])
			await expect(readEvidenceBlob(ws, sha, "src/db/pool.ts"), sha).rejects.toBeInstanceOf(
				EvidenceRequestRefused,
			);
	});

	it("a real commit this run did not record is refused, so no other history is readable", async () => {
		writeFileSync(join(src, "secret.txt"), "later");
		const other = commitAll(src, "after the run");
		await expect(readEvidenceBlob(ws, other, "secret.txt")).rejects.toBeInstanceOf(
			EvidenceRequestRefused,
		);
	});

	it("a run that recorded no workspace serves nothing", async () => {
		await expect(readEvidenceBlob(null, head, "src/db/pool.ts")).rejects.toBeInstanceOf(
			EvidenceRequestRefused,
		);
	});
});

describe("readEvidenceBlob: a URL source reads its bare mirror", () => {
	const url = "https://git.example.test/acme/checkout.git";

	it("reads from the mirror the run cloned from", async () => {
		const mirrors = join(root, "repos");
		const mirror = mirrorPathFor(url, mirrors);
		mkdirSync(join(mirror, ".."), { recursive: true });
		git(["clone", "-q", "--mirror", "--", src, mirror], root);
		const blob = await readEvidenceBlob(
			workspace(head, { sourceKind: "url", url }),
			head,
			"src/db/pool.ts",
			{ mirrorRoot: mirrors },
		);
		expect(blob).toMatchObject({ state: "ok", content: "const max = 10;\n" });
	});

	it("a pruned mirror reads as source removed", async () => {
		const blob = await readEvidenceBlob(
			workspace(head, { sourceKind: "url", url }),
			head,
			"src/db/pool.ts",
			{ mirrorRoot: join(root, "no-mirrors") },
		);
		expect(blob).toMatchObject({ state: "unavailable", reason: "source-removed" });
	});
});
