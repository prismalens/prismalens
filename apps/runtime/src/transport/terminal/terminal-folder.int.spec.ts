// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Which folder a terminal opens in, over real folders. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TerminalService } from "./terminal.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 16 ms; 3x, rounded up to the second, at least 5 s (#1154)

const M1 = "00000000-0000-4000-8000-000000000001";
let root = "";
let repo: Record<string, unknown>;
let service: TerminalService;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "pl-term-folder-"));
	for (const dir of ["project/web", "member/svc", "thread/web", "thread-member/svc"])
		mkdirSync(join(root, dir), { recursive: true });
	const at = (id: string, folder?: object) => ({ id, name: id, command: "c", ...(folder ? { folder } : {}) });
	repo = {
		sourceKind: "folder",
		url: join(root, "project"),
		subPath: null,
		overrides: null,
		metadata: JSON.stringify({
			scripts: [
				at("top"),
				at("web", { path: "web" }),
				at("member", { memberId: M1, path: "svc" }),
				at("absent", { path: "nope" }),
				at("unknown-member", { memberId: "00000000-0000-4000-8000-000000000009" }),
			],
		}),
		members: [{ id: M1, path: join(root, "member") }],
	};
	const prisma = {
		repository: { findUnique: async () => repo },
		thread: {
			findUnique: async () => ({
				workspace: JSON.stringify({
					layout: "single",
					cwd: join(root, "thread"),
					repos: [{ name: "svc", dir: join(root, "thread-member"), memberId: M1, sourceKind: "folder", url: join(root, "member"), subPath: null, connectionId: null, head: "abc", branch: "main" }],
				}),
				repository: repo,
			}),
		},
	};
	service = new TerminalService({} as never, prisma as never, {} as never);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const project = (script: string | null) => service.folderOf({ thread: null, project: "p", script });
const thread = (script: string | null) => service.folderOf({ thread: "t", project: null, script });

describe("folderOf with a script", () => {
	it.each([
		["top", "project", "thread"],
		["web", "project/web", "thread/web"],
		["member", "member/svc", "thread-member/svc"],
	])("opens %s in that script's own folder, of the project or of the thread's worktree", async (script, ofProject, ofThread) => {
		expect(await project(script)).toBe(join(root, ofProject));
		expect(await thread(script)).toBe(join(root, ofThread));
	});

	it.each(["absent", "unknown-member"])("says missing for %s, never another folder", async (script) => {
		expect(await project(script)).toBe("missing");
		expect(await thread(script)).toBe("missing");
	});

	it("opens a plain terminal in the project's or the thread's folder", async () => {
		expect(await project(null)).toBe(join(root, "project"));
		expect(await thread(null)).toBe(join(root, "thread"));
	});
});
