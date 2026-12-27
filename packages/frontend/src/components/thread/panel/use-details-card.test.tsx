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
import type { OpensFolder } from "@/components/shared/use-folder-opener";
import { sendFeedbackTo } from "@/lib/feedback";
import type { DetailsCtx } from "./details.actions";
import { useDetailsCard } from "./use-details-card";

const h = vi.hoisted(() => ({ open: vi.fn(), toast: vi.fn() }));

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: { runWorkspaces: { openInEditor: { call: h.open } } },
}));
// The opener's own reads are covered beside it; here its `open` is the card's.
vi.mock("@/components/shared/use-folder-opener", () => ({
	useFolderOpener: (at: OpensFolder | null) =>
		at ? { ...at, openIn: at.open } : undefined,
}));
vi.mock("@/components/shared/OpenFolder", () => ({ OpenFolder: () => null }));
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
			out.current.ctx.folder?.openIn("vscode");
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
			out.current.ctx.folder?.openIn("vscode");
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
			out.current.ctx.folder?.openIn("vscode");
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

describe("useDetailsCard's folder", () => {
	const shown = async (
		machine: { isHost: boolean; isOwner: boolean; os: string },
		terminal = false,
	) => {
		const openTerminal = vi.fn();
		const out = {
			current: undefined as unknown as ReturnType<typeof useDetailsCard>,
		};
		function Card() {
			out.current = useDetailsCard({
				threadId: "t1",
				context: { ...contextOf([repo({ name: "api" })]), machine } as never,
				workspace: null,
				pulls: undefined,
				terminal,
				openPr: vi.fn(),
				openTerminal,
			});
			return null;
		}
		const root = createRoot(document.createElement("div"));
		await act(async () => root.render(<Card />));
		const { folder, facts } = out.current.ctx;
		await act(async () => root.unmount());
		return { folder, facts: facts.is, openTerminal };
	};

	it("carries the host's system, the owner and the thread's terminal", async () => {
		const p = await shown(
			{ isHost: true, isOwner: false, os: "windows" },
			true,
		);
		expect(p.folder).toMatchObject({ os: "windows", owner: false });
		expect(p.folder?.terminal).toBe(p.openTerminal);
		expect([p.facts?.opens, p.facts?.terminal]).toEqual([true, true]);
	});

	it("has no terminal where the thread offers none", async () => {
		const p = await shown({ isHost: true, isOwner: true, os: "linux" });
		expect(p.folder?.owner).toBe(true);
		expect(p.folder?.terminal).toBeUndefined();
		expect([p.facts?.opens, p.facts?.terminal]).toEqual([true, false]);
	});

	it("is absent on another computer than the host", async () => {
		const p = await shown({ isHost: false, isOwner: true, os: "linux" }, true);
		expect(p.folder).toBeUndefined();
		expect([p.facts?.opens, p.facts?.terminal]).toEqual([false, false]);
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

	const out = {
		current: undefined as unknown as ReturnType<typeof useDetailsCard>,
	};
	function Card({ repos }: { repos: Repo[] }) {
		out.current = useDetailsCard({
			threadId: "t1",
			context: contextOf(repos),
			workspace: null,
			pulls: { pullRequests: [], statusEnabled: false },
			terminal: false,
			openPr: vi.fn(),
			openTerminal: vi.fn(),
		});
		return <>{out.current.gitForm}</>;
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
		const facts = () =>
			Object.entries(out.current.ctx.facts.is ?? {})
				.filter(([, on]) => on)
				.map(([k]) => k)
				.sort()
				.join(",");

		await draw([A, B]);
		expect(out.current.repo?.name).toBe("A");
		expect(facts()).toBe("commit,createBranch,createPr,opens,push,update");

		await act(async () => out.current.selectRepo("B"));
		expect(out.current.repo?.name).toBe("B");
		expect(facts()).toBe("commit,createBranch,opens,publish");

		await act(async () => out.current.ctx.gitDialog?.("commit"));
		await settle();
		expect(q('[data-testid="dialog"]')?.textContent).toBe("commit:B");

		await draw([B, A]);
		await settle();
		expect(q('[data-testid="dialog"]')?.textContent).toBe("commit:B");
		expect(out.current.repo?.name).toBe("B");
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
			return null;
		}
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => root.render(<Card />));
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const pick = (name: string) => out.current.selectRepo(name);
		return { out, execute, pick, host, root };
	}

	it("gives the repository its own host URL, base and pull request, and none of the other's", async () => {
		const { out, pick, host, root } = await setup();

		expect(out.current.ctx).toMatchObject({
			base: "release",
			host: "github",
			pr: { number: 7, repo: "o/a" },
		});

		await act(async () => pick("B"));

		expect(out.current.ctx.host).toBe("gitlab");
		expect(out.current.ctx.base).toBe("main");
		expect(out.current.ctx.pr).toBeUndefined();
		await act(async () => root.unmount());
		host.remove();
	});

	it("scopes B's own actions to B: update targets B's base, create-PR is offered, mark-ready is not", async () => {
		const { out, execute, pick, host, root } = await setup();

		await act(async () => pick("B"));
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

describe("useDetailsCard with the folder removed", () => {
	it("offers no Git step and no opener, and still names the branch", async () => {
		const out = await mount(
			contextOf([
				repo({
					name: "api",
					branch: "feat/a",
					detached: false,
					ahead: 2,
					dirty: true,
					gitHost: "github",
					missing: true,
				}),
			]),
		);
		expect(out.current.canGit).toBe(false);
		expect(out.current.primary).toBeNull();
		expect(out.current.folder).toBeUndefined();
		expect(out.current.repo?.branch).toBe("feat/a");
		expect(
			Object.entries(out.current.ctx.facts.is ?? {})
				.filter(([, on]) => on)
				.map(([k]) => k),
		).toEqual([]);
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
