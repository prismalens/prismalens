// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app adds a project: at once when it is allowed all projects, and never otherwise. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../test/scenarios/support/scenario-app.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHost } from "../../../test/scenarios/support/git-host.js";
import { prisma } from "./__fixtures__/outside-apps.js";
import { api, bootOwnerApp, clean, closeOwnerApp, pl } from "./__fixtures__/owner.js";
import { type App, call, linesOf, linkedIn, newApp, newId } from "./__fixtures__/thread-calls.js";
import type { ToolClientLimits } from "./tool-clients.service.js";

vi.setConfig({ testTimeout: 60_000 });

const NEXT_ON_FAULT =
	"Check the folder path or git address and call again. For a private repository, the user signs in to the git host or adds its token in PrismaLens's Settings first.";

let host: ReturnType<typeof fakeGitHost>;
let inside: string;

/** Dispatch is paused for the whole file: an admitted turn stays queued and no agent runs. */
beforeAll(async () => {
	await bootOwnerApp();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
	inside = (await pl.projectWithRepo("inside")).id;
	host = fakeGitHost(pl.workspace);
}, 90_000);
afterAll(async () => {
	host?.restore();
	await closeOwnerApp();
});
beforeEach(async () => {
	await clean();
	await prisma.job.deleteMany({});
	await prisma.investigation.deleteMany({});
});

const add = (app: App, source: string, requestId = newId()) => call(app, "pl_project_add", { source, requestId });
const projects = async () =>
	(await prisma.repository.findMany({ orderBy: { id: "asc" } })).map((r) => ({ id: r.id, name: r.fullName }));
/** The projects made since `before`. */
const madeSince = async (before: { id: string }[]) => {
	const known = new Set(before.map((p) => p.id));
	return (await projects()).filter((p) => !known.has(p.id));
};
const addedAnswer = (name: string, id: string | undefined) => `Added the project "${name}" (id ${id}).`;

describe("an app allowed all projects", () => {
	it.each([
		{ what: "a folder", name: "repo-app-folder", source: () => pl.localRepo("app-folder") },
		{
			what: "a git address",
			name: "acme/app-url",
			source: () => {
				host.serve("app-url", pl.localRepo("app-url"));
				return host.url("app-url");
			},
		},
	])("adds $what at once, is told its name and id, finds it in the catalog and starts a thread in it", async ({ name, source }) => {
		const app = await newApp();
		const before = await projects();
		const told = await add(app, source());
		const made = await madeSince(before);
		expect(made.map((p) => p.name)).toEqual([name]);
		const id = made[0]?.id as string;
		expect(told.isError).toBe(false);
		expect(told.text).toContain(addedAnswer(name, id));
		expect((await call(app, "pl_catalog")).text).toContain(`- ${name}: id ${id}\n`);
		const started = await call(app, "pl_thread_start", { requestId: newId(), title: "Look", text: "Look around", project: id });
		const [threadId = ""] = linkedIn(started.text);
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id: threadId } })).repositoryId).toBe(id);
	});

	it("gets the same answer for a repeated request, which adds nothing, and request_id_conflict for another source with its id", async () => {
		const app = await newApp();
		const source = pl.localRepo("app-twice");
		const requestId = newId();
		const before = await projects();
		const first = await add(app, source, requestId);
		const [made] = await madeSince(before);
		expect(first.text).toContain(addedAnswer("repo-app-twice", made?.id));
		const after = await projects();
		expect(await add(app, source, requestId)).toEqual(first);
		const other = await add(app, pl.localRepo("app-other"), requestId);
		expect([other.isError, other.error]).toEqual([true, "request_id_conflict"]);
		expect(await projects()).toEqual(after);
	});

	it("is refused a folder that is a project, with its name and id", async () => {
		const app = await newApp();
		const source = pl.localRepo("app-known");
		const { id } = await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source } });
		const before = await projects();
		const told = await add(app, source);
		expect(told.isError).toBe(true);
		expect(JSON.parse(told.text)).toEqual({
			error: "refused",
			message: `That is already the project "repo-app-known" (id ${id}).`,
			next: "Nothing to add: use that project.",
		});
		expect(await projects()).toEqual(before);
	});

	it("is told not_found for a missing folder, and the same request adds it once the folder is there", async () => {
		const app = await newApp();
		const source = join(pl.workspace, "app-late");
		const requestId = newId();
		const before = await projects();
		const told = await add(app, source, requestId);
		expect(told.isError).toBe(true);
		expect(JSON.parse(told.text)).toEqual({
			error: "not_found",
			message: `There is no folder at ${source} on this computer.`,
			next: "Check the path, or ask the user for it, then call again with the full path of a folder that exists.",
		});
		expect(await projects()).toEqual(before);

		mkdirSync(source);
		const again = await add(app, source, requestId);
		const made = await madeSince(before);
		expect(made.map((p) => p.name)).toEqual(["app-late"]);
		expect(again.isError).toBe(false);
		expect(again.text).toContain(addedAnswer("app-late", made[0]?.id));
	});

	it("is refused an unreachable git address with git's error, and the same request adds it once it answers", async () => {
		const app = await newApp();
		const source = host.url("app-gone");
		const requestId = newId();
		const before = await projects();
		const told = await add(app, source, requestId);
		expect(told.isError).toBe(true);
		expect(JSON.parse(told.text)).toEqual({ error: "refused", message: "Could not reach 127.0.0.1:1.", next: NEXT_ON_FAULT });
		expect(await projects()).toEqual(before);

		host.serve("app-gone", pl.localRepo("app-gone"));
		const again = await add(app, source, requestId);
		const made = await madeSince(before);
		expect(made.map((p) => p.name)).toEqual(["acme/app-gone"]);
		expect(again.isError).toBe(false);
		expect(again.text).toContain(addedAnswer("acme/app-gone", made[0]?.id));
	});

	it("is told invalid_input for a network share, and nothing is added", async () => {
		const app = await newApp();
		const before = await projects();
		const told = await add(app, "\\\\host\\share\\repo");
		expect([told.isError, told.error]).toEqual([true, "invalid_input"]);
		expect(await projects()).toEqual(before);
	});

	it("brings back a project the person removed, under its own id", async () => {
		const app = await newApp();
		const source = pl.localRepo("app-back");
		const { id } = await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source } });
		expect((await api("DELETE", `/repositories/${id}`)).status).toBe(200);
		expect((await projects()).map((p) => p.id)).not.toContain(id);
		const told = await add(app, source);
		expect(told.isError).toBe(false);
		expect(told.text).toContain(addedAnswer("repo-app-back", id));
		expect(await projects()).toContainEqual({ id, name: "repo-app-back" });
	});
});

describe("an app that may not add a project", () => {
	it.each([
		{ what: "limited to one project", folder: "app-one", limits: () => ({ projects: [inside] }), code: "some_projects" },
		{ what: "limited to no project", folder: "app-none", limits: () => ({ projects: [] }), code: "some_projects" },
		{ what: "that may only look", folder: "app-view", limits: () => ({ scope: "view" }), code: "view_only" },
	] satisfies { what: string; folder: string; limits: () => Partial<ToolClientLimits>; code: string }[])(
		"$what is told $code, with one denied line saying so, and nothing is added",
		async ({ folder, limits, code }) => {
			const app = await newApp(limits());
			const before = await projects();
			const told = await add(app, pl.localRepo(folder));
			expect([told.isError, told.error]).toEqual([true, code]);
			expect(await projects()).toEqual(before);
			expect(await linesOf(app)).toEqual([{ what: "denied", threadId: null, reason: code, count: 1 }]);
		},
	);
});
