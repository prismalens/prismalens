// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Which repositories a thread opens, and what its job keeps of that choice. */
import {
	InvestigationJobDataSchema,
	RunWorkspaceOverrideSchema,
} from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { toPolicy, settingsFor } from "../../core/harness/run-worktree.js";
import { jobRepos, lastRootsOf, pickRoots, rootSettings, RootChoiceError, type RootsProject } from "./thread-roots.js";

const member = (n: number, over: Record<string, unknown> = {}) => ({
	id: `m${n}`,
	path: `/code/plat/r${n}`,
	gitDir: `/code/plat/r${n}/.git`,
	destination: `r${n}`,
	position: n,
	ignored: false,
	missingAt: null,
	overrides: null,
	...over,
});
const project = (count: number, over: Record<number, Record<string, unknown>> = {}, lastRoots: string[] | null = null) =>
	({
		id: "p1",
		sourceKind: "folder",
		url: "/code/plat",
		subPath: null,
		plain: true,
		overrides: null,
		lastRoots: lastRoots ? JSON.stringify(lastRoots) : null,
		members: Array.from({ length: count }, (_, i) => member(i + 1, over[i + 1])),
	}) as unknown as RootsProject;

const thrown = (run: () => unknown) => {
	try {
		run();
	} catch (e) {
		return e;
	}
	throw new Error("nothing was thrown");
};
const names = (n: number) => Array.from({ length: n }, (_, i) => `r${i + 1}`);

describe("pickRoots", () => {
	it("more than 8 repositories with no earlier selection throws RootChoiceError listing all of them", () => {
		expect(pickRoots(project(8)).map((r) => r.name)).toEqual(names(8));
		const error = thrown(() => pickRoots(project(9))) as RootChoiceError;
		expect(error).toBeInstanceOf(RootChoiceError);
		expect(error.message).toBe("This project has 9 repositories. Open all of them, or ignore some in the project.");
		expect(error.choose).toEqual(names(9).map((name, i) => ({ memberId: `m${i + 1}`, name })));
	});

	it("an earlier selection never grows by itself, and keeps its order", () => {
		expect(pickRoots(project(3, {}, ["m2", "m1"])).map((r) => r.memberId)).toEqual(["m2", "m1"]);
		expect(pickRoots(project(12, {}, ["m2"])).map((r) => r.memberId)).toEqual(["m2"]);
	});

	it("an earlier selection none of which is left asks again, naming only what is there now", () => {
		const gone = project(3, { 1: { ignored: true } }, ["m1"]);
		const error = thrown(() => pickRoots(gone)) as RootChoiceError;
		expect(error).toBeInstanceOf(RootChoiceError);
		expect(error.message).toBe(
			"None of the repositories you opened last is in this project now. Open the 2 it has, or change the project.",
		);
		expect(error.choose).toEqual([
			{ memberId: "m2", name: "r2" },
			{ memberId: "m3", name: "r3" },
		]);
		const one = thrown(() => pickRoots(project(2, { 1: { ignored: true } }, ["m1"]))) as RootChoiceError;
		expect(one.message).toBe(
			"None of the repositories you opened last is in this project now. Open r2, or change the project.",
		);
	});

	it("after every repository was opened, a new thread opens the ones added since", () => {
		const all = lastRootsOf(project(9), names(9).map((_, i) => ({ memberId: `m${i + 1}` })));
		expect(pickRoots({ ...project(10), lastRoots: all }).map((r) => r.name)).toEqual(names(10));
	});

	it("a repository missing at the time does not turn all of them into a selection", () => {
		const all = lastRootsOf(project(3, { 2: { missingAt: new Date(0) } }), [{ memberId: "m1" }, { memberId: "m3" }]);
		expect(pickRoots({ ...project(3), lastRoots: all }).map((r) => r.memberId)).toEqual(["m1", "m2", "m3"]);
	});

	it("a part of the repositories is remembered as that selection", () => {
		expect(lastRootsOf(project(3), [{ memberId: "m3" }, { memberId: "m1" }])).toBe('["m3","m1"]');
	});

	it("a missing repository is skipped with a reason, not dropped", () => {
		const picked = pickRoots(project(3, { 2: { missingAt: new Date(0) } }));
		expect(picked.map((r) => [r.name, r.skipped])).toEqual([
			["r1", null],
			["r2", { repo: "r2", reason: "/code/plat/r2 is gone" }],
			["r3", null],
		]);
	});

	it("past 32 repositories the rest are skipped by name", () => {
		const asked = names(34).map((_, i) => ({ memberId: `m${i + 1}` }));
		const picked = pickRoots(project(34), asked);
		expect(picked.filter((r) => !r.skipped)).toHaveLength(32);
		const reason = "a thread opens at most 32 repositories";
		expect(picked.filter((r) => r.skipped).map((r) => r.skipped)).toEqual([
			{ repo: "r33", reason },
			{ repo: "r34", reason },
		]);
	});
});

describe("a job's repository selection", () => {
	it("a round trip through InvestigationJobDataSchema keeps order, memberId, destination, at, checkout and skipped", () => {
		const p = project(3, { 2: { missingAt: new Date(0) }, 3: { destination: "b/r3" } });
		const picked = pickRoots(p, [{ memberId: "m3", baseRef: "release" }, { memberId: "m2" }, { memberId: "m1" }], {
			keepMissing: true,
		});
		const set = jobRepos(picked, p, { checkouts: new Map([["m1", "/code/plat/r1"]]) });
		const job = {
			incidentId: null,
			threadId: "11111111-1111-4111-8111-111111111111",
			thread: { subject: "project", repositoryId: "p1", serviceId: null, name: "plat", ...set },
		};
		const parsed = InvestigationJobDataSchema.parse(JSON.parse(JSON.stringify(job)));
		expect(parsed.thread?.repos.map((r) => ({ url: r.url, at: r.at, root: r.root }))).toEqual([
			{ url: "/code/plat/r3", at: "release", root: { memberId: "m3", name: "r3", destination: "b/r3" } },
			{
				url: "/code/plat/r1",
				at: undefined,
				root: { memberId: "m1", name: "r1", destination: "r1", checkout: "/code/plat/r1" },
			},
		]);
		expect(parsed.thread?.skipped).toEqual([{ repo: "r2", reason: "/code/plat/r2 is gone" }]);
	});
});

describe("the scripts a thread keeps for a repository", () => {
	it("are saved with its settings, and reach the worktree's policy from what was saved", () => {
		const metadata = JSON.stringify({
			scripts: [
				{ id: "a", name: "install", command: "i", moments: ["worktree-made"] },
				{ id: "b", name: "down", command: "d", moments: ["worktree-removed"] },
			],
		});
		const made = [{ name: "install", posix: "i", windows: "i" }];
		const removed = [{ name: "down", posix: "d", windows: "d" }];

		const saved = JSON.parse(
			JSON.stringify(
				rootSettings({ metadata, overrides: null }, { id: "m1", overrides: null }),
			),
		);

		expect(saved.scripts).toEqual({
			"worktree-made": made,
			"worktree-removed": removed,
		});
		expect(
			toPolicy({ ...settingsFor(null), ...RunWorkspaceOverrideSchema.parse(saved) })
				.scripts,
		).toEqual({ made, removed });
	});
});
