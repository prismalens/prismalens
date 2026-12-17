// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitCommand } from "@prismalens/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitActionsService } from "./git-actions.service.js";
import { GitActionError, WriteDenied } from "./git-host-write.js";

const hoisted = vi.hoisted(() => ({
	pushHead: vi.fn(),
	openRequest: vi.fn(),
}));

vi.mock("./git-host-write.js", async (orig) => ({
	...(await orig<typeof import("./git-host-write.js")>()),
	pushHead: hoisted.pushHead,
	openRequest: hoisted.openRequest,
}));
vi.mock("./git-local.js", async (orig) => ({
	...(await orig<typeof import("./git-local.js")>()),
	localGit: vi.fn(async (_cwd: string, args: string[]) =>
		args[0] === "branch" ? "feat\n" : "abc123\n",
	),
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
	services: [],
});
const GITHUB = "https://github.com/acme/shop.git";
const ready = { state: "ready", canPush: true, canOpenPr: true, account: "alice" };

function harness(
	opts: { status?: string; url?: string; jobs?: number; repos?: unknown[] } = {},
) {
	const repos = opts.repos ?? [repo(opts.url ?? GITHUB)];
	const prisma = {
		investigation: {
			findUnique: vi.fn(async () => ({
				status: opts.status ?? "idle",
				workspace: JSON.stringify({ layout: "single", cwd: "C:/work", repos }),
			})),
		},
		job: { count: vi.fn(async () => opts.jobs ?? 0) },
	};
	const credentials = { checkAccess: vi.fn() };
	const prs = {
		remotes: vi.fn(async () => [
			{ repo: "acme/shop", host: "github.com", ref: { url: GITHUB } },
		]),
		linkFromUser: vi.fn(async () => undefined),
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
	hoisted.pushHead.mockReset().mockResolvedValue(undefined);
	hoisted.openRequest
		.mockReset()
		.mockResolvedValue({ link: PR, applyLabels: vi.fn(async () => undefined) });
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
				investigationId: ID,
				status: { in: ["pending", "running"] },
			},
		});
		expect(hoisted.pushHead).not.toHaveBeenCalled();
	});
});

describe("GitActionsService.supported", () => {
	it("is false when no repository has a GitHub or GitLab remote", async () => {
		const h = harness({ url: "https://example.com/acme/shop.git" });
		expect(await h.service.supported(ID)).toBe(false);
	});

	it("is false for a thread with no repositories", async () => {
		expect(await harness({ repos: [] }).service.supported(ID)).toBe(false);
	});

	it("is true when a repository's remote is on GitHub", async () => {
		expect(await harness().service.supported(ID)).toBe(true);
	});

	it("push on an unsupported remote asks for a GitHub or GitLab remote and pushes nothing", async () => {
		const h = harness({ url: "https://example.com/acme/shop.git" });
		expect(await h.service.execute(ID, PUSH)).toEqual({
			error: true,
			message: "Add a GitHub or GitLab remote first.",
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

	it("keeps the pushed branch when linking fails, then a retry links the same request", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue(access);
		h.prs.linkFromUser
			.mockRejectedValueOnce(new GitActionError("link failed"))
			.mockResolvedValueOnce(undefined);

		expect(await h.service.execute(ID, CREATE_PR)).toEqual({
			error: true,
			message: "Opened " + PR + ". Retry to link it. alice: link failed",
		});
		expect(h.prs.linkFromUser).toHaveBeenLastCalledWith(ID, PR, "user");

		const applyLabels = vi.fn(async () => undefined);
		hoisted.openRequest.mockResolvedValue({ link: PR, applyLabels });
		expect(await h.service.execute(ID, CREATE_PR)).toEqual({
			message: "Linked " + PR,
			url: PR,
		});
		expect(hoisted.pushHead).toHaveBeenCalledTimes(2);
		expect(hoisted.openRequest).toHaveBeenCalledTimes(2);
		expect(h.prs.linkFromUser).toHaveBeenCalledTimes(2);
		expect(applyLabels).toHaveBeenCalledTimes(1);
	});

	it("does not fall back to another credential once the request is linked and labels are denied", async () => {
		const h = harness();
		h.credentials.checkAccess.mockResolvedValue(access);
		hoisted.openRequest.mockResolvedValue({
			link: PR,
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
