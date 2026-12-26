// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	PullRequest,
	RunWorkspace,
	ThreadContext,
} from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendFeedbackTo } from "@/lib/feedback";
import type { DetailsCtx } from "./details.actions";
import { useDetailsCard } from "./use-details-card";

const h = vi.hoisted(() => ({ open: vi.fn(), toast: vi.fn() }));

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: { runWorkspaces: { openInEditor: { call: h.open } } },
}));
vi.mock("./DetailsActions", () => ({
	DetailsActions: ({ ctx }: { ctx: DetailsCtx }) => (
		<div>
			<span data-testid="facts">
				{Object.entries(ctx.facts.is ?? {})
					.filter(([, on]) => on)
					.map(([k]) => k)
					.sort()
					.join(",")}
			</span>
			<button
				type="button"
				data-testid="commit"
				onClick={() => ctx.gitDialog?.("commit")}
			>
				Commit
			</button>
		</div>
	),
	DetailsFolder: () => null,
}));
vi.mock("./GitDialog", () => ({
	GitDialog: (p: { repository: string; action: string }) => (
		<div data-testid="dialog">
			{p.action}:{p.repository}
		</div>
	),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Repo = ThreadContext["workspace"] extends infer W
	? W extends { repos: (infer R)[] }
		? R
		: never
	: never;

const repo = (over: Partial<Repo> & { name: string }): Repo =>
	({
		branch: null,
		head: "aaa",
		additions: 0,
		deletions: 0,
		ahead: null,
		behind: null,
		tip: "aaa",
		detached: true,
		pushable: true,
		...over,
	}) as Repo;

const contextOf = (repos: Repo[]) =>
	({
		threadId: "t1",
		machine: { isHost: true, isOwner: true, os: "linux" },
		git: null,
		pullRequests: [],
		workspace: {
			layout: "multi",
			cwd: "/w",
			repos,
			kept: [],
			suggestedBranch: "prismalens/fix-111111",
		},
	}) as unknown as ThreadContext;

function Harness({
	context,
	out,
}: {
	context: ThreadContext;
	out: { current: ReturnType<typeof useDetailsCard> };
}) {
	out.current = useDetailsCard({
		threadId: "t1",
		context,
		workspace: null,
		pulls: undefined,
		terminal: false,
		openPr: vi.fn(),
		openTerminal: vi.fn(),
	});
	return null;
}

async function mount(context: ThreadContext) {
	const out = {
		current: undefined as unknown as ReturnType<typeof useDetailsCard>,
	};
	const root = createRoot(document.createElement("div"));
	await act(async () => {
		root.render(<Harness context={context} out={out} />);
	});
	return out;
}

beforeEach(() => {
	h.open.mockReset();
	h.toast.mockReset();
});

beforeEach(() =>
	sendFeedbackTo(({ onOpenChange: _, ...t }) => {
		h.toast(t);
		return { id: "t", dismiss: () => {}, update: () => {} };
	}),
);

describe("useDetailsCard open failures (#1176)", () => {
	it("names a missing editor, not the host, when the server answers not found", async () => {
		h.open.mockRejectedValue({
			code: "NOT_FOUND",
			message: "vscode is not installed",
		});
		const out = await mount(contextOf([repo({ name: "api" })]));
		await act(async () => {
			out.current.ctx.opener?.open("vscode");
		});
		await vi.waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith(
				expect.objectContaining({
					title: "The folder did not open",
					description: expect.stringContaining("vscode is not installed"),
				}),
			),
		);
	});

	it("shows the failure, not the host-only message, when the request itself fails", async () => {
		h.open.mockRejectedValue(new TypeError("Failed to fetch"));
		const out = await mount(contextOf([repo({ name: "api" })]));
		await act(async () => {
			out.current.ctx.opener?.open("vscode");
		});
		await vi.waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith(
				expect.objectContaining({
					title: "The folder did not open",
					description: expect.stringContaining("did not answer"),
				}),
			),
		);
	});

	it("keeps the host-only message for the owner-only rejection", async () => {
		h.open.mockRejectedValue({ code: "FORBIDDEN", message: "Only the owner" });
		const out = await mount(contextOf([repo({ name: "api" })]));
		await act(async () => {
			out.current.ctx.opener?.open("vscode");
		});
		await vi.waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith(
				expect.objectContaining({
					title: "Opens only on the host",
					variant: "destructive",
				}),
			),
		);
	});
});

describe("useDetailsCard detached repositories (#1176 F2)", () => {
	it("offers the branch on the detached repository that has work, not the first", async () => {
		const out = await mount(
			contextOf([repo({ name: "web" }), repo({ name: "api", tip: "bbb" })]),
		);
		expect(out.current.ctx.newBranch).toMatchObject({ repo: "api" });
	});

	it("takes the first when every detached repository is unchanged", async () => {
		const out = await mount(
			contextOf([repo({ name: "web" }), repo({ name: "api" })]),
		);
		expect(out.current.ctx.newBranch).toMatchObject({ repo: "web" });
	});
});

describe("useDetailsCard stopped rebase", () => {
	const mid = (detached: boolean) =>
		mount(
			contextOf([
				repo({
					name: "api",
					branch: "fix/a",
					ahead: 2,
					detached,
					gitHost: "github",
				}),
			]),
		);

	it("offers no push, update or pull request while a rebase holds the branch", async () => {
		const offered = async (detached: boolean) => {
			const is = (await mid(detached)).current.ctx.facts.is;
			return {
				push: is?.push,
				update: is?.update,
				createPr: is?.createPr,
			};
		};
		expect(await offered(false)).toEqual({
			push: true,
			update: true,
			createPr: true,
		});
		expect(await offered(true)).toEqual({
			push: false,
			update: false,
			createPr: false,
		});
	});
});

describe("useDetailsCard repository choice", () => {
	// A is published with commits to push; B has no remote, so it offers Publish.
	const A = repo({
		name: "A",
		branch: "feat/a",
		detached: false,
		ahead: 2,
		additions: 1,
		gitHost: "github",
	});
	const B = repo({
		name: "B",
		branch: "feat/b",
		detached: false,
		ahead: 0,
		additions: 1,
		gitHost: null,
	});

	function Card({ repos }: { repos: Repo[] }) {
		const card = useDetailsCard({
			threadId: "t1",
			context: contextOf(repos),
			workspace: null,
			pulls: { pullRequests: [], statusEnabled: false },
			terminal: false,
			openPr: vi.fn(),
			openTerminal: vi.fn(),
		});
		return (
			<>
				{card.actions}
				{card.gitForm}
			</>
		);
	}

	it("commits in the chosen repository B, and keeps B when the repos are reordered", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root: Root = createRoot(host);
		const draw = (repos: Repo[]) =>
			act(async () => {
				root.render(<Card repos={repos} />);
			});
		const settle = () =>
			act(async () => {
				await vi.dynamicImportSettled();
			});
		const q = (sel: string) => host.querySelector<HTMLElement>(sel);
		const pick = (name: string) =>
			[
				...(q('fieldset[aria-label="Git repository"]')?.querySelectorAll(
					"button",
				) ?? []),
			].find((b) => b.textContent === name);

		await draw([A, B]);
		await settle();
		expect(pick("A")?.getAttribute("aria-pressed")).toBe("true");
		expect(q('[data-testid="facts"]')?.textContent).toBe(
			"commit,createBranch,createPr,folder,push,update",
		);

		await act(async () => pick("B")?.click());
		await settle();
		expect(pick("B")?.getAttribute("aria-pressed")).toBe("true");
		expect(pick("A")?.getAttribute("aria-pressed")).toBe("false");
		expect(q('[data-testid="facts"]')?.textContent).toBe(
			"commit,createBranch,folder,publish",
		);

		await act(async () => q('[data-testid="commit"]')?.click());
		await settle();
		expect(q('[data-testid="dialog"]')?.textContent).toBe("commit:B");

		await draw([B, A]);
		await settle();
		expect(q('[data-testid="dialog"]')?.textContent).toBe("commit:B");
		expect(pick("B")?.getAttribute("aria-pressed")).toBe("true");
		await act(async () => root.unmount());
		host.remove();
	});
});

describe("useDetailsCard two repositories on one head branch", () => {
	const shared = (over: Partial<Repo> & { name: string }) =>
		repo({
			branch: "feat/shared",
			detached: false,
			ahead: 1,
			additions: 0,
			deletions: 0,
			gitHost: "github",
			...over,
		});
	const A = shared({ name: "A", tip: "tipA", from: "release" });
	const B = shared({ name: "B", tip: "tipB" });
	// Only A's repository has a pull request, and it targets release.
	const prA = {
		id: "pr-a",
		number: 7,
		repo: "o/a",
		host: "github",
		url: "https://github.com/o/a/pull/7",
		source: "user",
		state: "open",
		headRef: "feat/shared",
		baseRef: "release",
		conflicts: false,
		checks: { state: "passing" },
	} as unknown as PullRequest;
	const workspace = {
		layout: "multi",
		cwd: "/w",
		repos: ["A:https://github.com/o/a.git", "B:https://gitlab.com/o/b.git"].map(
			(s) => ({
				name: s.slice(0, 1),
				dir: `/w/${s.slice(0, 1)}`,
				sourceKind: "url",
				url: s.slice(2),
				subPath: null,
				connectionId: null,
				head: "aaa",
				branch: "feat/shared",
				services: [],
			}),
		),
	} as unknown as RunWorkspace;

	async function setup() {
		const execute = vi.fn();
		const out = {
			current: undefined as unknown as ReturnType<typeof useDetailsCard>,
		};
		function Card() {
			out.current = useDetailsCard({
				threadId: "t1",
				execute,
				context: contextOf([A, B]),
				workspace,
				pulls: { pullRequests: [prA], statusEnabled: true },
				terminal: false,
				openPr: vi.fn(),
				openTerminal: vi.fn(),
			});
			return out.current.actions;
		}
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => root.render(<Card />));
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const pick = (name: string) =>
			[...host.querySelectorAll("fieldset button")].find(
				(b) => b.textContent === name,
			) as HTMLButtonElement;
		return { out, execute, pick, host, root };
	}

	it("gives the repository its own host URL, base and pull request, and none of the other's", async () => {
		const { out, pick, host, root } = await setup();

		expect(out.current.ctx).toMatchObject({
			base: "release",
			host: "github",
			pr: { number: 7, repo: "o/a" },
		});

		await act(async () => pick("B").click());

		expect(out.current.ctx.host).toBe("gitlab");
		expect(out.current.ctx.base).toBe("main");
		expect(out.current.ctx.pr).toBeUndefined();
		await act(async () => root.unmount());
		host.remove();
	});

	it("scopes B's own actions to B: update targets B's base, create-PR is offered, mark-ready is not", async () => {
		const { out, execute, pick, host, root } = await setup();

		await act(async () => pick("B").click());
		await act(async () => out.current.ctx.perform?.("update"));

		expect(execute).toHaveBeenCalledWith(
			{
				head: "feat/shared",
				expectedHead: "tipB",
				action: "update",
				base: "main",
			},
			"B",
		);
		expect(out.current.ctx.facts.is).toMatchObject({
			createPr: true,
			markReady: false,
		});
		await act(async () => root.unmount());
		host.remove();
	});
});

describe("useDetailsCard detached conflicts", () => {
	it("dispatches the conflicts action for the detached repository with its head omitted", async () => {
		const execute = vi.fn();
		const out = {
			current: undefined as unknown as ReturnType<typeof useDetailsCard>,
		};
		const context = {
			...contextOf([repo({ name: "api", tip: "bbb" })]),
			git: { state: "conflict", op: "merge", files: ["a.ts"], count: 1 },
		} as unknown as ThreadContext;
		function Card() {
			out.current = useDetailsCard({
				threadId: "t1",
				execute,
				context,
				workspace: null,
				pulls: undefined,
				terminal: false,
				openPr: vi.fn(),
				openTerminal: vi.fn(),
			});
			return null;
		}
		const root = createRoot(document.createElement("div"));
		await act(async () => root.render(<Card />));

		await act(async () => out.current.ctx.perform?.("conflicts"));

		expect(execute).toHaveBeenCalledWith(
			{ action: "conflicts", expectedHead: "bbb" },
			"api",
		);
		await act(async () => root.unmount());
	});
});
