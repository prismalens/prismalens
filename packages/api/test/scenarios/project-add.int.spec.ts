// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How a thread's agent adds a project: it files a card, and only the user's Apply adds it. */
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mirrorPathFor } from "../../src/core/harness/repo-source.service.js";
import { fakeGitHost } from "./support/git-host.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 30_000 }); // a booted app with real SQLite and git, on a loaded machine (#1154)

const pl = new ScenarioApp();
const { thread, call } = threadKit(pl);
const WHY = "The user wants it here.";

let host: ReturnType<typeof fakeGitHost>;
let caller: string;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	host = fakeGitHost(pl.workspace);
}, 120_000);
afterAll(async () => {
	host?.restore();
	await pl.dispose();
}, 120_000);
beforeEach(async () => {
	caller = await thread("Caller", { status: "running" });
});

const add = (source: string, why = WHY) => call(caller, "pl_project_add", { source, why });
const cards = async () =>
	(await (await pl.prisma()).proposal.findMany({ where: { threadId: caller }, orderBy: { createdAt: "asc" } })).map((c) => ({
		id: c.id,
		kind: c.kind,
		change: JSON.parse(c.change) as unknown,
		why: c.why,
		state: c.state,
	}));
const decide = (id: string | undefined, how: "apply" | "dismiss") =>
	pl.api<{ state: string }>(`${threadPath(caller)}/proposals/${id}/${how}`, { method: "POST", body: {} });
const projects = async () =>
	(await (await pl.prisma()).repository.findMany({ orderBy: { id: "asc" } })).map((r) => ({ id: r.id, name: r.fullName }));

describe("pl_project_add in a thread", () => {
	it.each([
		{ what: "a folder", name: "repo-card-folder", source: () => pl.localRepo("card-folder") },
		{
			what: "a git address",
			name: "acme/card-url",
			source: () => {
				host.serve("card-url", pl.localRepo("card-url"));
				return host.url("card-url");
			},
		},
	])("Given $what, Then it files one card and adds nothing, and Apply adds the project, where a thread starts", async ({ name, source: make }) => {
		const source = make();
		const before = await projects();
		const out = await add(source);
		expect(out.isError).toBe(false);
		const filed = await cards();
		expect(filed).toEqual([
			{ id: expect.any(String), kind: "project_add", change: { kind: "project_add", source }, why: WHY, state: "open" },
		]);
		expect(out.value).toMatchObject({ proposalId: filed[0]?.id, state: "open" });
		expect(await projects()).toEqual(before);

		expect((await decide(filed[0]?.id, "apply")).state).toBe("applied");
		const known = new Set(before.map((p) => p.id));
		const made = (await projects()).filter((p) => !known.has(p.id));
		expect(made.map((p) => p.name)).toEqual([name]);
		const repositoryId = made[0]?.id as string;
		const started = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "project", repositoryId }, text: "Look around", accessLevel: "supervised" },
		});
		const row = await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id: started.threadId } });
		expect(row.repositoryId).toBe(repositoryId);
	});

	it("Given the same source again, Then an open card is answered as it is, and a dismissed one is followed by a new card", async () => {
		const source = pl.localRepo("twice");
		const first = await add(source);
		const filed = await cards();
		expect(filed.map((c) => c.state)).toEqual(["open"]);
		expect(await add(source, "Asked in other words.")).toEqual(first);
		expect(await cards()).toEqual(filed);

		await decide(filed[0]?.id, "dismiss");
		const again = await add(source);
		const after = await cards();
		expect(after.map((c) => c.state)).toEqual(["dismissed", "open"]);
		expect(again.value.proposalId).toBe(after[1]?.id);
	});

	it("Given a folder that is a project, Then it is invalid_input with that project's name and id, and no card", async () => {
		const source = pl.localRepo("known");
		const { id } = await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source } });
		const out = await add(source);
		expect([out.isError, out.value.error, out.value.message]).toEqual([
			true,
			"invalid_input",
			`That is already the project "repo-known" (id ${id}).`,
		]);
		expect(await cards()).toEqual([]);
	});

	it("Given a folder that isn't there, Then it is not_found with its path, and no card", async () => {
		const source = join(pl.workspace, "nowhere");
		const out = await add(source);
		expect([out.isError, out.value.error, out.value.message]).toEqual([
			true,
			"not_found",
			`There is no folder at ${source} on this computer.`,
		]);
		expect(await cards()).toEqual([]);
	});

	it("Given a git address that can't be reached, Then it is invalid_input with git's error and what to do next, and no card", async () => {
		const out = await add(host.url("card-gone"));
		expect([out.isError, out.value.error, out.value.message]).toEqual([true, "invalid_input", "Could not reach 127.0.0.1:1."]);
		expect(out.value.next).toMatch(/^Check the .*git address and call again\..*private repository.*signs in/);
		expect(await cards()).toEqual([]);
	});

	it("Given an unreachable address on a host PrismaLens has no sign-in for, Then it is invalid_input with git's error, and no card", async () => {
		const out = await add("http://127.0.0.1:1/acme/own-host.git");
		expect([out.isError, out.value.error]).toEqual([true, "invalid_input"]);
		expect(out.value.message).toContain("127.0.0.1");
		expect(await cards()).toEqual([]);
	});

	it("Given a git address that is a project at its root and at a folder, and can't be reached now, Then it names the root project", async () => {
		const url = host.url("both");
		const db = await pl.prisma();
		await db.repository.create({ data: { sourceKind: "url", url, subPath: "docs", fullName: "both/docs" } });
		const root = await db.repository.create({ data: { sourceKind: "url", url, fullName: "both" } });
		const out = await add(url);
		expect([out.value.error, out.value.message]).toEqual(["invalid_input", `That is already the project "both" (id ${root.id}).`]);
	});

	it("Given a git address, Then asking copies nothing, and Apply does", async () => {
		host.serve("no-copy", pl.localRepo("no-copy"));
		const url = host.url("no-copy");
		await add(url);
		expect(existsSync(mirrorPathFor(url))).toBe(false);
		await decide((await cards())[0]?.id, "apply");
		expect(existsSync(mirrorPathFor(url))).toBe(true);
	});

	it("Given a folder that can't be read, Then it says so and not that it isn't there, and no card", async () => {
		const [a, b] = [join(pl.workspace, "loop-a"), join(pl.workspace, "loop-b")];
		mkdirSync(b);
		symlinkSync(b, a, "junction");
		rmSync(b, { recursive: true });
		symlinkSync(a, b, "junction");
		const out = await add(a);
		expect([out.isError, out.value.error]).toEqual([true, "invalid_input"]);
		expect(out.value.message).toMatch(/^Couldn't read .*loop-a: /);
		expect(await cards()).toEqual([]);
	});

	it("Given the same source asked twice at once, Then one card is filed", async () => {
		const source = pl.localRepo("at-once");
		await call(caller, "pl_cron_list"); // one tool client for both calls
		const [one, two] = await Promise.all([add(source), add(source)]);
		expect((await cards()).length).toBe(1);
		expect(two.value.proposalId).toBe(one.value.proposalId);
	});

	it("Given a network share, Then it is invalid_input that leaves it to the user, and no card", async () => {
		const out = await add("\\\\host\\share\\repo");
		expect([out.isError, out.value.error, out.value.message]).toEqual([
			true,
			"invalid_input",
			"An agent can't add a network share as a project; add it yourself if you meant it.",
		]);
		expect(await cards()).toEqual([]);
	});
});

it("pl_propose_action takes no project_add change: it is invalid_input, and no card", async () => {
	const source = join(pl.workspace, "proposed");
	mkdirSync(source);
	const out = await call(caller, "pl_propose_action", { change: { kind: "project_add", source }, why: WHY });
	expect([out.isError, out.value.error]).toEqual([true, "invalid_input"]);
	expect(await cards()).toEqual([]);
	const setting = await call(caller, "pl_propose_action", { change: { kind: "setting", key: "children", value: 3 }, why: WHY });
	expect(setting.isError).toBe(false);
	expect(await cards()).toEqual([
		{ id: expect.any(String), kind: "setting", change: { kind: "setting", key: "children", value: 3 }, why: WHY, state: "open" },
	]);
});
