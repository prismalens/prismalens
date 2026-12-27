// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import "../panel/details.actions";
import "./details.surface";
import { useDetailsCard } from "../panel/use-details-card";
import { GitButton } from "./BoxGit";

vi.mock("@/lib/api/orpc-client", () => ({ orpc: {} }));
vi.mock("@/components/shared/use-folder-opener", () => ({
	useFolderOpener: () => undefined,
}));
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

/** A thread on several repositories, in the order given. */
const severalOf = (works: Record<string, Work>) => {
	const one = Object.entries(works).map(([name, w]) => {
		const context = contextOf(w);
		return { ...context.workspace?.repos[0], name };
	});
	const context = contextOf({ dirty: false, ahead: 0, gitHost: null });
	return {
		...context,
		workspace: { ...context.workspace, layout: "multi", repos: one },
	} as ThreadContext;
};

function Card({
	w,
	looked,
	live,
	context = contextOf(w),
}: {
	w: Work;
	looked: boolean;
	live: boolean;
	context?: ThreadContext;
}) {
	const card = useDetailsCard({
		threadId: "t1",
		context,
		workspace: null,
		pulls: { pullRequests: [], statusEnabled: looked },
		terminal: false,
		openPr: vi.fn(),
		openTerminal: vi.fn(),
		running: live,
	});
	return (
		<TooltipProvider>
			<GitButton card={card} live={live} />
			{card.gitForm}
		</TooltipProvider>
	);
}

let root: Root | undefined;
async function show(w: Work, looked = true, live = false) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	await act(async () => {
		root = createRoot(host);
		root.render(<Card w={w} looked={looked} live={live} />);
	});
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	return host;
}

const button = (host: HTMLElement) =>
	host.querySelector<HTMLElement>('[data-testid="details-git"]');
/** The button's step and word; a button that names none says Git. */
const step = (host: HTMLElement) => [
	button(host)?.dataset.action,
	button(host)?.textContent,
];
const menuItems = async (host: HTMLElement) => {
	await act(async () => {
		button(host)?.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
		);
		button(host)?.click();
	});
	return [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};
afterEach(() => act(async () => root?.unmount()));

describe("the box's Git button", () => {
	it.each([
		[
			"Commit for changed work",
			{ dirty: true, ahead: 2, gitHost: "github" },
			["commit", "Commit"],
		],
		[
			"Push for commits its branch hasn't sent",
			{ dirty: false, ahead: 2, gitHost: "github" },
			["push", "Push"],
		],
		[
			"Create PR for a pushed GitHub branch",
			{ dirty: false, ahead: 0, gitHost: "github" },
			["createPr", "Create PR"],
		],
		[
			"Create PR for a pushed Bitbucket branch",
			{ dirty: false, ahead: 0, gitHost: "bitbucket" },
			["createPr", "Create PR"],
		],
		[
			"Git where only Publish is left",
			{ dirty: false, ahead: null, gitHost: null },
			[undefined, "Git"],
		],
	] as [string, Work, [string | undefined, string]][])(
		"says %s",
		async (_name, work, says) => {
			expect(step(await show(work))).toEqual(says);
		},
	);

	it("opens every step, the next one first, and a press opens its form", async () => {
		const host = await show({ dirty: true, ahead: 2, gitHost: "github" });
		const steps = await menuItems(host);
		expect(steps.map((i) => i.textContent)).toEqual([
			"Commit",
			"Update from main",
			"Create branch",
			"Push",
			"Create PR",
		]);
		await act(async () => steps[0]?.click());
		await act(async () => vi.dynamicImportSettled());
		expect(host.querySelector('[data-testid="dialog"]')?.textContent).toBe(
			"commit",
		);
	});

	it("offers Publish in the menu for a branch with no remote", async () => {
		const host = await show({ dirty: false, ahead: null, gitHost: null });
		expect((await menuItems(host)).map((i) => i.textContent)).toContain(
			"Publish",
		);
	});

	it("ticks the repository its steps are about, through a choice and a reorder", async () => {
		const A: Work = { dirty: true, ahead: 2, gitHost: "github" };
		const B: Work = { dirty: true, ahead: 0, gitHost: null };
		const host = await show(A);
		const draw = (works: Record<string, Work>) =>
			act(async () => {
				root?.render(
					<Card w={A} looked live={false} context={severalOf(works)} />,
				);
			});
		const names = async () =>
			(await menuItems(host)).filter((i) =>
				["A", "B"].includes(i.textContent ?? ""),
			);
		const ticks = (items: HTMLElement[]) =>
			items.map((i) => [i.textContent, !!i.querySelector('[aria-label="On"]')]);
		const shut = () =>
			act(async () => {
				document.activeElement?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
				);
			});

		await draw({ A, B });
		const first = await names();
		expect(ticks(first)).toEqual([
			["A", true],
			["B", false],
		]);
		await act(async () => first[1]?.click());

		expect(ticks(await names())).toEqual([
			["A", false],
			["B", true],
		]);
		await shut();

		await draw({ B, A });
		expect(ticks(await names())).toEqual([
			["B", true],
			["A", false],
		]);
	});

	it("names no step while a turn runs, and the menu's steps wait", async () => {
		const host = await show(
			{ dirty: true, ahead: 2, gitHost: "github" },
			true,
			true,
		);
		expect(step(host)).toEqual([undefined, "Git"]);
		const commit = (await menuItems(host)).find((i) =>
			i.textContent?.startsWith("Commit"),
		);
		expect(commit?.hasAttribute("data-disabled")).toBe(true);
	});

	it.each([
		["an unknown host", undefined],
		["a host it can't use", "other"],
		["no remote", null],
	] as [string, Work["gitHost"]][])(
		"never offers Create PR for %s",
		async (_name, gitHost) => {
			const host = await show({ dirty: false, ahead: 0, gitHost });
			expect(step(host)[0]).not.toBe("createPr");
			const names = (await menuItems(host)).map((i) => i.textContent);
			expect(names).toContain("Create branch");
			expect(names).not.toContain("Create PR");
		},
	);
});
