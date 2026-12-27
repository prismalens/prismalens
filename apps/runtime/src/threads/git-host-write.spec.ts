// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CreatePr } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitCredential } from "../../core/harness/git-credential.js";
import { GitSpawnError } from "../../core/harness/git-spawn.js";
import {
	fetchBranch,
	GitActionError,
	markReady,
	openRequest,
	publishRepository,
	pushHead,
	WriteDenied,
} from "./git-host-write.js";

const probe=vi.hoisted(()=>vi.fn(async()=>"pl-review\thttps://github.com/acme/shop.git (fetch)\npl-review\thttps://github.com/acme/shop.git (push)\n"));
vi.mock("./git-local.js",()=>({localGit:probe}));
const spawn = vi.hoisted(() => vi.fn());
vi.mock("../../core/harness/git-spawn.js", async (orig) => ({
	...(await orig<typeof import("../../core/harness/git-spawn.js")>()),
	spawnGit: spawn,
	remoteGitEnv: vi.fn(async () => ({ GIT_TEST: "1" })),
}));

const GH_API = "https://api.github.com";
const GL_API = "https://gitlab.com/api/v4";
const SHA = "a".repeat(40);

const credential = (auth: string | null = "Bearer tok") =>
	({
		apiAuthorization: vi.fn(() => auth ?? undefined),
		envInput: vi.fn(() => ({
			source: "connection",
			authHeader: "Authorization: Basic x",
			scope: "https://github.com",
		})),
	}) as unknown as GitCredential;

const input = (over: Partial<CreatePr> = {}): CreatePr => ({
	title: "Fix pool",
	body: "Body text",
	base: "main",
	head: "feat",
	draft: false,
	labels: [],
	...over,
});

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
	new Response(JSON.stringify(body), { status, headers });

const fetchMock = vi.fn();
const calls = () =>
	fetchMock.mock.calls.map(([u, init]) => ({
		url: String(u),
		method: (init as RequestInit).method,
		headers: (init as RequestInit).headers as Record<string, string>,
		body: (init as RequestInit).body
			? JSON.parse(String((init as RequestInit).body))
			: undefined,
	}));

beforeEach(() => {
	fetchMock.mockReset();
	spawn.mockReset();
	vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("openRequest on GitHub", () => {
	const URL_ = "https://github.com/acme/shop.git";

	it("looks up the open pull request before creating one, then posts the payload with the draft flag", async () => {
		fetchMock
			.mockResolvedValueOnce(json([]))
			.mockResolvedValueOnce(json({ html_url: "https://github.com/acme/shop/pull/7", number: 7 }));
		const cred = credential();
		const out = await openRequest(URL_, input({ draft: true }), cred);
		expect(out.link).toBe("https://github.com/acme/shop/pull/7");
		expect(out.created).toBe(true);
		const [lookup, create] = calls();
		expect(lookup).toMatchObject({
			method: "GET",
			url: `${GH_API}/repos/acme/shop/pulls?state=open&head=acme%3Afeat&base=main`,
			headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
			body: undefined,
		});
		expect(create).toMatchObject({
			method: "POST",
			url: `${GH_API}/repos/acme/shop/pulls`,
			body: { title: "Fix pool", body: "Body text", head: "feat", base: "main", draft: true },
		});
		expect(cred.apiAuthorization).toHaveBeenCalledWith(`${GH_API}/repos/acme/shop`);
	});

	it("reuses an existing pull request and reports its unchanged ready status", async () => {
		fetchMock.mockResolvedValueOnce(
			json([{ html_url: "https://github.com/acme/shop/pull/3", number: 3,draft:false }]),
		);
		const out = await openRequest(URL_, input({draft:true}), credential());
 expect(out.notice).toBe(" Existing request linked. Its title, body and review status were kept.");
 expect(out.link).toBe("https://github.com/acme/shop/pull/3");
 expect(out.created).toBe(false);
		expect(calls()).toHaveLength(1);
		expect(calls()[0]?.method).toBe("GET");
	});

	it("applies labels to the issue number only when applyLabels runs, and not when there are none", async () => {
		fetchMock
			.mockResolvedValueOnce(json([]))
			.mockResolvedValueOnce(json({ html_url: "https://github.com/acme/shop/pull/7", number: 7 }))
			.mockResolvedValueOnce(json([]));
		const out = await openRequest(URL_, input({ labels: ["bug", "ui"] }), credential());
		expect(calls()).toHaveLength(2);
		await out.applyLabels();
		expect(calls()[2]).toMatchObject({
			method: "POST",
			url: `${GH_API}/repos/acme/shop/issues/7/labels`,
			body: { labels: ["bug", "ui"] },
		});

		fetchMock.mockReset();
		fetchMock.mockResolvedValueOnce(
			json([{ html_url: "https://github.com/acme/shop/pull/3", number: 3,draft:false }]),
		);
		const none = await openRequest(URL_, input(), credential());
		await none.applyLabels();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("resumes a partial run: the retry finds the pull request and still applies labels to it", async () => {
		fetchMock
			.mockResolvedValueOnce(
				json([{ html_url: "https://github.com/acme/shop/pull/9", number: 9 }]),
			)
			.mockResolvedValueOnce(json([]));
		const out = await openRequest(URL_, input({ labels: ["bug"] }), credential());
		await out.applyLabels();
		expect(calls().map((c) => [c.method, c.url.replace(GH_API, "")])).toEqual([
			["GET", "/repos/acme/shop/pulls?state=open&head=acme%3Afeat&base=main"],
			["POST", "/repos/acme/shop/issues/9/labels"],
		]);
	});

	it("fails when the created request has no URL", async () => {
		fetchMock.mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({ number: 1 }));
		await expect(openRequest(URL_, input(), credential())).rejects.toThrow(
			new GitActionError("Could not read the request URL. Retry to find it."),
		);
	});

	it("rejects an unsupported host without any request", async () => {
		await expect(
			openRequest("https://example.org/acme/shop.git", input(), credential()),
		).rejects.toThrow("Choose a supported Git repository.");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("denies writing without any request when the credential has no authorization", async () => {
		await expect(openRequest(URL_, input(), credential(null))).rejects.toBeInstanceOf(
			WriteDenied,
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		[401, undefined, WriteDenied, ""],
		[403, undefined, WriteDenied, ""],
		[404, undefined, GitActionError, "Repository missing, renamed or inaccessible. Check its URL and account."],
		[422, undefined, GitActionError, "The host declined the request. Check the base and head branches, then retry."],
		[429, { "retry-after": "42" }, GitActionError, "Host rate limit reached. Retry in 42 seconds."],
		[429, undefined, GitActionError, "Host rate limit reached. Retry in 60 seconds."],
		[403, { "x-ratelimit-remaining": "0" }, GitActionError, "Host rate limit reached. Retry in 60 seconds."],
	])("maps status %s %j to the right error", async (status, headers, cls, message) => {
		fetchMock.mockResolvedValueOnce(new Response("nope", { status, headers }));
		const err = await openRequest(URL_, input(), credential()).catch((e) => e);
		expect(err.constructor).toBe(cls);
		expect(err.message).toBe(message);
	});

	const SECONDARY =
		"You have exceeded a secondary rate limit. Please wait a few minutes before you try again.";

	it.each([
		["a secondary rate limit", SECONDARY, undefined, GitActionError, "Host rate limit reached. Retry in 60 seconds."],
		["a secondary rate limit with retry-after", SECONDARY, { "retry-after": "30" }, GitActionError, "Host rate limit reached. Retry in 30 seconds."],
		["a permission refusal", "Resource not accessible by personal access token", undefined, WriteDenied, ""],
	])("reads a 403 for %s by its message", async (_name, said, headers, cls, message) => {
		fetchMock.mockResolvedValueOnce(json({ message: said }, 403, headers));
		const err = await openRequest(URL_, input(), credential()).catch((e) => e);
		expect(err.constructor).toBe(cls);
		expect(err.message).toBe(message);
	});

	it("surfaces a create failure after a clean lookup", async () => {
		fetchMock.mockResolvedValueOnce(json([])).mockResolvedValueOnce(new Response("x", { status: 422 }));
		await expect(openRequest(URL_, input(), credential())).rejects.toThrow(
			"The host declined the request.",
		);
		expect(calls()).toHaveLength(2);
	});
});

describe("openRequest on GitLab", () => {
	const URL_ = "https://gitlab.com/acme/group/shop.git";
	const MR = "https://gitlab.com/acme/group/shop/-/merge_requests/5";
	const root = `${GL_API}/projects/acme%2Fgroup%2Fshop`;

	it("looks up opened merge requests then creates with joined labels and the Draft: prefix", async () => {
		fetchMock.mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({ web_url: MR }));
		const out = await openRequest(URL_, input({ draft: true, labels: ["bug", "ui"] }), credential());
		expect(out.link).toBe(MR);
		expect(out.created).toBe(true);
		const [lookup, create] = calls();
		expect(lookup).toMatchObject({
			method: "GET",
			url: `${root}/merge_requests?state=opened&source_branch=feat&target_branch=main`,
		});
		expect(create).toMatchObject({
			method: "POST",
			url: `${root}/merge_requests`,
			body: {
				title: "Draft: Fix pool",
				description: "Body text",
				source_branch: "feat",
				target_branch: "main",
				labels: "bug,ui",
			},
		});
	});

	it("does not double the Draft: prefix and leaves a non-draft title alone", async () => {
		fetchMock.mockResolvedValue(json([]));
		fetchMock.mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({ web_url: MR }));
		await openRequest(URL_, input({ draft: true, title: "draft: Fix" }), credential());
		expect(calls()[1]?.body.title).toBe("draft: Fix");
		fetchMock.mockReset();
		fetchMock.mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({ web_url: MR }));
		await openRequest(URL_, input({ title: "Plain" }), credential());
		expect(calls()[1]?.body.title).toBe("Plain");
	});

	it("reuses a same-project merge request and ignores a fork's", async () => {
		fetchMock.mockResolvedValueOnce(
			json([
				{ web_url: "https://gitlab.com/fork/shop/-/merge_requests/1", source_project_id: 2, target_project_id: 1 },
				{ web_url: MR, source_project_id: 1, target_project_id: 1 },
			]),
		);
		const out = await openRequest(URL_, input(), credential());
		expect(out.link).toBe(MR);
		expect(out.created).toBe(false);
		expect(calls()).toHaveLength(1);
	});

	it("adds missing labels when reusing a GitLab request",async()=>{
 fetchMock.mockResolvedValueOnce(json([{web_url:MR,iid:4,source_project_id:1,target_project_id:1}])).mockResolvedValueOnce(json({}));
 const out=await openRequest(URL_,input({labels:["bug"]}),credential());
 await out.applyLabels();
 expect(calls()[1]).toMatchObject({method:"PUT",url:expect.stringMatching(/merge_requests\/4$/),body:{add_labels:"bug"}});
 });
 it("creates a new merge request when only a fork's matches", async () => {
		fetchMock
			.mockResolvedValueOnce(
				json([{ web_url: "https://gitlab.com/fork/shop/-/merge_requests/1", source_project_id: 2, target_project_id: 1 }]),
			)
			.mockResolvedValueOnce(json({ web_url: MR }));
		const out = await openRequest(URL_, input(), credential());
		expect(out.link).toBe(MR);
		expect(calls()[1]?.method).toBe("POST");
	});

	it("never calls the labels endpoint from applyLabels (labels ride on create)", async () => {
		fetchMock.mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({ web_url: MR }));
		const out = await openRequest(URL_, input({ labels: ["bug"] }), credential());
		await out.applyLabels();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("fails when the merge request has no web_url, even if html_url is present", async () => {
		fetchMock
			.mockResolvedValueOnce(json([]))
			.mockResolvedValueOnce(json({ html_url: "https://x/y" }));
		await expect(openRequest(URL_, input(), credential())).rejects.toThrow(
			"Could not read the request URL.",
		);
	});
});

describe("openRequest on Bitbucket", () => {
	const URL_ = "https://bitbucket.org/team/repo.git";
	const API = "https://api.bitbucket.org/2.0/repositories/team/repo";
	const PR = "https://bitbucket.org/team/repo/pull-requests/7";
	const created = (over: Record<string, unknown> = {}) => ({
		id: 7,
		links: { html: { href: PR } },
		draft: false,
		source: { repository: { full_name: "team/repo" } },
		...over,
	});

	it("looks up open pull requests by branch with q, then posts title, description, draft and both branch names", async () => {
		fetchMock.mockResolvedValueOnce(json({ values: [] })).mockResolvedValueOnce(json(created()));
		const cred = credential();
		const out = await openRequest(URL_, input({ draft: true }), cred);
		expect(out.link).toBe(PR);
		expect(out.created).toBe(true);
		const [lookup, create] = calls();
		const q = (new URL(lookup!.url).searchParams.get("q") ?? "").replace(/\s+/g, "");
		expect(lookup).toMatchObject({
			method: "GET",
			headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
			body: undefined,
		});
		expect(lookup!.url.startsWith(`${API}/pullrequests?`)).toBe(true);
		expect(q).toContain('source.branch.name="feat"');
		expect(q).toContain('destination.branch.name="main"');
		expect(q).toContain('state="OPEN"');
		expect(create).toMatchObject({
			method: "POST",
			url: `${API}/pullrequests`,
			headers: { Authorization: "Bearer tok" },
		});
		expect(create!.body).toEqual({
			title: "Fix pool",
			description: "Body text",
			draft: true,
			source: { branch: { name: "feat" } },
			destination: { branch: { name: "main" } },
		});
		expect(vi.mocked(cred.apiAuthorization).mock.calls[0]?.[0]).toMatch(
			/^https:\/\/api\.bitbucket\.org\/2\.0\//,
		);
	});

	it("reuses the same-repository open pull request, creating nothing", async () => {
		fetchMock.mockResolvedValueOnce(json({ values: [created({ id: 3 })] }));
		const out = await openRequest(URL_, input(), credential());
		expect(out.link).toBe(PR);
		expect(out.created).toBe(false);
		expect(calls()).toHaveLength(1);
		expect(calls()[0]?.method).toBe("GET");
	});

	it("reuses only an exact open twg source and destination pair", async () => {
		const row = {
			...created(),
			state: "OPEN",
			source: {
				repository: { full_name: "team/repo" },
				branch: { name: "feat" },
			},
			destination: { branch: { name: "main" } },
		};
		const other = { ...row, links: { html: { href: PR + "0" } } };
		const twg = vi
			.fn()
			.mockResolvedValue([
				{ ...other, state: "MERGED" },
				{ ...other, source: { ...row.source, branch: { name: "feat2" } } },
				{ ...other, destination: { branch: { name: "old" } } },
				row,
			]);
		const out = await openRequest(
			URL_,
			input(),
			Object.assign(credential(null), { twg }),
		);
		expect(out.link).toBe(PR);
		expect(out.created).toBe(false);
		expect(twg.mock.calls.map(([args]) => args)).toEqual([
			[
				"prs",
				"query",
				"--repo",
				"team/repo",
				"--state",
				"OPEN",
				"--source=feat",
				"--dest=main",
			],
		]);
	});

	it("ignores a fork's pull request and creates its own", async () => {
		fetchMock
			.mockResolvedValueOnce(
				json({ values: [created({ source: { repository: { full_name: "fork/repo" } } })] }),
			)
			.mockResolvedValueOnce(json(created()));
		await openRequest(URL_, input(), credential());
		expect(calls().map((c) => c.method)).toEqual(["GET", "POST"]);
	});

	it("sends no label request: Bitbucket has none", async () => {
		fetchMock.mockResolvedValueOnce(json({ values: [] })).mockResolvedValueOnce(json(created()));
		const out = await openRequest(URL_, input({ labels: ["bug"] }), credential());
		await out.applyLabels();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("fails when the created pull request has no html link", async () => {
		fetchMock.mockResolvedValueOnce(json({ values: [] })).mockResolvedValueOnce(json({ id: 7 }));
		await expect(openRequest(URL_, input(), credential())).rejects.toThrow(
			"Could not read the request URL.",
		);
	});

	it("denies writing with no request when the credential has no authorization", async () => {
		const error = await openRequest(URL_, input(), credential(null)).catch(
			(e) => e,
		);
		expect(error.constructor).toBe(WriteDenied);
		expect(error.message).toBe("");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		[401, WriteDenied, ""],
		[403, WriteDenied, ""],
		[404, GitActionError, "Repository missing, renamed or inaccessible. Check its URL and account."],
	])("maps status %s to the right error", async (status, cls, message) => {
		fetchMock.mockResolvedValueOnce(new Response("nope", { status }));
		const err = await openRequest(URL_, input(), credential()).catch((e) => e);
		expect(err.constructor).toBe(cls);
		expect(err.message).toBe(message);
	});

	it("names Bitbucket, not GitLab, when the host declines", async () => {
		fetchMock
			.mockResolvedValueOnce(json({ values: [] }))
			.mockResolvedValueOnce(json({ type: "error", error: { message: "bad branch" } }, 400));
		const err = await openRequest(URL_, input(), credential()).catch((e) => e);
		expect(err.message).toMatch(/^Bitbucket declined the request/);
		expect(err.message).toContain("bad branch");
	});
});

describe("markReady on Bitbucket", () => {
	const URL_ = "https://bitbucket.org/team/repo.git";
	const ROUTE = "https://api.bitbucket.org/2.0/repositories/team/repo/pullrequests/7";
	const pr = (over: Record<string, unknown> = {}) => ({
		id: 7,
		state: "OPEN",
		draft: true,
		source: { branch: { name: "feat" }, repository: { full_name: "team/repo" } },
		destination: { repository: { full_name: "team/repo" } },
		...over,
	});
	const stale = "Check that the request is open and belongs to this branch.";

	it("reads the pull request, then PUTs only draft:false to the same route", async () => {
		fetchMock.mockResolvedValueOnce(json(pr())).mockResolvedValueOnce(json(pr({ draft: false })));
		await markReady(URL_, "feat", 7, credential());
		const [get, put] = calls();
		expect(get).toMatchObject({ method: "GET", url: ROUTE });
		expect(put).toMatchObject({ method: "PUT", url: ROUTE, headers: { Authorization: "Bearer tok" } });
		expect(put!.body).toEqual({ draft: false });
	});

	it("sends nothing after the read when the pull request is already ready", async () => {
		fetchMock.mockResolvedValueOnce(json(pr({ draft: false })));
		await markReady(URL_, "feat", 7, credential());
		expect(calls().map((c) => c.method)).toEqual(["GET"]);
	});

	it.each([
		["another branch", { source: { branch: { name: "other" }, repository: { full_name: "team/repo" } } }],
		["a fork source", { source: { branch: { name: "feat" }, repository: { full_name: "fork/repo" } } }],
		["a merged pull request", { state: "MERGED" }],
		["a declined pull request", { state: "DECLINED" }],
	])("refuses %s and sends no update", async (_why, over) => {
		fetchMock.mockResolvedValueOnce(json(pr(over)));
		const err = await markReady(URL_, "feat", 7, credential()).catch((e) => e);
		expect(err.constructor).toBe(GitActionError);
		expect(err.message).toBe(stale);
		expect(calls().map((c) => c.method)).toEqual(["GET"]);
	});

	it("fails when the host still shows a draft after the update", async () => {
		fetchMock.mockResolvedValueOnce(json(pr())).mockResolvedValueOnce(json(pr()));
		const error = await markReady(URL_, "feat", 7, credential()).catch((e) => e);
		expect(error.constructor).toBe(GitActionError);
		expect(error.message).toBe(
			"Bitbucket did not confirm the request is ready. Refresh and check its draft status.",
		);
	});
});

describe("publishRepository", () => {
	it("creates a private GitHub repository with the payload and returns the verified clone URL", async () => {
		fetchMock.mockResolvedValueOnce(
			json({ clone_url: "https://github.com/Acme/Shop.git" }),
		);
		const url = await publishRepository("github.com", "acme", "shop", true, credential());
		expect(url).toBe("https://github.com/Acme/Shop.git");
		expect(calls()[0]).toMatchObject({
			method: "POST",
			url: `${GH_API}/user/repos`,
			headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
			body: { name: "shop", private: true },
		});
	});

	it("sends public visibility to GitLab and reads http_url_to_repo", async () => {
		fetchMock.mockResolvedValueOnce(
			json({ http_url_to_repo: "https://gitlab.com/acme/shop.git" }),
		);
		const url = await publishRepository("gitlab.com", "acme", "shop", false, credential());
		expect(url).toBe("https://gitlab.com/acme/shop.git");
		expect(calls()[0]).toMatchObject({
			url: `${GL_API}/projects`,
			body: { name: "shop", path: "shop", visibility: "public" },
		});
		fetchMock.mockResolvedValueOnce(
			json({ http_url_to_repo: "https://gitlab.com/acme/shop.git" }),
		);
		await publishRepository("gitlab.com", "acme", "shop", true, credential());
		expect(calls()[1]?.body.visibility).toBe("private");
	});

	it.each([
		["a missing URL", {}],
		["another host", { clone_url: "https://evil.example/acme/shop.git" }],
		["another account", { clone_url: "https://github.com/other/shop.git" }],
		["another name", { clone_url: "https://github.com/acme/other.git" }],
	])("rejects a response with %s", async (_n, body) => {
		fetchMock.mockResolvedValueOnce(json(body));
		await expect(
			publishRepository("github.com", "acme", "shop", true, credential()),
		).rejects.toThrow("Repository created. Verify the new remote before pushing.");
	});

	it.each([
		[401, WriteDenied,""],
 [403,GitActionError,"GitHub requires Administration (write) to create repositories. Update the token in Git hosts."],
 [422,GitActionError,"Could not create the repository. Check the name and your account before retrying."],
 [500,GitActionError,"Could not create the repository. Check the name and your account before retrying."],
 ])("maps create status %s", async (status, cls,message) => {
		fetchMock.mockResolvedValueOnce(new Response("x", { status }));
		const err = await publishRepository("github.com", "acme", "shop", true, credential()).catch((e) => e);
		expect(err.constructor).toBe(cls);
		expect(err.message).toBe(message);
	});

	it("rejects an unsupported host and a credential without authorization before any request", async () => {
		await expect(
			publishRepository("example.org", "acme", "shop", true, credential()),
		).rejects.toThrow("Choose a supported Git host.");
		await expect(
			publishRepository("github.com", "acme", "shop", true, credential(null)),
		).rejects.toBeInstanceOf(WriteDenied);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("pushHead", () => {
	const URL_ = "https://github.com/acme/shop.git";
	const REF = "refs/heads/feat";
	// A saved token's push needs a real repo: git-credential-reach.int.spec.ts.
	const machine = () => ({ envInput: () => ({ source: "machine" }) }) as unknown as GitCredential;

	it("refuses a push URL rewrite before contacting either remote",async()=>{
 probe.mockResolvedValueOnce("https://github.com/elsewhere/shop.git");
 await expect(pushHead("C:/work",URL_,"feat",SHA,machine())).rejects.toThrow("Git rewrites the destination. Check the repository URL before pushing.");
 expect(spawn).not.toHaveBeenCalled();
 });
 it("pushes sha:ref when the remote has another sha", async () => {
		spawn.mockResolvedValueOnce({ stdout: `${"b".repeat(40)}\t${REF}\n` }).mockResolvedValueOnce({ stdout: "" });
		await pushHead("C:/work", URL_, "feat", SHA, machine());
		expect(spawn.mock.calls[0]?.[0]).toEqual(["ls-remote", "--refs", "--", URL_, REF]);
		expect(spawn.mock.calls[1]?.[0]).toEqual([
			"push", "--no-follow-tags", "--recurse-submodules=no", "--", URL_, `${SHA}:${REF}`,
		]);
		expect(spawn.mock.calls[1]?.[1]).toMatchObject({ cwd: "C:/work", env: { GIT_TEST: "1" } });
	});

	it.each(["", SHA+"\trefs/heads/archive/refs/heads/feat\n"])("pushes when the exact remote branch is absent (%s)", async (stdout) => {
		spawn.mockResolvedValueOnce({ stdout }).mockResolvedValueOnce({ stdout: "" });
		await pushHead("C:/work", URL_, "feat", SHA, machine());
		expect(spawn.mock.calls[1]?.[0].at(-1)).toBe(SHA+":"+REF);
	});

	it("skips the push when the remote already has the same sha", async () => {
		spawn.mockResolvedValueOnce({ stdout: `${SHA}\t${REF}\n` });
		await pushHead("C:/work", URL_, "feat", SHA, machine());
		expect(spawn).toHaveBeenCalledTimes(1);
	});

	it.each([
		"remote: Permission to acme/shop.git denied to bot",
		"fatal: Authentication failed for 'https://github.com/acme/shop.git/'",
		"error: The requested URL returned error: 403",
		"remote: You are not allowed to push code to this project.",
	])("maps push stderr %j to WriteDenied", async (stderr) => {
		spawn
			.mockResolvedValueOnce({ stdout: "" })
			.mockRejectedValueOnce(new GitSpawnError("git failed", 128, stderr, false));
		await expect(pushHead("C:/work", URL_, "feat", SHA, machine())).rejects.toBeInstanceOf(WriteDenied);
		expect(spawn.mock.calls.map(([args]) => args[0])).toEqual(["ls-remote", "push"]);
	});

	it("reads a rejected push of a sha holding 401 and 403 as a push failure, not a refused sign-in", async () => {
		const sha = "4014030".padEnd(40, "a");
		const stderr = `To ${URL_}\n ! [rejected] ${sha} -> feat (fetch first)\nerror: failed to push some refs to '${URL_}'`;
		spawn
			.mockResolvedValueOnce({ stdout: "" })
			.mockRejectedValueOnce(new GitSpawnError("git push failed (exit 1)", 1, stderr, false));
		const error = await pushHead("C:/work", URL_, "feat", sha, machine()).catch((e) => e);
		expect(error.constructor).toBe(GitActionError);
		expect(error.message).toBe("Git could not push. Check the remote branch and your Git access, then retry.");
	});

	it("reads an unknown host named after certificates as a failed push or fetch, not an untrusted certificate", async () => {
		const stderr =
			"fatal: unable to access 'https://certificate.example/acme/app.git/': Could not resolve host: certificate.example";
		spawn.mockRejectedValue(new GitSpawnError("git ls-remote failed (exit 128)", 128, stderr, false));
		const pushed = await pushHead("C:/work", URL_, "feat", SHA, machine()).catch((e) => e);
		expect(pushed.constructor).toBe(GitActionError);
		expect(pushed.message).toBe("Git could not push. Check the remote branch and your Git access, then retry.");
		const fetched = await fetchBranch("C:/work", URL_, "feat", machine()).catch((e) => e);
		expect(fetched.constructor).toBe(GitActionError);
		expect(fetched.message).toBe("Could not fetch feat. Check Git access and retry.");
	});

	it("maps any other failure, including a failed ls-remote, to a fixed GitActionError", async () => {
		const msg = "Git could not push. Check the remote branch and your Git access, then retry.";
		spawn
			.mockResolvedValueOnce({ stdout: "" })
			.mockRejectedValueOnce(new GitSpawnError("x", 1, "non-fast-forward", false));
		const a = await pushHead("C:/work", URL_, "feat", SHA, machine()).catch((e) => e);
		expect(a.constructor).toBe(GitActionError);
		expect(a.message).toBe(msg);

		spawn.mockReset();
		spawn.mockRejectedValueOnce(new Error("boom"));
		const b = await pushHead("C:/work", URL_, "feat", SHA, machine()).catch((e) => e);
		expect(b.constructor).toBe(GitActionError);
		expect(b.message).toBe(msg);
		expect(spawn).toHaveBeenCalledTimes(1);
	});
});
