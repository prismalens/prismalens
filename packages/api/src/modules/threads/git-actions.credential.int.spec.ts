// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { GitActionsService } from "./git-actions.service.js";
import { PullRequestsService } from "./pull-requests.service.js";

const hoisted = vi.hoisted(() => ({ pushHead: vi.fn() }));
vi.mock("./git-host-write.js", async (orig) => ({
	...(await orig<typeof import("./git-host-write.js")>()),
	pushHead: hoisted.pushHead,
}));

vi.setConfig({ testTimeout: 15_000 });

const GITHUB = "https://github.com/acme/shop.git";
const pl = new ScenarioApp();
let prisma: Awaited<ReturnType<ScenarioApp["prisma"]>>;
let work: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

beforeAll(async () => {
	await pl.boot();
	prisma = await pl.prisma();
	work = mkdtempSync(join(tmpdir(), "pl-git-cred-"));
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});
beforeEach(() => hoisted.pushHead.mockReset().mockResolvedValue(undefined));

let seq = 0;
/** A folder project and a URL project on one remote, folder first; a thread on the URL project. */
async function world(pin: string, url = GITHUB) {
	const n = ++seq;
	const dir = join(work, `checkout-${n}`);
	mkdirSync(dir);
	git(dir, "init", "-b", "feat");
	git(dir, "config", "user.name", "T");
	git(dir, "config", "user.email", "t@example.com");
	writeFileSync(join(dir, "a.txt"), "a");
	git(dir, "add", "a.txt");
	git(dir, "commit", "-m", "init");
	git(dir, "remote", "add", "origin", GITHUB);
	const sha = git(dir, "rev-parse", "HEAD");
	if (url === GITHUB) await prisma.repository.create({
		data: {
			sourceKind: "folder",
			fullName: `local/folder-${n}`,
			url: dir,
			createdAt: new Date(Date.now() - 60_000),
		},
	});
	const project = await prisma.repository.create({
		data: {
			sourceKind: "url",
			fullName: `acme/shop-${n}`,
			url,
			metadata: JSON.stringify({ credentialConnectionId: pin }),
		},
	});
	const thread = await prisma.investigation.create({
		data: {
			kind: "chat",
			status: "completed",
			repositoryId: project.id,
			workspace: JSON.stringify({
				layout: "single",
				cwd: dir,
				repos: [
					{
						name: "shop",
						dir,
						sourceKind: "url",
						url,
						subPath: null,
						connectionId: null,
						head: sha,
						branch: "feat",
						services: [],
					},
				],
			}),
		},
	});
	const prs = new PullRequestsService(prisma, {} as never, {
		onEventsAppended: vi.fn(),
	} as never);
	const checkAccess = vi.fn(async (ref: { pick: string | null }) => ({
		credential: { key: `cred:${ref.pick}` },
		access: { state: "ready", canPush: true, canOpenPr: true, account: "alice" },
	}));
	const service = new GitActionsService(
		prisma,
		{ checkAccess } as never,
		prs,
		{ withAdmission: (_id: string, fn: () => Promise<unknown>) => fn() } as never,
	);
	const setPin = (value: string) =>
		prisma.repository.update({
			where: { id: project.id },
			data: { metadata: JSON.stringify({ credentialConnectionId: value }) },
		});
	return { service, prs, checkAccess, thread, project, dir, sha, setPin };
}

const PUSH = { action: "push", head: "feat" } as const;

describe("Git Push credential selection against real remotes and SQLite", () => {
	it("Given a folder project first and a URL project on the same remote, When Push runs, Then it uses the URL project's pinned credential", async () => {
		const w = await world("conn-url-pin");
		expect((await w.prs.remotes()).filter(r => r.ref.url === GITHUB).map(r => r.ref.pick)).toEqual([null, "conn-url-pin"]);
		expect(await w.service.execute(w.thread.id, PUSH)).toEqual({
			message: "Pushed feat. ",
		});
		expect(w.checkAccess).toHaveBeenCalledTimes(1);
		expect(w.checkAccess.mock.calls[0]?.[0]).toEqual({
			sourceKind: "url",
			url: GITHUB,
			connectionId: null,
			pick: "conn-url-pin",
		});
		expect(hoisted.pushHead).toHaveBeenCalledTimes(1);
		expect(hoisted.pushHead.mock.calls[0]?.slice(0, 5)).toEqual([
			w.dir,
			GITHUB,
			"feat",
			w.sha,
			{ key: "cred:conn-url-pin" },
		]);
	});

	it("Given the remotes read cache primed with pin A, When the pin changes to B, Then the very first Push uses B", async () => {
		const w = await world("conn-A", "https://github.com/acme/cache.git");
		const primed = await w.prs.remotes();
		expect(
			primed.filter((r) => r.repositoryId === w.project.id).map((r) => r.ref.pick),
		).toEqual(["conn-A"]);
		await w.setPin("conn-B");
		expect(await w.service.execute(w.thread.id, PUSH)).toEqual({
			message: "Pushed feat. ",
		});
		expect(w.checkAccess.mock.calls.map((c) => c[0].pick)).toEqual(["conn-B"]);
		expect(hoisted.pushHead.mock.calls[0]?.[4]).toEqual({ key: "cred:conn-B" });
	});
});
