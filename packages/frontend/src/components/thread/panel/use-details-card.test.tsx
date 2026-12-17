// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DetailsCtx } from "./details.actions";
import { useDetailsCard } from "./use-details-card";

const h = vi.hoisted(() => ({ open: vi.fn(), toast: vi.fn() }));

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: { runWorkspaces: { openInEditor: { call: h.open } } },
}));
vi.mock("@/hooks/use-toast", () => ({ toast: h.toast }));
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
			expect(h.toast).toHaveBeenCalledWith({ title: "Opens only on the host" }),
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
