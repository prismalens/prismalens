// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * PRVIEW 1 (X9): each adapter's read of 40 checks keeps every one, tells a skipped check
 * from a passing and from a neutral one with `skipped: true`, and keeps the summary counts.
 * Seam: CodeHostAdapter.read() against recorded-shape host answers.
 */
import { describe, expect, it } from "vitest";
import { sourceRequestFn } from "../../integrations/source-request.js";
import { type FakeRoute, fakeHost } from "../__fixtures__/fake-host.js";
import { bitbucket } from "./bitbucket.js";
import { CONTRACT_FIXTURES } from "./__fixtures__/contract.js";
import { github } from "./github.js";
import { gitlab } from "./gitlab.js";

const req = (impl: typeof fetch, base: string) =>
	sourceRequestFn(base, { ok: true, credential: { kind: "none" } }, {
		fetchImpl: impl,
		maxRedirects: 0,
		maxBytes: 1024 * 1024,
	});

const GH_SHA = "d43c4e3ad3c34332c803a568f85f116e3ee58f19";
const names = (n: number, prefix: string) =>
	Array.from({ length: n }, (_, i) => `${prefix}-${String(i + 1).padStart(2, "0")}`);

/** 40 runs: 30 passing, 3 failing, 2 skipped, 2 neutral, 2 cancelled, 1 running. */
function githubRuns() {
	const run = (name: string, status: string, conclusion: string | null, id: number) => ({
		id,
		name,
		status,
		conclusion,
		head_sha: GH_SHA,
		html_url: `https://github.com/cli/cli/actions/runs/${id}/job/${id}`,
		app: { id: 15368, slug: "github-actions", name: "GitHub Actions" },
	});
	return [
		...names(30, "pass").map((n, i) => run(n, "completed", "success", 1000 + i)),
		...names(3, "fail").map((n, i) => run(n, "completed", "failure", 2000 + i)),
		...names(2, "skip").map((n, i) => run(n, "completed", "skipped", 3000 + i)),
		...names(2, "neutral").map((n, i) => run(n, "completed", "neutral", 4000 + i)),
		...names(2, "cancel").map((n, i) => run(n, "completed", "cancelled", 5000 + i)),
		run("running-01", "in_progress", null, 6000),
	];
}

const githubRoutes = (): Record<string, FakeRoute> => ({
	...CONTRACT_FIXTURES.github.routes(),
	[`/repos/cli/cli/commits/${GH_SHA}/check-runs?per_page=100`]: {
		body: { total_count: 40, check_runs: githubRuns() },
	},
	[`/repos/cli/cli/commits/${GH_SHA}/status`]: {
		body: { state: "success", statuses: [] },
	},
});

const GL = "/api/v4/projects/gitlab-org%2Fcli";
const glJob = (name: string, status: string, id: number, allowFailure = false) => ({
	id,
	name,
	status,
	allow_failure: allowFailure,
	web_url: `https://gitlab.com/gitlab-org/cli/-/jobs/${id}`,
	commit: { id: "abc" },
});
function gitlabJobs() {
	return [
		...names(30, "pass").map((n, i) => glJob(n, "success", 1000 + i)),
		...names(3, "fail").map((n, i) => glJob(n, "failed", 2000 + i)),
		...names(2, "skip").map((n, i) => glJob(n, "skipped", 3000 + i)),
		...names(2, "optional").map((n, i) => glJob(n, "failed", 4000 + i, true)),
		...names(2, "cancel").map((n, i) => glJob(n, "canceled", 5000 + i)),
		glJob("running-01", "running", 6000),
	];
}
const gitlabRoutes = (): Record<string, FakeRoute> => ({
	...CONTRACT_FIXTURES.gitlab.routes(),
	[`${GL}/pipelines/1304361054/jobs?per_page=100`]: { body: gitlabJobs() },
});

const stateCount = (runs: { state: string }[], state: string) =>
	runs.filter((r) => r.state === state).length;

describe("github adapter: 40 checks (PRVIEW 1)", () => {
	const read = async () => {
		const f = CONTRACT_FIXTURES.github;
		const host = fakeHost(githubRoutes());
		return github.read(req(host.impl, f.apiBase), f.repo, f.number, {});
	};

	it("keeps all 40 runs, in host order, and counts them", async () => {
		const got = await read();
		expect(got.detail.checkRuns?.map((r) => r.name)).toEqual(githubRuns().map((r) => r.name));
		expect(got.checks).toEqual({ state: "failing", total: 40, failed: 5, pending: 1, skipped: 2 });
	});

	it("marks exactly the two skipped runs `skipped: true`, with state neutral", async () => {
		const runs = (await read()).detail.checkRuns ?? [];
		const skipped = runs.filter((r) => r.skipped === true);
		expect(skipped.map((r) => [r.name, r.state])).toEqual([
			["skip-01", "neutral"],
			["skip-02", "neutral"],
		]);
	});

	it("leaves `skipped` unset on a neutral, a passing, a failing, a cancelled and a running run", async () => {
		const runs = (await read()).detail.checkRuns ?? [];
		const other = runs.filter((r) => !r.name.startsWith("skip-"));
		expect(other).toHaveLength(38);
		expect(other.map((r) => r.skipped)).toEqual(other.map(() => undefined));
		expect(stateCount(other, "neutral")).toBe(2);
		expect(runs.find((r) => r.name === "cancel-01")).toMatchObject({
			state: "failing",
			cancelled: true,
		});
	});
});

describe("gitlab adapter: 40 jobs (PRVIEW 1)", () => {
	const read = async () => {
		const f = CONTRACT_FIXTURES.gitlab;
		const host = fakeHost(gitlabRoutes());
		return gitlab.read(req(host.impl, f.apiBase), f.repo, f.number, {});
	};

	it("keeps all 40 jobs and counts them; an allowed failure is not a failed check", async () => {
		const got = await read();
		expect(got.detail.checkRuns).toHaveLength(40);
		expect(got.checks).toEqual({ state: "failing", total: 40, failed: 5, pending: 1, skipped: 2 });
	});

	it("marks exactly the two skipped jobs `skipped: true`, with state neutral", async () => {
		const runs = (await read()).detail.checkRuns ?? [];
		expect(runs.filter((r) => r.skipped === true).map((r) => [r.name, r.state])).toEqual([
			["skip-01", "neutral"],
			["skip-02", "neutral"],
		]);
	});

	it("an allowed-to-fail job stays neutral and is not marked skipped", async () => {
		const runs = (await read()).detail.checkRuns ?? [];
		const optional = runs.filter((r) => r.name.startsWith("optional-"));
		expect(optional.map((r) => [r.state, r.skipped])).toEqual([
			["neutral", undefined],
			["neutral", undefined],
		]);
	});
});

describe("bitbucket adapter: no pipeline read (PRVIEW 1)", () => {
	it("reports no checks and no check runs rather than an empty pass", async () => {
		const f = CONTRACT_FIXTURES.bitbucket;
		const host = fakeHost(f.routes());
		const got = await bitbucket.read(req(host.impl, f.apiBase), f.repo, f.number, {});
		expect(got.checks).toEqual({ state: "none", total: 0, failed: 0, pending: 0 });
		expect(got.detail.checkRuns ?? []).toEqual([]);
	});
});

describe("gitlab adapter: manual and optional-cancelled summary counts", () => {
	it("counts a blocking manual job as waiting:1 and an optional cancelled job as cancelled:1; zero fields are omitted", async () => {
		const f = CONTRACT_FIXTURES.gitlab;
		const host = fakeHost({
			...f.routes(),
			[`${GL}/pipelines/1304361054/jobs?per_page=100`]: {
				body: [
					glJob("pass-01", "success", 1),
					glJob("manual-01", "manual", 2),
					glJob("optional-cancel-01", "canceled", 3, true),
				],
			},
		});
		const got = await gitlab.read(req(host.impl, f.apiBase), f.repo, f.number, {});
		expect(got.checks).toMatchObject({ waiting: 1, cancelled: 1 });
		expect(got.checks).not.toHaveProperty("skipped");
	});
});
