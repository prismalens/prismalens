// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import "../panel/details.actions";
import "./details.surface";
import { useDetailsCard } from "../panel/use-details-card";
import { GitButton } from "./BoxGit";

vi.mock("@/lib/api/orpc-client", () => ({ orpc: {} }));
// The folder menu reads the host's apps, which this test has no client for.
vi.mock("@/components/shared/use-folder-opener", () => ({
	useFolderOpener: () => null,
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

function Card({
	w,
	looked,
	live,
}: {
	w: Work;
	looked: boolean;
	live: boolean;
}) {
	const card = useDetailsCard({
		threadId: "t1",
		context: contextOf(w),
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
