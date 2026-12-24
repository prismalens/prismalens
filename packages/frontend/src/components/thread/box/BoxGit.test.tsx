// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { DetailsCtx } from "../panel/details.actions";
import "../panel/details.actions";
import "../panel/details.surface";
import { useDetailsCard } from "../panel/use-details-card";
import { GitStep, MoreGit } from "./BoxGit";

vi.mock("@/lib/api/orpc-client", () => ({ orpc: {} }));
vi.mock("../panel/GitDialog", () => ({
	GitDialog: (p: { action: string }) => (
		<div data-testid="dialog">{p.action}</div>
	),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

interface Work {
	dirty: boolean;
	ahead: number | null;
	gitHost: "github" | "other" | "bitbucket" | null | undefined;
}

const contextOf = (w: Work) =>
	({
		threadId: "t1",
		machine: { isHost: true, isOwner: true, os: "linux" },
		git: null,
		pullRequests: [],
		workspace: {
			layout: "single",
			cwd: "/w",
			kept: [],
			suggestedBranch: "pl/x",
			repos: [
				{
					name: "api",
					branch: "feat/a",
					head: "aaa",
					tip: "aaa",
					detached: false,
					pushable: true,
					additions: w.dirty ? 3 : 0,
					deletions: 0,
					dirty: w.dirty,
					ahead: w.ahead,
					behind: 0,
					gitHost: w.gitHost,
				},
			],
		},
	}) as unknown as ThreadContext;

function Card({ w, looked }: { w: Work; looked: boolean }) {
	const { ctx, primary } = useDetailsCard({
		threadId: "t1",
		context: contextOf(w),
		workspace: null,
		pulls: { pullRequests: [], statusEnabled: looked },
		terminal: false,
		openPr: vi.fn(),
		openTerminal: vi.fn(),
	});
	return (
		<TooltipProvider>
			<GitStep row="branch" ctx={ctx} primary={primary} />
			<GitStep row="changes" ctx={ctx} primary={primary} />
			<GitStep row="pr" ctx={ctx} primary={primary} />
			<MoreGit ctx={ctx} />
		</TooltipProvider>
	);
}

async function show(w: Work, looked = true) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	await act(async () => {
		createRoot(host).render(<Card w={w} looked={looked} />);
	});
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	return host;
}

/** The steps on offer, row by row; a dimmed word is not one. */
const visible = (host: HTMLElement) =>
	[
		...host.querySelectorAll<HTMLElement>('[data-testid="details-git-action"]'),
	].map((b) => `${b.dataset.action}:${b.textContent}`);
const more = (host: HTMLElement) =>
	host.querySelector<HTMLElement>('[aria-label="More Git actions"]');

describe("the box's Git steps", () => {
	it("offers Commit when the work is dirty, beside the pull request a pushed branch can open", async () => {
		const host = await show({ dirty: true, ahead: 0, gitHost: "github" });
		expect(visible(host)).toEqual(["commit:Commit", "createPr:Create PR"]);
	});

	it("shows Push when the clean branch is ahead", async () => {
		const host = await show({ dirty: false, ahead: 2, gitHost: "github" });
		expect(visible(host)).toEqual(["push:Push", "createPr:Create PR"]);
	});

	it.each(["github", "bitbucket"] as const)(
		"shows Create PR for a pushed %s branch with no PR",
		async (gitHost) => {
			const host = await show({ dirty: false, ahead: 0, gitHost });
			expect(visible(host)).toEqual(["createPr:Create PR"]);
		},
	);

	it("shows Publish for a branch with no remote", async () => {
		const host = await show(
			{ dirty: false, ahead: null, gitHost: null },
			false,
		);
		expect(visible(host)).toEqual(["publish:Publish"]);
	});

	it("offers each row its own step at once: Push on the branch, Commit on the changes", async () => {
		const host = await show({ dirty: true, ahead: 2, gitHost: "github" });
		expect(visible(host)).toEqual([
			"push:Push",
			"commit:Commit",
			"createPr:Create PR",
		]);
	});

	it("keeps every git action in the More Git actions menu", async () => {
		const host = await show({ dirty: true, ahead: 2, gitHost: "github" });
		expect(more(host)).not.toBeNull();
		await act(async () => {
			more(host)?.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
			);
			more(host)?.click();
		});
		const items = [...document.body.querySelectorAll('[role="menuitem"]')].map(
			(i) => i.textContent,
		);
		expect(items).toEqual(
			expect.arrayContaining(["Commit", "Push", "Create PR", "Create branch"]),
		);
	});
});

describe("details git actions without a supported host", () => {
	const menuItems = async (host: HTMLElement) => {
		await act(async () => {
			more(host)?.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
			);
			more(host)?.click();
		});
		return [...document.body.querySelectorAll('[role="menuitem"]')].map(
			(i) => i.textContent,
		);
	};
	const hosts: [string, Work["gitHost"]][] = [
		["missing gitHost", undefined],
		["other host", "other"],

		["no remote", null],
	];
	for (const [name, gitHost] of hosts) {
		it(`never offers Create PR for ${name}`, async () => {
			const host = await show({ dirty: false, ahead: 0, gitHost });
			expect(visible(host).filter((v) => v.startsWith("createPr"))).toEqual([]);
			expect(await menuItems(host)).not.toContain("Create PR");
		});
	}
});

describe("a Git step pressed", () => {
	const ctxOf = (over: Partial<DetailsCtx>): DetailsCtx => ({
		branch: "fix/a",
		host: "github",
		pr: { number: 42, repo: "acme/repo" },
		ask: vi.fn(),
		openPr: vi.fn(),
		openFolder: vi.fn(),
		openTerminal: vi.fn(),
		facts: {},
		...over,
	});
	const draw = async (
		row: "branch" | "changes" | "pr",
		step: "push" | "createPr" | "commit" | "createBranch" | "fixChecks",
		over: Partial<DetailsCtx> = {},
	) => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		await act(async () => {
			createRoot(host).render(
				<TooltipProvider>
					<GitStep
						row={row}
						ctx={ctxOf({
							...over,
							facts: { is: { [step]: true, ...over.facts?.is } },
						})}
						primary={step}
					/>
				</TooltipProvider>,
			);
		});
		return host.querySelector("button") as HTMLButtonElement;
	};

	it.each([
		["branch", "push", "Push"],
		["pr", "createPr", "Create PR"],
		["changes", "commit", "Commit"],
	] as const)(
		"on the %s row, %s opens its form and asks the agent nothing",
		async (row, step, label) => {
			const ask = vi.fn();
			const gitDialog = vi.fn();
			const button = await draw(row, step, { ask, gitDialog });
			expect(button.textContent).toBe(label);
			await act(async () => button.click());
			expect(gitDialog.mock.calls).toEqual([[step]]);
			expect(ask).not.toHaveBeenCalled();
		},
	);

	it("Fix asks the agent to fix the pull request's checks", async () => {
		const ask = vi.fn();
		const button = await draw("pr", "fixChecks", { ask });
		expect(button.textContent).toBe("Fix");
		await act(async () => button.click());
		expect(ask.mock.calls).toEqual([
			[
				"Checks fail on PR #42 (acme/repo). Find the cause, fix it on this branch and push.",
			],
		]);
	});

	it("does nothing while a turn runs, and stays readable to a screen reader", async () => {
		const gitDialog = vi.fn();
		const button = await draw("branch", "push", {
			gitDialog,
			facts: { is: { running: true } },
		});
		expect(button.getAttribute("aria-disabled")).toBe("true");
		await act(async () => button.click());
		expect(gitDialog).not.toHaveBeenCalled();
	});
});
