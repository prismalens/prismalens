// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitCommand } from "@prismalens/wire";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./__fixtures__/fake-db.js";
import { GitActionsService } from "./git-actions.service.js";
import {
	CreateUnconfirmed,
	GitActionError,
	WriteDenied,
} from "./git-host-write.js";
import { PullRequestsService } from "./pull-requests.service.js";

const hoisted = vi.hoisted(() => ({
	fetchBranch: vi.fn(),
	pushHead: vi.fn(),
	openRequest: vi.fn(),
	publishRepository: vi.fn(),
	createBranch: vi.fn(),
	originOf: vi.fn(),
	localGit: vi.fn(),
	gitPreview: vi.fn(),
}));
const defaultGit = async (_cwd: string, args: string[]) =>
	args[0] === "branch" ? "feat\n" : "abc123\n";

vi.mock("./git-host-write.js", async (orig) => ({
	...(await orig<typeof import("./git-host-write.js")>()),
	fetchBranch: hoisted.fetchBranch,
	pushHead: hoisted.pushHead,
	openRequest: hoisted.openRequest,
	publishRepository: hoisted.publishRepository,
}));
vi.mock("../integrations/api/git-access.js", async (orig) => ({
	...(await orig<typeof import("../integrations/api/git-access.js")>()),
	originOf: hoisted.originOf,
}));
vi.mock("./git-local.js", async (orig) => ({
	...(await orig<typeof import("./git-local.js")>()),
	localGit: hoisted.localGit,
	createBranch: hoisted.createBranch,
	gitPreview: hoisted.gitPreview,
}));

const ID = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const PR = "https://github.com/acme/shop/pull/12";
const PUSH: GitCommand = { action: "push", head: "feat" };
const CREATE_PR: GitCommand = {
	action: "createPr",
	title: "Fix pool",
	body: "",
	base: "main",
	head: "feat",
	draft: false,
	labels: ["bug"],
};

const repo = (url: string) => ({
	name: "repo",
	dir: "C:/work/repo",
	sourceKind: "url" as const,
	url,
	subPath: null,
	connectionId: null,
	head: "abc123",
	branch: "feat",
});
const GITHUB = "https://github.com/acme/shop.git";
const ready = { state: "ready", canPush: true, canOpenPr: true, account: "alice" };

function harness(
	opts: {
		status?: string;
		accessLevel?: string;
		url?: string;
		jobs?: number;
		repos?: unknown[];
		repositoryId?: string;
		noWorkspace?: boolean;
	} = {},
) {
	const repos = opts.repos ?? [repo(opts.url ?? GITHUB)];
	const prisma = {
		thread: {
			findUnique: vi.fn(async () =>
				opts.noWorkspace
					? null
					: {
							accessLevel: opts.accessLevel ?? "auto",
							status: opts.status ?? "idle",
							repositoryId: opts.repositoryId,
							workspace: JSON.stringify({ layout: "single", cwd: "C:/work", repos }),
						},
			),
		},
		job: { count: vi.fn(async () => opts.jobs ?? 0) },
	};
	const credentials = { checkAccess: vi.fn() };
	const prs = {
		remotes: vi.fn(async () => [
			{
				repo: "acme/shop",
				host: "github.com",
				repositoryId: undefined as string | undefined,
				ref: { url: GITHUB },
			},
		]),
		linkFromUser: vi.fn(async (): Promise<{ headSha?: string; stale?: boolean }> => ({})),
	};
	const dispatch = {
		withAdmission: vi.fn(async (_id: string, work: () => Promise<unknown>) =>
			work(),
		),
	};
	const service = new GitActionsService(
		prisma as never,
		credentials as never,
		prs as never,
		dispatch as never,
	);
	return { service, prisma, credentials, prs, dispatch };
}

const cred = (key: string) => ({ key });
const BUSY =
	"A turn or another action is running. Wait for it to finish or stop the turn.";

beforeEach(() => {
	hoisted.gitPreview.mockReset().mockResolvedValue({
		files: [],
		revision: "r1",
		branch: "feat",
		message: "",
		head: "",
	});
	hoisted.localGit.mockReset().mockImplementation(defaultGit);
	hoisted.createBranch.mockReset().mockResolvedValue(undefined);
	hoisted.publishRepository.mockReset().mockResolvedValue("https://github.com/alice/new");
	hoisted.originOf.mockReset().mockResolvedValue("");
	hoisted.pushHead.mockReset().mockResolvedValue(undefined);
	hoisted.openRequest
		.mockReset()
		.mockResolvedValue({ link: PR, created: true, applyLabels: vi.fn(async () => undefined) });
});

describe("GitActionsService.execute: a user action during a turn", () => {
	it.each(["pending", "running"])(
		"refuses with the busy message while the thread is %s and never reaches the host",
		async (status) => {
			const h = harness({ status });
			expect(await h.service.execute(ID, PUSH)).toEqual({
				error: true,
				message: BUSY,
			});
			expect(h.prisma.job.count).not.toHaveBeenCalled();
			expect(h.credentials.checkAccess).not.toHaveBeenCalled();
			expect(hoisted.pushHead).not.toHaveBeenCalled();
		},
	);

	it("refuses while a pending or running job of an idle thread exists", async () => {
		const h = harness({ status: "idle", jobs: 1 });
		expect(await h.service.execute(ID, PUSH)).toEqual({
			error: true,
			message: BUSY,
		});
		expect(h.prisma.job.count).toHaveBeenCalledWith({
			where: {
				threadId: ID,
				status: { in: ["pending", "running"] },
			},
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});
});

describe("GitActionsService.supported", () => {
	it("is false when no repository has a GitHub, GitLab or Bitbucket remote", async () => {
		const h = harness({ url: "https://example.com/acme/shop.git" });
		expect(await h.service.supported(ID)).toBe(false);
	});

	it("is false for a thread with no repositories", async () => {
		expect(await harness({ repos: [] }).service.supported(ID)).toBe(false);
	});

	it("is true when a repository's remote is on GitHub", async () => {
		expect(await harness().service.supported(ID)).toBe(true);
	});

	it("uses the supplied repositories when the thread has no stored workspace", async () => {
		const h = harness({ noWorkspace: true });
		expect(await h.service.supported(ID, [repo(GITHUB)] as never)).toBe(true);
		expect(
			await h.service.supported(ID, [repo("https://example.com/acme/shop.git")] as never),
		).toBe(false);
	});

	it("prefers the supplied repositories over the stored workspace", async () => {
		const h = harness();
		expect(
			await h.service.supported(ID, [repo("https://example.com/acme/shop.git")] as never),
		).toBe(false);
	});

	it("push on an unsupported remote asks for a GitHub, GitLab or Bitbucket remote and pushes nothing", async () => {
		const h = harness({ url: "https://example.com/acme/shop.git" });
		expect(await h.service.execute(ID, PUSH)).toEqual({
			error: true,
			message: "Add a GitHub, GitLab or Bitbucket remote first.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});
});

describe("GitActionsService.execute: credential fallback", () => {
	it("retries the push with the next credential after the first is denied write", async () => {
		const h = harness();
		const excludedAtCall: string[][] = [];
		h.credentials.checkAccess.mockImplementation(
			async (_ref, _refresh, _purpose, excluded: Set<string>) => {
				excludedAtCall.push([...excluded]);
				return excluded.has("a")
					? { credential: cred("b"), access: { ...ready, account: "bob" } }
					: { credential: cred("a"), access: ready };
			},
		);
		hoisted.pushHead
			.mockRejectedValueOnce(new WriteDenied())
			.mockResolvedValueOnce(undefined);

		expect(await h.service.execute(ID, PUSH)).toEqual({
			message: "Pushed feat. ",
		});
		expect(hoisted.pushHead.mock.calls.map((c) => c[4])).toEqual([
			cred("a"),
			cred("b"),
		]);
		expect(excludedAtCall).toEqual([[], ["a"]]);
	});

	it("reports the denied account when every credential lacks write access", async () => {
		const h = harness();
		h.credentials.checkAccess
			.mockResolvedValueOnce({ credential: cred("a"), access: ready })
			.mockResolvedValueOnce({
				credential: cred("b"),
				access: { ...ready, account: "bob" },
			})
			.mockResolvedValueOnce({
				credential: cred("c"),
				access: { state: "denied" },
			});
		hoisted.pushHead.mockRejectedValue(new WriteDenied());

		expect(await h.service.execute(ID, PUSH)).toEqual({
			error: true,
			message: "bob needs write access. Update the token in Git hosts and retry.",
		});
		expect(hoisted.pushHead).toHaveBeenCalledTimes(2);
	});
});

describe("GitActionsService.execute: createPr retry after the push", () => {
	const access = { credential: cred("a"), access: ready };

	it("keeps the pushed branch when linking fails, then a retry links the same request as opened here", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue(access);
		h.prs.linkFromUser
			.mockRejectedValueOnce(new GitActionError("link failed"))
			.mockResolvedValueOnce({});

		expect(await h.service.execute(ID, CREATE_PR)).toEqual({
			error: true,
			message: "Opened " + PR + ". Retry to link it. alice: link failed",
		});
		expect(h.prs.linkFromUser).toHaveBeenLastCalledWith(ID, PR, "user",expect.objectContaining({host:"github.com",openedHere:true}));

		const applyLabels = vi.fn(async () => undefined);
		hoisted.openRequest.mockResolvedValue({ link: PR, created: false, applyLabels });
		expect(await h.service.execute(ID, CREATE_PR)).toEqual({
			message: "Opened " + PR,
			url: PR,
		});
		expect(hoisted.pushHead).toHaveBeenCalledTimes(2);
		expect(hoisted.pushHead.mock.calls.map((c) => c.slice(0, 4))).toEqual([
			["C:/work/repo", GITHUB, "feat", "abc123"],
			["C:/work/repo", GITHUB, "feat", "abc123"],
		]);
		expect(hoisted.openRequest.mock.calls).toEqual([
			[GITHUB, CREATE_PR, cred("a"),undefined],
			[GITHUB, CREATE_PR, cred("a"),undefined],
		]);
		expect(h.prs.linkFromUser.mock.calls).toEqual([
			[ID, PR, "user",expect.objectContaining({host:"github.com",openedHere:true})],
			[ID, PR, "user",expect.objectContaining({host:"github.com",openedHere:true})],
		]);
		expect(applyLabels).toHaveBeenCalledTimes(1);
	});

	const retried = async (failFirst: "create" | "link", retryBase: string) => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue(access);
		const found = { link: PR, created: false, applyLabels: vi.fn(async () => undefined) };
		if (failFirst === "create") {
			hoisted.openRequest
				.mockRejectedValueOnce(new CreateUnconfirmed("not confirmed"))
				.mockResolvedValue(found);
		} else {
			hoisted.openRequest
				.mockResolvedValueOnce({ ...found, created: true })
				.mockResolvedValue(found);
			h.prs.linkFromUser.mockRejectedValueOnce(new GitActionError("link failed"));
		}
		const first = await h.service.execute(ID, CREATE_PR);
		h.prs.linkFromUser.mockClear();
		hoisted.openRequest.mockClear();
		await h.service.execute(ID, { ...CREATE_PR, base: retryBase });
		return {
			first,
			opened: hoisted.openRequest.mock.calls.map((c) => c[1].base),
			linked: h.prs.linkFromUser.mock.calls,
		};
	};

	it.each([
		["an unconfirmed create", "the same", "create", "main", true],
		["an unconfirmed create", "a different", "create", "release", false],
		["a failed link", "the same", "link", "main", true],
		["a failed link", "a different", "link", "release", false],
	] as const)(
		"after %s, a retry on %s base branch records openedHere from it",
		async (_first, _which, failFirst, base, openedHere) => {
			expect(await retried(failFirst, base)).toEqual({
				first: {
					error: true,
					message:
						failFirst === "create"
							? "Pushed feat. Request not confirmed. alice: not confirmed"
							: "Opened " + PR + ". Retry to link it. alice: link failed",
				},
				opened: [base],
				linked: [[ID, PR, "user", expect.objectContaining({ host: "github.com", openedHere })]],
			});
		},
	);

	it.each(["a created request", "an unconfirmed create's found request"])(
		"does not record openedHere for another request found after linking %s failed",
		async (which) => {
			const h = harness();
			h.credentials.checkAccess.mockResolvedValue(access);
			const applyLabels = vi.fn(async () => undefined);
			const other = "https://github.com/acme/shop/pull/99";
			const unconfirmed = which !== "a created request";
			if (unconfirmed)
				hoisted.openRequest.mockRejectedValueOnce(new CreateUnconfirmed("not confirmed"));
			hoisted.openRequest
				.mockResolvedValueOnce({ link: PR, created: !unconfirmed, applyLabels })
				.mockResolvedValue({ link: other, created: false, applyLabels });
			h.prs.linkFromUser.mockRejectedValueOnce(new GitActionError("link failed"));

			if (unconfirmed) await h.service.execute(ID, CREATE_PR);
			expect(await h.service.execute(ID, CREATE_PR)).toEqual({
				error: true,
				message: "Opened " + PR + ". Retry to link it. alice: link failed",
			});
			await h.service.execute(ID, CREATE_PR);
			expect(h.prs.linkFromUser.mock.calls).toEqual([
				[ID, PR, "user", expect.objectContaining({ openedHere: true })],
				[ID, other, "user", expect.objectContaining({ openedHere: false })],
			]);
		},
	);

	it("stores openedHere on the request the thread opened, and not on another one a retry finds", async () => {
		const other = "https://github.com/acme/shop/pull/99";
		const applyLabels = vi.fn(async () => undefined);
		const storedAfter = async (found: string) => {
			const h = harness();
			h.credentials.checkAccess.mockResolvedValue(access);
			const db = fakeDb({
				threadRuns: [{ id: ID, repositoryId: null, workspace: null }],
				settings: [{ key: "threads.context", value: JSON.stringify({ prStatus: false }) }],
				repositories: [],
			});
			const byUrl = db.pullRequest.findUnique;
			(db.pullRequest as any).findUnique = async ({ where }: any) =>
				where.id ? (db.prs.find((p) => p.id === where.id) ?? null) : byUrl({ where });
			// The first link is cut off while its event is written.
			const appendEvents = vi.fn(async () => ({ inserted: 1, duplicates: 0 }));
			appendEvents.mockRejectedValueOnce(new GitActionError("interrupted"));
			(db as any).threadEvent = { findFirst: async () => null };
			const real = new PullRequestsService(
				db as never,
				{} as never,
				{ onEventsAppended: vi.fn(), lastEventSeq: async () => 0, appendEvents } as never,
			);
			h.prs.linkFromUser.mockImplementation(real.linkFromUser.bind(real) as never);
			hoisted.openRequest
				.mockReset()
				.mockResolvedValueOnce({ link: PR, created: true, applyLabels })
				.mockResolvedValueOnce({ link: found, created: false, applyLabels });

			expect(await h.service.execute(ID, CREATE_PR)).toEqual({
				error: true,
				message: "Opened " + PR + ". Retry to link it. alice: interrupted",
			});
			expect(await h.service.execute(ID, CREATE_PR)).toEqual({ message: "Opened " + found, url: found });
			return db.prs.map((p) => [p.url, JSON.parse(String(p.detail ?? "{}")).openedHere]);
		};

		expect(await storedAfter(PR)).toEqual([[PR, true]]);
		expect(await storedAfter(other)).toEqual([
			[PR, undefined],
			[other, undefined],
		]);
	});

	it("names an SSH remote's own port in the destination a person confirms", async () => {
		const h = harness({ url: "ssh://git@github.example.com:2223/acme/shop.git" });
		const { preview } = await h.service.execute(ID, { action: "preview" } as never);
		expect(preview?.destination).toBe("github.example.com:2223/acme/shop");
	});

	it("does not fall back to another credential once the request is linked and labels are denied", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue(access);
		hoisted.openRequest.mockResolvedValue({
			link: PR,
			created: true,
			applyLabels: vi.fn(async () => {
				throw new WriteDenied();
			}),
		});

		expect(await h.service.execute(ID, CREATE_PR)).toEqual({
			error: true,
			message:
				"Linked " +
				PR +
				". Retry to add labels. alice: Could not finish. Check access and retry.",
		});
		expect(h.credentials.checkAccess).toHaveBeenCalledTimes(1);
		expect(hoisted.pushHead).toHaveBeenCalledTimes(1);
	});
});

describe("GitActionsService.execute: agent createPr", () => {
	const access = { credential: cred("a"), access: ready };
	const APPROVED = { ...CREATE_PR, expectedHead: "abc123" } as GitCommand;
	const git = (branch: string, head: string) => async (_cwd: string, args: string[]) =>
		args[0] === "branch" ? `${branch}\n` : `${head}\n`;

	it.each([
		["a new commit", git("feat", "def456")],
		["another branch", git("other", "abc123")],
	])("%s made while the account is looked up stops an approved request before the push", async (_what, after) => {
		const h = harness({ status: "running" });
		h.credentials.checkAccess.mockImplementation(async () => {
			hoisted.localGit.mockImplementation(after);
			return access;
		});
		expect(await h.service.execute(ID, APPROVED, undefined, "approved")).toEqual({
			error: true,
			message: "The branch changed after the user was asked.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
		expect(hoisted.openRequest).not.toHaveBeenCalled();
	});

	it.each([
		["another commit", { headSha: "def4567890" }, " Its newest commit there is def4567, not the abc123 just pushed."],
		["the pushed commit", { headSha: "abc123" }, ""],
		["nothing it could read now", { headSha: "def4567890", stale: true }, ""],
	])("says so when the opened request's newest commit is %s", async (_what, linked, says) => {
		const h = harness({ status: "running" });
		h.credentials.checkAccess.mockResolvedValue(access);
		h.prs.linkFromUser.mockResolvedValue(linked);
		expect(await h.service.execute(ID, APPROVED, undefined, "approved")).toEqual({ message: `Opened ${PR}${says}`, url: PR });
	});

	it("at Auto an unpublished commit neither pushes nor opens a request", async () => {
		const h = harness({ status: "running" });
		h.credentials.checkAccess.mockResolvedValue(access);
		hoisted.fetchBranch.mockResolvedValueOnce("def456");
		expect(await h.service.execute(ID, CREATE_PR, undefined, "agent")).toEqual({
			error: true,
			message: "Push the current commit with permission before opening a pull request.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
		expect(hoisted.openRequest).not.toHaveBeenCalled();
	});

	it("opens and links the request while the agent turn is running", async () => {
		hoisted.fetchBranch.mockResolvedValueOnce("abc123");
		const h = harness({ status: "running" });
		h.credentials.checkAccess.mockResolvedValue(access);
		expect(await h.service.execute(ID, CREATE_PR, undefined, "agent")).toEqual({
			message: "Opened " + PR,
			url: PR,
		});
		expect(h.prs.linkFromUser).toHaveBeenCalledWith(ID, PR, "agent",expect.objectContaining({host:"github.com",openedHere:true}));
	});

	it.each(["idle", "failed"])(
		"refuses once the turn ended (%s) and never reaches the host",
		async (status) => {
			const h = harness({ status });
			expect(await h.service.execute(ID, CREATE_PR, undefined, "agent")).toEqual({
				error: true,
				message: "This turn ended.",
			});
			expect(h.credentials.checkAccess).not.toHaveBeenCalled();
			expect(hoisted.pushHead).not.toHaveBeenCalled();
		},
	);

	it("refuses any agent action other than createPr, even while running", async () => {
		const h = harness({ status: "running" });
		expect(await h.service.execute(ID, PUSH, undefined, "agent")).toEqual({
			error: true,
			message: "This turn ended.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});
});

describe("GitActionsService: an agent's pull request the user was asked about", () => {
	const DESTINATION = "github.com/acme/shop";
	const APPROVED: GitCommand = { ...CREATE_PR, expectedHead: "abc123", expectedDestination: DESTINATION };
	const input = { title: "Fix pool", body: "", base: "main", head: "feat", labels: [] };

	const action = { kind: "open_pr", host: "github", title: "Fix pool" };
	it("toOpen names the commit and the repository it would push to", async () => {
		expect(await harness().service.toOpen(ID, input)).toEqual({ pins: { commit: "abc123", destination: DESTINATION }, action });
	});

	it("toOpen on GitLab names the project and its host", async () => {
		expect(await harness({ url: "git@gitlab.com:acme/team/shop.git" }).service.toOpen(ID, input)).toEqual({
			pins: { commit: "abc123", destination: "gitlab.com/acme/team/shop" },
			action: { ...action, host: "gitlab" },
		});
	});

	it.each([
		["another branch is checked out", {}, { head: "other" }, "The checked-out branch changed. Review it again."],
		["the base is the same branch", {}, { base: "feat" }, "Choose a different base branch."],
		["there is no remote it can open on", { url: "https://example.org/acme/shop.git" }, {}, "Add a GitHub, GitLab or Bitbucket remote first."],
		["the thread has no worktree", { noWorkspace: true }, {}, "This thread has no Git worktree. Open a project thread."],
		["two repositories and no name", { repos: [repo(GITHUB), { ...repo(GITHUB), name: "two", dir: "C:/work/two" }] }, {}, "Choose the repository by name."],
	])("toOpen says why nobody should be asked: %s", async (_why, opts, over, message) => {
		expect(await harness(opts).service.toOpen(ID, { ...input, ...over })).toEqual({ message });
	});

	it("toOpen says so when git fails", async () => {
		hoisted.localGit.mockRejectedValue(new Error("fatal: bad object"));
		expect(await harness().service.toOpen(ID, input)).toEqual({
			message: "Could not complete the action. Check the worktree and retry.",
		});
	});

	it.each(["running", "idle", "completed"])("once allowed it opens with the thread %s, linked as the agent's", async (status) => {
		const h = harness({ status });
		h.credentials.checkAccess.mockResolvedValue({ credential: cred("a"), access: ready });
		expect(await h.service.execute(ID, APPROVED, undefined, "approved")).toEqual({ message: "Opened " + PR, url: PR });
		expect(h.prs.linkFromUser).toHaveBeenCalledWith(ID, PR, "agent", expect.objectContaining({ openedHere: true }));
	});

	it.each([
		["the branch has a newer commit", { ...APPROVED, expectedHead: "old999" }, {}, "The branch changed after the user was asked."],
		["the remote changed", { ...APPROVED, expectedDestination: "github.com/acme/other" }, {}, "The repository's remote changed after the user was asked."],
		["the next turn is about to start", APPROVED, { status: "pending" }, BUSY],
		["a job waits for the ended thread", APPROVED, { status: "idle", jobs: 1 }, BUSY],
	] as [string, GitCommand, Parameters<typeof harness>[0], string][])("once allowed it still pushes nothing when %s", async (_when, command, opts, message) => {
		const h = harness(opts);
		h.credentials.checkAccess.mockResolvedValue({ credential: cred("a"), access: ready });
		expect(await h.service.execute(ID, command, undefined, "approved")).toEqual({ error: true, message });
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});

	it("an allowed pull request allows no other Git action", async () => {
		const h = harness();
		expect(await h.service.execute(ID, PUSH, undefined, "approved")).toEqual({ error: true, message: "This turn ended." });
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});
});

describe("GitActionsService.execute: guards before the host", () => {
	it("refuses a stale expectedHead and pushes nothing", async () => {
		const h = harness();
		expect(await h.service.execute(ID, { ...PUSH, expectedHead: "old999" })).toEqual({
			error: true,
			message:
				"The branch tip changed. Close this dialog and review the new commits.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});

	it("accepts an expectedHead equal to the tip", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue({ credential: cred("a"), access: ready });
		expect(await h.service.execute(ID, { ...PUSH, expectedHead: "abc123" })).toEqual({
			message: "Pushed feat. ",
		});
	});

	it.each([
		["push", { ...PUSH, head: "other" }],
		["createPr", { ...CREATE_PR, head: "other" }],
	] as [string, GitCommand][])(
		"refuses %s when the command head is not the checked-out branch",
		async (_name, command) => {
			const h = harness();
			expect(await h.service.execute(ID, command)).toEqual({
				error: true,
				message: "The checked-out branch changed. Review it again.",
			});
			expect(h.credentials.checkAccess).not.toHaveBeenCalled();
			expect(hoisted.pushHead).not.toHaveBeenCalled();
			expect(hoisted.openRequest).not.toHaveBeenCalled();
		},
	);

	it("refuses a stale expectedDestination before any push", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue({ credential: cred("a"), access: ready });
		const result = await h.service.execute(ID, {
			...PUSH,
			expectedDestination: "github.com/acme/other",
 });
 expect(result).toEqual({ error:true,message:"The destination changed. Close this dialog and review the repository again." });
		expect(hoisted.pushHead).not.toHaveBeenCalled();
		expect(hoisted.openRequest).not.toHaveBeenCalled();
	});

	it("refuses createPr whose base equals the head", async () => {
		const h = harness();
		expect(await h.service.execute(ID, { ...CREATE_PR, base: "feat" })).toEqual({
			error: true,
			message: "Choose a different base branch.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});

	it("reports a repository the host list no longer knows", async () => {
		const h = harness();
		h.prs.remotes.mockResolvedValue([]);
		expect(await h.service.execute(ID, PUSH)).toEqual({
			error: true,
			message: "Repository missing, renamed or inaccessible. Check its URL and account.",
		});
	});
});

describe("GitActionsService.execute: access states", () => {
	it("explains a denied repository with the missing-repository message", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue({
			credential: cred("a"),
			access: { state: "denied" },
		});
		expect(await h.service.execute(ID, PUSH)).toEqual({
			error: true,
			message: "Repository missing, renamed or inaccessible. Check its URL and account.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});

	it("relays the fix of a not-ready access", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue({
			credential: cred("a"),
			access: { state: "expired", fix: "Sign in again." },
		});
		expect(await h.service.execute(ID, PUSH)).toEqual({
			error: true,
			message: "Sign in again.",
		});
	});

	it("refuses a read-only credential with the write-access prompt", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue({
			credential: cred("a"),
			access: { ...ready, canPush: false },
		});
		expect(await h.service.execute(ID, PUSH)).toEqual({
			error: true,
			message: "Sign in with write access in Git hosts.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});

	it("refuses createPr when the account cannot open requests but allows push", async () => {
		const noPr = { credential: cred("a"), access: { ...ready, canOpenPr: false } };
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue(noPr);
		expect(await h.service.execute(ID, CREATE_PR)).toEqual({
			error: true,
			message: "Sign in with write access in Git hosts.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
		expect(await h.service.execute(ID, PUSH)).toEqual({ message: "Pushed feat. " });
	});
});

describe("GitActionsService.execute: branch", () => {
	const ok = { credential: cred("a"), access: ready };

	it("creates the branch and stops without pushing", async () => {
		const h = harness();
		expect(
			await h.service.execute(ID, { action: "branch", branch: "topic", push: false }),
		).toEqual({ message: "On branch topic." });
		expect(hoisted.createBranch).toHaveBeenCalledWith("C:/work/repo", "topic");
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});

	it("creates the branch and pushes it with the created-branch prefix", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue(ok);
		expect(
			await h.service.execute(ID, { action: "branch", branch: "topic", push: true }),
		).toEqual({ message: "Pushed topic. " });
		expect(hoisted.createBranch).toHaveBeenCalledWith("C:/work/repo", "topic");
		expect(hoisted.pushHead).toHaveBeenCalledWith(
			"C:/work/repo",
			GITHUB,
			"topic",
			"abc123",
			cred("a"),undefined,
		);
	});

	it("keeps the created-branch note when the push is refused", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue({
			credential: cred("a"),
			access: { ...ready, canPush: false },
		});
		expect(
			await h.service.execute(ID, { action: "branch", branch: "topic", push: true }),
		).toEqual({
			error: true,
			message: "Created topic. Sign in with write access in Git hosts.",
		});
	});

	it("does not recreate the branch that is already checked out", async () => {
		const h = harness();
		expect(
			await h.service.execute(ID, { action: "branch", branch: "feat", push: false }),
		).toEqual({ message: "On branch feat." });
		expect(hoisted.createBranch).not.toHaveBeenCalled();
	});
});

describe("GitActionsService.execute: publish", () => {
	const PUBLISH: GitCommand = {
		action: "publish",
		host: "github.com",
		account: "alice",
		name: "new",
		private: true,
		head: "feat",
	};
	const NO_REMOTE = (_cwd: string, args: string[]) =>
		Promise.resolve(args[0] === "branch" ? "feat\n" : args[0] === "remote" ? "" : "abc123\n");
	const local = () => harness({ repos: [{ ...repo(""), sourceKind: "folder" as const }] });
	const ok = { credential: cred("a"), access: ready };

	it("refuses when the head is not the checked-out branch", async () => {
		const h = local();
		expect(await h.service.execute(ID, { ...PUBLISH, head: "other" })).toEqual({
			error: true,
			message: "Create or review the current branch first.",
		});
		expect(h.credentials.checkAccess).not.toHaveBeenCalled();
	});

	it("refuses when the signed-in account differs from the reviewed one", async () => {
		const h = local();
		hoisted.localGit.mockImplementation(NO_REMOTE);
		h.credentials.checkAccess.mockResolvedValue({
			credential: cred("a"),
			access: { ...ready, account: "mallory" },
		});
		expect(await h.service.execute(ID, PUBLISH)).toEqual({
			error: true,
			message: "Account changed. Review Git hosts and retry.",
		});
		expect(hoisted.publishRepository).not.toHaveBeenCalled();
	});

	it("refuses when origin is known from the checkout", async () => {
		const h = local();
		hoisted.localGit.mockImplementation(NO_REMOTE);
		hoisted.originOf.mockResolvedValue(GITHUB);
		h.credentials.checkAccess.mockResolvedValue(ok);
		expect(await h.service.execute(ID, PUBLISH)).toEqual({
			error: true,
			message: "A remote already exists. Check it and use Push.",
		});
		expect(hoisted.publishRepository).not.toHaveBeenCalled();
	});

	it("refuses when any git remote is configured", async () => {
		const h = local();
		h.credentials.checkAccess.mockResolvedValue(ok);
		expect(await h.service.execute(ID, PUBLISH)).toEqual({
			error: true,
			message: "A remote already exists. Check it and use Push.",
		});
		expect(hoisted.publishRepository).not.toHaveBeenCalled();
	});

	it("creates a private repository, adds origin, forgets cached remotes and pushes", async () => {
		const h = local();
		const forgetRemotes = vi.fn();
		(h.prs as Record<string, unknown>).forgetRemotes = forgetRemotes;
		hoisted.localGit.mockImplementation(NO_REMOTE);
		h.credentials.checkAccess.mockResolvedValue(ok);
		expect(await h.service.execute(ID, PUBLISH)).toEqual({
			message: "Published alice/new.",
		});
		expect(hoisted.publishRepository).toHaveBeenCalledWith(
			"github.com",
			"alice",
			"new",
			true,
			cred("a"),
		);
		expect(hoisted.localGit).toHaveBeenCalledWith("C:/work/repo", [
			"remote",
			"add",
			"origin",
			"https://github.com/alice/new",
		]);
		expect(forgetRemotes).toHaveBeenCalledTimes(1);
		expect(hoisted.pushHead).toHaveBeenCalledWith(
			"C:/work/repo",
			"https://github.com/alice/new",
			"feat",
			"abc123",
			cred("a"),
		);
	});

	it("passes private=false through for a public repository", async () => {
		const h = local();
		(h.prs as Record<string, unknown>).forgetRemotes = vi.fn();
		hoisted.localGit.mockImplementation(NO_REMOTE);
		h.credentials.checkAccess.mockResolvedValue(ok);
		await h.service.execute(ID, { ...PUBLISH, private: false });
		expect(hoisted.publishRepository.mock.calls[0]?.[3]).toBe(false);
	});

	it("reports the created repository when the push fails after origin was added", async () => {
		const h = local();
		(h.prs as Record<string, unknown>).forgetRemotes = vi.fn();
		hoisted.localGit.mockImplementation(NO_REMOTE);
		h.credentials.checkAccess.mockResolvedValue(ok);
		hoisted.pushHead.mockRejectedValue(new GitActionError("push failed"));
		expect(await h.service.execute(ID, PUBLISH)).toEqual({
			error: true,
			message:
				"Created https://github.com/alice/new and added origin. Use Push to finish.",
		});
	});

	it("tells the user to allow repository creation when creation itself fails", async () => {
		const h = local();
		hoisted.localGit.mockImplementation(NO_REMOTE);
		h.credentials.checkAccess.mockResolvedValue(ok);
		hoisted.publishRepository.mockRejectedValue(new Error("boom"));
		expect(await h.service.execute(ID, PUBLISH)).toEqual({
			error: true,
			message:
				"Check alice for a new repository and allow repository creation before retrying.",
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});
});

describe("GitActionsService.execute: write lookup", () => {
	const REPO = repo(GITHUB);
	it("looks the remote up with the exact workspace repo and the thread's repositoryId", async () => {
		const h = harness({ repositoryId: "p2" });
		h.credentials.checkAccess.mockResolvedValue({ credential: cred("a"), access: ready });
		await h.service.execute(ID, PUSH);
		expect(h.prs.remotes).toHaveBeenCalledTimes(1);
		expect(h.prs.remotes).toHaveBeenCalledWith(REPO, "p2");
	});

	it("passes an undefined repositoryId for a thread without a project", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue({ credential: cred("a"), access: ready });
		await h.service.execute(ID, PUSH);
		expect(h.prs.remotes).toHaveBeenCalledWith(REPO, undefined);
	});


});

describe("GitActionsService.execute: stopped during the push", () => {
	it("opens no request when the signal aborts while the push runs", async () => {
		const h = harness({ status: "running", accessLevel: "full-access" });
		h.credentials.checkAccess.mockResolvedValue({ credential: cred("a"), access: ready });
		const stop = new AbortController();
		hoisted.pushHead.mockImplementation(async () => {
			stop.abort();
		});
		const result = await h.service.execute(
			ID,
			CREATE_PR,
			undefined,
			"agent",
			stop.signal,
		);
		expect(result).toEqual({ error:true,message:"Pushed feat. This turn ended." });
		expect(hoisted.pushHead).toHaveBeenCalledTimes(1);
		expect(hoisted.openRequest).not.toHaveBeenCalled();
		expect(h.prs.linkFromUser).not.toHaveBeenCalled();
	});
});

describe("GitActionsService.execute: createPr preview in a service thread", () => {
	// The thread has no repositoryId; the matched remote's project draft override (false) beats the app's true.
	it("reports the matched remote's project prDraft, not the app default", async () => {
		const h = harness();
		h.prs.remotes.mockResolvedValue([
			{
				repo: "acme/shop",
				host: "github.com",
				repositoryId: "proj-a",
				ref: { url: GITHUB },
			},
		]);
		(h.prisma as Record<string, unknown>).setting = {
			findUnique: vi.fn(async () => ({
				value: JSON.stringify({
					prDraft: true,
					prProjects: { "proj-a": { prDraft: false } },
				}),
			})),
		};
		const got = await h.service.execute(ID, { action: "preview", createPr: true });
		expect(got.preview?.prDraft).toBe(false);
	});
});
