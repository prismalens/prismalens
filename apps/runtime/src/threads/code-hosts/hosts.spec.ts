// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import type { AuthenticatedRequestFn } from "../../integrations/index.js";
import { sourceRequestFn } from "../../integrations/api/source-request.js";
import { fakeHost } from "../__fixtures__/fake-host.js";
import { bitbucket } from "./bitbucket.js";
import { HostWriteError } from "./common.js";
import { github } from "./github.js";
import { gitlab } from "./gitlab.js";

const req = (impl: typeof fetch, base: string) =>
	sourceRequestFn(base, { kind: "none" }, {
		fetchImpl: impl,
		maxRedirects: 0,
		maxBytes: 1024 * 1024,
	});

describe("code-hosts github & gitlab", () => {
	describe("github", () => {
		const repo = "cli/cli";
		const sha = "0123456789abcdef0123456789abcdef01234567";

		it("pages check runs across 2 pages and counts 144", async () => {
			const page1Runs = Array.from({ length: 100 }, (_, i) => ({
				id: i + 1,
				name: `check-${i + 1}`,
				status: "completed",
				conclusion: "success",
				app: { id: 15368, slug: "github-actions", name: "GitHub Actions" },
				html_url: `https://github.com/cli/cli/actions/runs/1000/job/${i + 1}`,
			}));

			const page2Runs = Array.from({ length: 44 }, (_, i) => ({
				id: i + 101,
				name: `check-${i + 101}`,
				status: "completed",
				conclusion: i === 0 ? "failure" : "success",
				app: { id: 15368, slug: "github-actions", name: "GitHub Actions" },
				html_url: `https://github.com/cli/cli/actions/runs/1000/job/${i + 101}`,
			}));

			const host = fakeHost({
				[`/repos/${repo}/pulls/10`]: {
					body: {
						title: "Test PR",
						state: "open",
						head: { sha, ref: "feat", repo: { full_name: repo } },
						base: { ref: "main" },
					},
				},
				[`/repos/${repo}/pulls/10/reviews?per_page=100&page=1`]: {
					body: [],
				},
				[`/repos/${repo}/commits/${sha}/check-runs?per_page=100`]: {
					body: { total_count: 144, check_runs: page1Runs },
				},
				[`/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=2`]: {
					body: { total_count: 144, check_runs: page2Runs },
				},
				[`/repos/${repo}/commits/${sha}/status`]: {
					body: { statuses: [] },
				},
			});

			const client = req(host.impl, "https://api.github.com");
			const read = await github.read(client, repo, 10, {});
			expect(read.checks.total).toBe(144);
			expect(read.checks.failed).toBe(1);
			expect(read.checks.state).toBe("failing");
		});

		it("maps group and cancelled properly", async () => {
			const checkRuns = [
				{
					id: 1,
					name: "actions-run",
					status: "completed",
					conclusion: "cancelled",
					app: { id: 15368, slug: "github-actions", name: "GitHub Actions" },
					html_url: "https://github.com/cli/cli/actions/runs/5555/job/1",
				},
				{
					id: 2,
					name: "other-app-run",
					status: "completed",
					conclusion: "failure",
					app: { id: 9999, slug: "sonar", name: "Sonar" },
					check_suite: { id: 7777 },
					html_url: "https://sonar.example.com/check/2",
				},
			];

			const host = fakeHost({
				[`/repos/${repo}/pulls/11`]: {
					body: {
						title: "Test PR",
						state: "open",
						head: { sha, ref: "feat", repo: { full_name: repo } },
						base: { ref: "main" },
					},
				},
				[`/repos/${repo}/pulls/11/reviews?per_page=100&page=1`]: {
					body: [],
				},
				[`/repos/${repo}/commits/${sha}/check-runs?per_page=100`]: {
					body: { total_count: 2, check_runs: checkRuns },
				},
				[`/repos/${repo}/commits/${sha}/status`]: { body: { statuses: [] } },
			});

			const client = req(host.impl, "https://api.github.com");
			const read = await github.read(client, repo, 11, {});
			const runs = read.detail.checkRuns ?? [];

			const run1 = runs.find((r) => r.id === "1");
			expect(run1?.cancelled).toBe(true);
			expect(run1?.state).toBe("failing");
			expect(run1?.group).toBe("5555");

			const run2 = runs.find((r) => r.id === "2");
			expect(run2?.cancelled).toBeUndefined();
			expect(run2?.group).toBe("7777");
		});

		it("sets rerunnable to false while a run in the same group is pending", async () => {
			const checkRuns = [
				{
					id: 1,
					name: "failed-job",
					status: "completed",
					conclusion: "failure",
					app: { id: 15368, slug: "github-actions", name: "GitHub Actions" },
					html_url: "https://github.com/cli/cli/actions/runs/8888/job/1",
				},
				{
					id: 2,
					name: "running-job",
					status: "in_progress",
					conclusion: null,
					app: { id: 15368, slug: "github-actions", name: "GitHub Actions" },
					html_url: "https://github.com/cli/cli/actions/runs/8888/job/2",
				},
			];

			const host = fakeHost({
				[`/repos/${repo}/pulls/12`]: {
					body: {
						title: "Test PR",
						state: "open",
						head: { sha, ref: "feat", repo: { full_name: repo } },
						base: { ref: "main" },
					},
				},
				[`/repos/${repo}/pulls/12/reviews?per_page=100&page=1`]: {
					body: [],
				},
				[`/repos/${repo}/commits/${sha}/check-runs?per_page=100`]: {
					body: { total_count: 2, check_runs: checkRuns },
				},
				[`/repos/${repo}/commits/${sha}/status`]: { body: { statuses: [] } },
			});

			const client = req(host.impl, "https://api.github.com");
			const read = await github.read(client, repo, 12, {});
			const runs = read.detail.checkRuns ?? [];

			const failedJob = runs.find((r) => r.id === "1");
			expect(failedJob?.rerunnable).toBe(false);
		});

		it("rerunCheck handles 201 ok and 403 scope failure", async () => {
			const hostSuccess = fakeHost({
				[`/repos/${repo}/actions/jobs/101/rerun`]: { status: 201, body: {} },
			});
			const clientSuccess = req(hostSuccess.impl, "https://api.github.com");
			await expect(
				github.rerunCheck!(clientSuccess, repo, {
					id: "101",
					name: "test",
					state: "failing",
				}),
			).resolves.toBeUndefined();

			const hostForbidden = fakeHost({
				[`/repos/${repo}/actions/jobs/102/rerun`]: {
					status: 403,
					body: { message: "Must have admin rights to Repository" },
				},
			});
			const clientForbidden = req(hostForbidden.impl, "https://api.github.com");
			try {
				await github.rerunCheck!(clientForbidden, repo, {
					id: "102",
					name: "test",
					state: "failing",
				});
				expect.unreachable("expected rerunCheck to throw on 403");
			} catch (err) {
				expect(err).toBeInstanceOf(HostWriteError);
				expect((err as HostWriteError).failure).toBe("scope");
			}
		});

		const reviewRows = [
			...Array.from({ length: 99 }, (_, i) => ({
				id: i + 1,
				user: { login: "bot" },
				state: "COMMENTED",
			})),
			{ id: 100, user: { login: "alice" }, state: "CHANGES_REQUESTED" },
		];
		const approval = [{ id: 101, user: { login: "alice" }, state: "APPROVED" }];
		const reviewsPath = `/repos/${repo}/pulls/20/reviews?per_page=100`;
		const pullRoutes = {
			[`/repos/${repo}/pulls/20`]: {
				body: {
					title: "Many reviews",
					state: "open",
					head: { sha, ref: "feat", repo: { full_name: repo } },
					base: { ref: "main" },
				},
			},
			[`/repos/${repo}/commits/${sha}/check-runs?per_page=100`]: {
				body: { total_count: 0, check_runs: [] },
			},
			[`/repos/${repo}/commits/${sha}/status`]: { body: { statuses: [] } },
		};
		const reviewRequests = (calls: { url: string }[]) =>
			calls.map((c) => c.url).filter((u) => u.includes("/reviews"));

		it("pages reviews oldest first until a short page, so a later approval wins", async () => {
			const host = fakeHost({
				...pullRoutes,
				[reviewsPath]: { body: reviewRows },
				[`${reviewsPath}&page=1`]: { body: reviewRows },
				[`${reviewsPath}&page=2`]: { body: approval },
			});
			const read = await github.read(req(host.impl, "https://api.github.com"), repo, 20, {});
			expect(read.review).toBe("approved");
			expect(reviewRequests(host.calls)).toEqual([
				`https://api.github.com${reviewsPath}&page=1`,
				`https://api.github.com${reviewsPath}&page=2`,
			]);
		});

		it("reads a newly added second page when the first answers 304", async () => {
			const first = { body: reviewRows, etag: '"r1"' };
			const routes = {
				...pullRoutes,
				[reviewsPath]: first,
				[`${reviewsPath}&page=1`]: first,
				[`${reviewsPath}&page=2`]: { body: [] as unknown[] },
			};
			const host = fakeHost(routes);
			const client = req(host.impl, "https://api.github.com");
			const cache = {};
			expect((await github.read(client, repo, 20, cache)).review).toBe("changes_requested");
			routes[`${reviewsPath}&page=2`] = { body: approval };
			host.calls.length = 0;
			expect((await github.read(client, repo, 20, cache)).review).toBe("approved");
			const page1 = host.calls.find((c) => c.url.endsWith("/reviews?per_page=100&page=1"));
			expect(page1?.headers["if-none-match"]).toBe('"r1"');
		});

		it("reads files with paging across pages", async () => {
			const page1 = Array.from({ length: 100 }, (_, i) => ({
				filename: `file-${i + 1}.ts`,
				status: "modified",
				additions: 1,
				deletions: 1,
				patch: "+a\n-b",
			}));
			const page2 = [
				{
					filename: "file-101.ts",
					status: "added",
					additions: 5,
					deletions: 0,
					patch: "+test",
				},
			];

			const host = fakeHost({
				[`/repos/${repo}/pulls/15/files?per_page=100&page=1`]: { body: page1 },
				[`/repos/${repo}/pulls/15/files?per_page=100&page=2`]: { body: page2 },
			});
			const client = req(host.impl, "https://api.github.com");
			const res = await github.readFiles!(client, repo, 15);
			expect(res.files.length).toBe(101);
			expect(res.truncated).toBe(false);
			expect(res.files[100]?.path).toBe("file-101.ts");
			expect(res.files[100]?.status).toBe("added");
		});

		it.each([
			["one commit on both pages", ["a", "a"], "a".repeat(40)],
			["another commit on the second page", ["a", "b"], null],
			["no commit on the second page", ["a", ""], null],
		])("the files are of the commit their links name: %s", async (_what, [one, two], headSha) => {
			const file = (n: number, sha = "") => ({
				filename: `f${n}.ts`,
				status: "modified",
				...(sha ? { contents_url: `https://api.github.com/repos/${repo}/contents/f${n}.ts?ref=${sha.repeat(40)}` } : {}),
			});
			const host = fakeHost({
				[`/repos/${repo}/pulls/15/files?per_page=100&page=1`]: { body: Array.from({ length: 100 }, (_, i) => file(i, one)) },
				[`/repos/${repo}/pulls/15/files?per_page=100&page=2`]: { body: [file(100, two)] },
			});
			expect((await github.readFiles!(req(host.impl, "https://api.github.com"), repo, 15)).headSha).toBe(headSha);
		});
	});

	describe("gitlab", () => {
		const project = "org/repo";
		const encodedProject = encodeURIComponent(project);
		const sha = "fedcba9876543210fedcba9876543210fedcba98";

		it("returns different headRepo when source_project_id != target_project_id", async () => {
			const host = fakeHost({
				[`/api/v4/projects/${encodedProject}/merge_requests/5`]: {
					body: {
						title: "MR Fork",
						state: "opened",
						sha,
						source_branch: "fork-branch",
						target_branch: "main",
						source_project_id: 1234,
						target_project_id: 5678,
						pipeline: null,
					},
				},
				[`/api/v4/projects/${encodedProject}/merge_requests/5/approvals`]: {
					body: { approved: false, approvals_left: 0, approved_by: [] },
				},
			});
			const client = req(host.impl, "https://gitlab.com/api/v4");
			const read = await gitlab.read(client, project, 5, {});
			expect(read.headRepo).toBe("project-id:1234");

			const hostSame = fakeHost({
				[`/api/v4/projects/${encodedProject}/merge_requests/6`]: {
					body: {
						title: "MR Same",
						state: "opened",
						sha,
						source_branch: "local-branch",
						target_branch: "main",
						source_project_id: 5678,
						target_project_id: 5678,
						pipeline: null,
					},
				},
				[`/api/v4/projects/${encodedProject}/merge_requests/6/approvals`]: {
					body: { approved: false, approvals_left: 0, approved_by: [] },
				},
			});
			const clientSame = req(hostSame.impl, "https://gitlab.com/api/v4");
			const readSame = await gitlab.read(clientSame, project, 6, {});
			expect(readSame.headRepo).toBe(project);
		});

		it("reads an MR that is mid-merge (locked) as open", async () => {
			const host = fakeHost({
				[`/api/v4/projects/${encodedProject}/merge_requests/30`]: {
					body: { title: "Merging", state: "locked", sha, pipeline: null },
				},
				[`/api/v4/projects/${encodedProject}/merge_requests/30/approvals`]: {
					body: { approved: false, approvals_left: 0, approved_by: [] },
				},
			});
			const read = await gitlab.read(req(host.impl, "https://gitlab.com/api/v4"), project, 30, {});
			expect(read.state).toBe("open");
		});

		const discussions = `/api/v4/projects/${encodedProject}/merge_requests/31/discussions`;
		const systemPage = Array.from({ length: 100 }, (_, i) => ({
			id: `sys-${i}`,
			notes: [{ id: i + 1, resolvable: false, body: "changed the description" }],
		}));
		const resolvable = (id: number) => ({
			id: `disc-${id}`,
			notes: [
				{
					id,
					resolvable: true,
					resolved: false,
					body: "Fix this",
					author: { username: "dave" },
					position: { new_path: "src/a.ts", new_line: 1 },
				},
			],
		});
		const threadsOf = (host: ReturnType<typeof fakeHost>) =>
			gitlab.readReviewThreads(req(host.impl, "https://gitlab.com/api/v4"), project, 31);
		const pageUrl = (page: number) =>
			`https://gitlab.com${discussions}?per_page=100${page > 1 ? `&page=${page}` : ""}`;

		it("returns a resolvable discussion from page 2 with truncated false", async () => {
			const host = fakeHost({
				[`${discussions}?per_page=100`]: { body: systemPage },
				[`${discussions}?per_page=100&page=2`]: { body: [resolvable(900)] },
			});
			const read = await threadsOf(host);
			expect(read).toMatchObject({ threads: [{ id: "disc-900" }], truncated: false });
			expect(read.threads).toHaveLength(1);
			expect(host.calls.map((c) => c.url)).toEqual([pageUrl(1), pageUrl(2)]);
		});

		it("stops after 10 full pages of system notes and says truncated", async () => {
			const host = fakeHost({ [discussions]: { body: systemPage } });
			expect(await threadsOf(host)).toEqual({ threads: [], truncated: true });
			expect(host.calls.map((c) => c.url)).toEqual(
				Array.from({ length: 10 }, (_, i) => pageUrl(i + 1)),
			);
		});

		it.each([
			["a short page", 50, [pageUrl(1)]],
			["a full page then an empty one", 100, [pageUrl(1), pageUrl(2)]],
		])("says exactly 50 threads on %s are all of them", async (_name, count, urls) => {
			const page = Array.from({ length: count }, (_, i) => (i < 50 ? resolvable(i + 1) : systemPage[i]));
			const host = fakeHost({
				[`${discussions}?per_page=100`]: { body: page },
				[`${discussions}?per_page=100&page=2`]: { body: [] },
			});
			const read = await threadsOf(host);
			expect(read.threads).toHaveLength(50);
			expect(read.truncated).toBe(false);
			expect(host.calls.map((c) => c.url)).toEqual(urls);
		});

		it.each([60, 100])("holds 50 of %i threads, says truncated and asks for no further page", async (count) => {
			const host = fakeHost({
				[discussions]: { body: Array.from({ length: count }, (_, i) => resolvable(i + 1)) },
			});
			const read = await threadsOf(host);
			expect(read.threads).toHaveLength(50);
			expect(read.truncated).toBe(true);
			expect(host.calls.map((c) => c.url)).toEqual([pageUrl(1)]);
		});

		it("gives a manual job no pipeline group so a failed job stays rerunnable", async () => {
			const jobs = [
				{
					id: 10,
					name: "failed-unit-test",
					status: "failed",
					allow_failure: false,
					web_url: "https://gitlab.example.com/job/10",
				},
				{
					id: 20,
					name: "deploy-manual",
					status: "manual",
					allow_failure: false,
					web_url: "https://gitlab.example.com/job/20",
				},
			];

			const host = fakeHost({
				[`/api/v4/projects/${encodedProject}/merge_requests/7`]: {
					body: {
						title: "MR Manual",
						state: "opened",
						sha,
						source_branch: "feat",
						target_branch: "main",
						source_project_id: 100,
						target_project_id: 100,
						head_pipeline: { id: 999, status: "manual" },
					},
				},
				[`/api/v4/projects/${encodedProject}/merge_requests/7/approvals`]: {
					body: { approved: false, approvals_left: 0, approved_by: [] },
				},
				[`/api/v4/projects/${encodedProject}/pipelines/999/jobs?per_page=100`]: {
					body: jobs,
				},
			});

			const client = req(host.impl, "https://gitlab.com/api/v4");
			const read = await gitlab.read(client, project, 7, {});
			const checkRuns = read.detail.checkRuns ?? [];

			const failedJob = checkRuns.find((r) => r.id === "10");
			const manualJob = checkRuns.find((r) => r.id === "20");

			expect(manualJob?.group).toBeUndefined();
			expect(failedJob?.group).toBe("999");
			// Since manualJob has no group, it does not mark group 999 as waiting, so failedJob stays rerunnable!
			expect(failedJob?.rerunnable).toBe(true);
		});

		it("pages jobs across 2 pages and counts 144", async () => {
			const page1 = Array.from({ length: 100 }, (_, i) => ({
				id: i + 1,
				name: `job-${i + 1}`,
				status: "success",
				allow_failure: false,
			}));
			const page2 = Array.from({ length: 44 }, (_, i) => ({
				id: i + 101,
				name: `job-${i + 101}`,
				status: i === 0 ? "failed" : "success",
				allow_failure: false,
			}));

			const host = fakeHost({
				[`/api/v4/projects/${encodedProject}/merge_requests/8`]: {
					body: {
						title: "MR Paging",
						state: "opened",
						sha,
						source_branch: "feat",
						target_branch: "main",
						source_project_id: 100,
						target_project_id: 100,
						head_pipeline: { id: 500, status: "failed" },
					},
				},
				[`/api/v4/projects/${encodedProject}/merge_requests/8/approvals`]: {
					body: { approved: false, approvals_left: 0, approved_by: [] },
				},
				[`/api/v4/projects/${encodedProject}/pipelines/500/jobs?per_page=100`]: {
					body: page1,
				},
				[`/api/v4/projects/${encodedProject}/pipelines/500/jobs?per_page=100&page=2`]: {
					body: page2,
				},
			});

			const client = req(host.impl, "https://gitlab.com/api/v4");
			const read = await gitlab.read(client, project, 8, {});
			expect(read.checks.total).toBe(144);
			expect(read.checks.failed).toBe(1);
			expect(read.checks.state).toBe("failing");
		});

		it("rerunCheck handles 201 ok and 403 failure", async () => {
			const hostSuccess = fakeHost({
				[`/api/v4/projects/${encodedProject}/jobs/201/retry`]: { status: 201, body: {} },
			});
			const clientSuccess = req(hostSuccess.impl, "https://gitlab.com/api/v4");
			await expect(
				gitlab.rerunCheck!(clientSuccess, project, {
					id: "201",
					name: "test",
					state: "failing",
				}),
			).resolves.toBeUndefined();

			const hostForbidden = fakeHost({
				[`/api/v4/projects/${encodedProject}/jobs/202/retry`]: {
					status: 403,
					body: { message: "403 Forbidden" },
				},
			});
			const clientForbidden = req(hostForbidden.impl, "https://gitlab.com/api/v4");
			try {
				await gitlab.rerunCheck!(clientForbidden, project, {
					id: "202",
					name: "test",
					state: "failing",
				});
				expect.unreachable("expected rerunCheck to throw on 403");
			} catch (err) {
				expect(err).toBeInstanceOf(HostWriteError);
				expect((err as HostWriteError).failure).toBe("scope");
			}
		});

		it("reads files and handles pagination and fallback", async () => {
			const diffsPage1 = Array.from({ length: 100 }, (_, i) => ({
				new_path: `file-${i + 1}.ts`,
				old_path: `file-${i + 1}.ts`,
				diff: "+1\n-1",
				new_file: false,
				deleted_file: false,
			}));
			const diffsPage2 = [
				{
					new_path: "file-101.ts",
					old_path: "file-101.ts",
					diff: "+new line",
					new_file: true,
					deleted_file: false,
				},
			];

			const host = fakeHost({
				[`/api/v4/projects/${encodedProject}/merge_requests/9/diffs?per_page=100&page=1`]: {
					body: diffsPage1,
				},
				[`/api/v4/projects/${encodedProject}/merge_requests/9/diffs?per_page=100&page=2`]: {
					body: diffsPage2,
				},
			});

			const client = req(host.impl, "https://gitlab.com/api/v4");
			const res = await gitlab.readFiles!(client, project, 9);
			expect(res.files.length).toBe(101);
			expect(res.truncated).toBe(false);
			expect(res.files[100]?.status).toBe("added");
		});

		const version = (id: number, sha: string) => ({ id, head_commit_sha: sha.repeat(40) });
		it.each([
			["the branch stood still", [version(1, "b"), version(2, "a")], [version(2, "a"), version(1, "b")], "a".repeat(40)],
			["the branch left and came back meanwhile", [version(2, "a")], [version(4, "a"), version(3, "b"), version(2, "a")], null],
			["GitLab lists no versions", undefined, undefined, null],
		])("ties the files to the newest diff version when %s", async (_what, before, after, headSha) => {
			const MR = `/api/v4/projects/${encodedProject}/merge_requests/9`;
			const versions = { status: before ? 200 : 404, body: before as unknown };
			const host = fakeHost({
				[`${MR}/versions?per_page=100`]: versions,
				[`${MR}/diffs?per_page=100&page=1`]: {
					get body() {
						versions.body = after;
						return [{ new_path: "a.ts", old_path: "a.ts", diff: "@@" }];
					},
				},
			});
			const res = await gitlab.readFiles!(req(host.impl, "https://gitlab.com/api/v4"), project, 9);
			expect({ headSha: res.headSha, paths: res.files.map((f) => f.path) }).toEqual({ headSha, paths: ["a.ts"] });
		});

		it.each([
			["too_large", { diff: "", too_large: true }, null],
			["collapsed", { diff: "", collapsed: true }, null],
			["an older GitLab's edit with no diff and no flag", { diff: "" }, null],
			["an empty new file", { diff: "", new_file: true }, ""],
			["a deleted empty file", { diff: "", deleted_file: true }, ""],
			["a plain rename", { diff: "", renamed_file: true, old_path: "b.ts" }, ""],
			["a new mode only", { diff: "", b_mode: "100755" }, ""],
			["an edit", { diff: "@@\n+x" }, "@@\n+x"],
		])("a file's patch is %s: null only when GitLab withheld it", async (_what, over, patch) => {
			const file = { new_path: "a.ts", old_path: "a.ts", a_mode: "100644", b_mode: "100644", new_file: false, deleted_file: false, renamed_file: false, ...over };
			const host = fakeHost({
				[`/api/v4/projects/${encodedProject}/merge_requests/9/diffs?per_page=100&page=1`]: { body: [file] },
			});
			const res = await gitlab.readFiles!(req(host.impl, "https://gitlab.com/api/v4"), project, 9);
			expect(res.files.map((f) => f.patch)).toEqual([patch]);
		});
	});
});

const SINCE = new Date("2026-11-10T00:00:00.000Z");
const BEFORE = "2026-11-09T23:59:59.000Z";
const AFTER = "2026-11-12T00:00:00.000Z";
const LATER = "2026-11-14T00:00:00.000Z";

interface Request {
	n: number;
	state: "open" | "merged" | "closed";
	/** When it finished; an open one has none. */
	at?: string;
	fork?: boolean;
}

const BRANCH_HOSTS = [
	{
		adapter: github,
		base: "https://api.github.com",
		path: "/repos/org/repo/pulls",
		url: (n: number) => `https://github.com/org/repo/pull/${n}`,
		body: (rows: Request[]) =>
			rows.map((r) => ({
				state: r.state === "open" ? "open" : "closed",
				closed_at: r.at ?? null,
				merged_at: r.state === "merged" ? r.at : null,
				head: { repo: { id: r.fork ? 2 : 1 } },
				base: { repo: { id: 1 } },
				html_url: `https://github.com/org/repo/pull/${r.n}`,
			})),
	},
	{
		adapter: gitlab,
		base: "https://gitlab.com/api/v4",
		path: "/api/v4/projects/org%2Frepo/merge_requests",
		url: (n: number) => `https://gitlab.com/org/repo/-/merge_requests/${n}`,
		body: (rows: Request[]) =>
			rows.map((r) => ({
				state: r.state === "open" ? "opened" : r.state,
				merged_at: r.state === "merged" ? r.at : null,
				closed_at: r.state === "closed" ? r.at : null,
				source_project_id: r.fork ? 200 : 100,
				target_project_id: 100,
				web_url: `https://gitlab.com/org/repo/-/merge_requests/${r.n}`,
			})),
	},
	{
		adapter: bitbucket,
		base: "https://api.bitbucket.org/2.0",
		path: "/2.0/repositories/org/repo/pullrequests",
		url: (n: number) => `https://bitbucket.org/org/repo/pull-requests/${n}`,
		body: (rows: Request[]) => ({
			values: rows.map((r) => ({
				state: { open: "OPEN", merged: "MERGED", closed: "DECLINED" }[r.state],
				updated_on: r.at ?? AFTER,
				source: { repository: { full_name: r.fork ? "someone/repo" : "org/repo" } },
				links: { html: { href: `https://bitbucket.org/org/repo/pull-requests/${r.n}` } },
			})),
		}),
	},
];

// Rows are listed newest first, as the hosts list them.
describe.each(BRANCH_HOSTS)("$adapter.kind findByBranch", ({ adapter, base, path, url, body }) => {
	const cases: [string, Request[], number | null][] = [
		[
			"returns nothing when the branch's requests all finished before the thread began",
			[
				{ n: 6, state: "merged", at: BEFORE },
				{ n: 5, state: "closed", at: BEFORE },
			],
			null,
		],
		[
			"never returns a fork's request, open or finished",
			[
				{ n: 3, state: "open", fork: true },
				{ n: 2, state: "merged", at: AFTER, fork: true },
			],
			null,
		],
		[
			"returns an open request ahead of a newer finished one",
			[
				{ n: 8, state: "merged", at: LATER },
				{ n: 7, state: "open" },
			],
			7,
		],
		[
			"returns the newest of its own requests that finished after the thread began",
			[
				{ n: 9, state: "open", fork: true },
				{ n: 8, state: "merged", at: LATER },
				{ n: 7, state: "closed", at: AFTER },
			],
			8,
		],
		[
			"returns a request that finished at the moment the thread began, not one before it",
			[
				{ n: 6, state: "closed", at: BEFORE },
				{ n: 5, state: "merged", at: SINCE.toISOString() },
			],
			5,
		],
	];

	it.each(cases)("%s", async (_name, rows, want) => {
		const host = fakeHost({ [path]: { body: body(rows) } });
		const found = await adapter.findByBranch(req(host.impl, base), "org/repo", "feat", SINCE);
		expect(found).toBe(want === null ? null : url(want));
	});
});

describe("github review threads", () => {
	it.each([true, false])("50 threads are truncated only when GitHub has a next page: %s", async (hasNextPage) => {
		const nodes = Array.from({ length: 50 }, (_, i) => ({ id: `T_${i}`, path: "src/a.ts", comments: { nodes: [] } }));
		const host = fakeHost({
			"/graphql": {
				body: { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage }, nodes } } } } },
			},
		});
		const read = await github.readReviewThreads(req(host.impl, "https://api.github.com"), "org/repo", 1);
		expect(read.threads).toHaveLength(50);
		expect(read.truncated).toBe(hasNextPage);
	});
});

describe("github findByBranch pages", () => {
	const list = "/repos/org/repo/pulls";
	const query = "state=all&per_page=20&head=org%3Afeat";
	const openQuery = "state=open&per_page=20&head=org%3Afeat";
	const pr = (n: number, state: string, closedAt: string | null) => ({
		state,
		closed_at: closedAt,
		head: { repo: { id: 1 } },
		base: { repo: { id: 1 } },
		html_url: `https://github.com/org/repo/pull/${n}`,
	});
	const finished = (count: number) => Array.from({ length: count }, (_, i) => pr(100 - i, "closed", AFTER));
	const find = (host: ReturnType<typeof fakeHost>) =>
		github.findByBranch(req(host.impl, "https://api.github.com"), "org/repo", "feat", SINCE);
	const urls = (...queries: string[]) => queries.map((q) => `https://api.github.com${list}?${q}`);

	it("returns an open request older than a full page of finished ones", async () => {
		const host = fakeHost({
			[list]: { body: finished(20) },
			[`${list}?${openQuery}`]: { body: [pr(7, "open", null)] },
		});
		expect(await find(host)).toBe("https://github.com/org/repo/pull/7");
		expect(host.calls.map((c) => c.url)).toEqual(urls(query, openQuery));
	});

	it("returns the newest finished request after a full page when none is open", async () => {
		const host = fakeHost({
			[list]: { body: finished(20) },
			[`${list}?${openQuery}`]: { body: [] },
		});
		expect(await find(host)).toBe("https://github.com/org/repo/pull/100");
	});

	it("asks once when the page is short", async () => {
		const host = fakeHost({ [list]: { body: finished(19) } });
		expect(await find(host)).toBe("https://github.com/org/repo/pull/100");
		expect(host.calls.map((c) => c.url)).toEqual(urls(query));
	});
});

describe("bitbucket findByBranch pages", () => {
	const list = "/2.0/repositories/org/repo/pullrequests";
	const row = (n: number, state: string, from: string) => ({
		state,
		updated_on: AFTER,
		source: { repository: { full_name: from } },
		links: { html: { href: `https://bitbucket.org/org/repo/pull-requests/${n}` } },
	});
	const queries: string[] = [];
	const find = (more: boolean, first: unknown[], open: unknown[], any: unknown[]) => {
		queries.length = 0;
		const client = async (_method: string, path: string) => {
			const q = new URLSearchParams(path.slice(path.indexOf("?"))).get("q") ?? "";
			queries.push(q);
			if (!q.includes("source.repository.full_name"))
				return Response.json({ values: first, ...(more ? { next: "https://api.bitbucket.org/next" } : {}) });
			return Response.json({ values: q.includes("state") ? open : any });
		};
		return bitbucket.findByBranch(client as never, "org/repo", "feat", SINCE);
	};
	const branch = 'source.branch.name = "feat"';
	const own = `${branch} AND source.repository.full_name = "org/repo"`;

	it("returns an open request older than a full page of finished ones", async () => {
		const found = await find(true, [row(9, "MERGED", "org/repo")], [row(7, "OPEN", "org/repo")], [row(9, "MERGED", "org/repo")]);
		expect(found).toBe("https://bitbucket.org/org/repo/pull-requests/7");
		expect(queries).toEqual([branch, `${own} AND state = "OPEN"`, own]);
	});

	it("returns its own finished request behind a full page of forks", async () => {
		const found = await find(true, [row(9, "OPEN", "someone/repo")], [], [row(6, "MERGED", "org/repo")]);
		expect(found).toBe("https://bitbucket.org/org/repo/pull-requests/6");
	});

	it("asks once when there is no next page", async () => {
		const found = await find(false, [row(9, "MERGED", "org/repo")], [], []);
		expect(found).toBe("https://bitbucket.org/org/repo/pull-requests/9");
		expect(queries).toEqual([branch]);
	});
});

describe("gitlab findByBranch pages", () => {
	const list = "/api/v4/projects/org%2Frepo/merge_requests";
	const api = `https://gitlab.com${list}?per_page=20&source_branch=feat`;
	const mr = (n: number, sourceProject: number, state = "opened", closedAt: string | null = null) => ({
		state,
		merged_at: null,
		closed_at: closedAt,
		source_project_id: sourceProject,
		target_project_id: 100,
		web_url: `https://gitlab.com/org/repo/-/merge_requests/${n}`,
	});
	const forks = (count: number) => Array.from({ length: count }, (_, i) => mr(i + 1, 200 + i));
	const find = (host: ReturnType<typeof fakeHost>) =>
		gitlab.findByBranch(req(host.impl, "https://gitlab.com/api/v4"), "org/repo", "feat", SINCE);

	const ownList = `${list}?per_page=20&source_branch=feat&source_project_id=100`;
	const own = Array.from({ length: 20 }, (_, i) => mr(90 - i, 100, "closed", AFTER));

	it.each([
		["only forks, its own open", forks(20), "opened", [mr(77, 100)], 77],
		["finished requests, an older one open", own, "opened", [mr(7, 100)], 7],
		["finished requests, an older one mid-merge", own, "locked", [mr(7, 100, "locked")], 7],
		["finished requests, none open", own, "opened", [], 90],
		["only forks, its own finished", forks(20), "opened", [], 90],
	])("asks for its own requests after a full page of %s", async (_name, first, state, rows, want) => {
		const host = fakeHost({
			[list]: { body: first },
			[`${ownList}&state=opened`]: { body: [] },
			[`${ownList}&state=locked`]: { body: [] },
			[ownList]: { body: own },
			[`${ownList}&state=${state}`]: { body: rows },
		});
		expect(await find(host)).toBe(`https://gitlab.com/org/repo/-/merge_requests/${want}`);
		expect(host.calls.map((c) => c.url)).toEqual([
			api,
			`${api}&source_project_id=100&state=opened`,
			`${api}&source_project_id=100&state=locked`,
			`${api}&source_project_id=100`,
		]);
	});

	it("asks once after a short page of forks", async () => {
		const host = fakeHost({ [list]: { body: forks(19) } });
		expect(await find(host)).toBeNull();
		expect(host.calls.map((c) => c.url)).toEqual([api]);
	});

	it("counts a locked (mid-merge) request as open, ahead of a newer merged one", async () => {
		const host = fakeHost({
			[list]: {
				body: [{ ...mr(8, 100, "merged"), merged_at: LATER }, mr(7, 100, "locked")],
			},
		});
		expect(await find(host)).toBe("https://gitlab.com/org/repo/-/merge_requests/7");
	});
});
