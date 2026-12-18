// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./details.actions";
import "./details.surface";
import { useDetailsCard } from "./use-details-card";

vi.mock("@/lib/api/orpc-client", () => ({ orpc: {} }));
vi.mock("./GitDialog", () => ({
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
	return (
		<TooltipProvider>
			{
				useDetailsCard({
					threadId: "t1",
					context: contextOf(w),
					workspace: null,
					pulls: { pullRequests: [], statusEnabled: looked },
					terminal: false,
					openPr: vi.fn(),
					openTerminal: vi.fn(),
				}).actions
			}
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

const visible = (host: HTMLElement) =>
	[
		...host.querySelectorAll<HTMLElement>('[data-testid="details-git-action"]'),
	].map((b) => `${b.dataset.action}:${b.textContent}`);
const more = (host: HTMLElement) =>
	host.querySelector<HTMLElement>('[aria-label="More Git actions"]');

describe("details git actions", () => {
	it("shows one primary Commit when the work is dirty", async () => {
		const host = await show({ dirty: true, ahead: 0, gitHost: "github" });
		expect(visible(host)).toEqual(["commit:Commit"]);
	});

	it("shows Push when the clean branch is ahead", async () => {
		const host = await show({ dirty: false, ahead: 2, gitHost: "github" });
		expect(visible(host)).toEqual(["push:Push"]);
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

	it("keeps the other git actions in the More Git actions menu", async () => {
		const host = await show({ dirty: true, ahead: 2, gitHost: "github" });
		expect(visible(host)).toEqual(["commit:Commit"]);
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
			expect.arrayContaining(["Push", "Create PR", "Create branch"]),
		);
		expect(items).not.toContain("Commit");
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
