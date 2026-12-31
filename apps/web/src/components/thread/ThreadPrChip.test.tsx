// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PullRequest } from "@prismalens/wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { headerPr, ThreadPrChip } from "./ThreadPrChip";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("headerPr (#1101)", () => {
	it("picks the newest open or draft PR, else the newest", () => {
		const prs1 = [
			{ id: "1", state: "closed" as const },
			{ id: "2", state: "open" as const },
			{ id: "3", state: "draft" as const },
			{ id: "4", state: "merged" as const },
		];
		expect(headerPr(prs1)).toEqual({ id: "3", state: "draft" });

		const prs2 = [
			{ id: "1", state: "closed" as const },
			{ id: "2", state: "open" as const },
			{ id: "3", state: "merged" as const },
		];
		expect(headerPr(prs2)).toEqual({ id: "2", state: "open" });

		const prsClosed = [
			{ id: "1", state: "closed" as const },
			{ id: "2", state: "merged" as const },
		];
		expect(headerPr(prsClosed)).toEqual({ id: "2", state: "merged" });

		expect(headerPr([])).toBeUndefined();
	});
});

describe("ThreadPrChip (#1101)", () => {
	it("shows #N, the tone word, the N/M count, what is not passing, +K for more PRs, every count in its label, and calls onOpen(id) on click", async () => {
		const onOpen = vi.fn();
		const pr: Pick<PullRequest, "id" | "number" | "tone" | "checks"> = {
			id: "pr-412",
			number: 412,
			tone: "failing",
			checks: { state: "failing", total: 10, failed: 2, pending: 1 },
		};

		await act(async () => {
			root.render(<ThreadPrChip pr={pr} more={3} onOpen={onOpen} />);
		});

		const chip = container.querySelector<HTMLButtonElement>(
			'[data-testid="thread-pr-chip"]',
		);
		// 325f00c76 puts the N/M count back on screen (bar 15.1), then what is not passing.
		expect(chip?.textContent).toBe(
			"Failing#4127/10 checks · 2 failing · 1 running+3",
		);
		expect(chip?.getAttribute("aria-label")).toBe(
			"PR #412, Failing, 7 of 10 checks passing · 2 failing · 1 running. Open it",
		);

		await act(async () => {
			chip?.click();
		});

		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(onOpen).toHaveBeenCalledWith("pr-412");
	});
	it("opens the PR once it is known when its stand-in was tapped while the thread loaded (#1193 bar 15.1)", async () => {
		const openList = vi.fn();
		const openPr = vi.fn();
		const standIn = {
			id: "",
			number: 412,
			tone: "failing" as const,
			checks: { state: "failing" as const, total: 10, failed: 2, pending: 1 },
		};
		await act(async () => {
			root.render(<ThreadPrChip pr={standIn} more={0} onOpen={openList} />);
		});
		await act(async () => {
			container
				.querySelector<HTMLButtonElement>('[data-testid="thread-pr-chip"]')
				?.click();
		});

		await act(async () => {
			root.render(
				<ThreadPrChip
					pr={{ ...standIn, id: "pr-412" }}
					more={0}
					onOpen={openPr}
				/>,
			);
		});

		expect([openList.mock.calls, openPr.mock.calls]).toEqual([
			[[""]],
			[["pr-412"]],
		]);
	});

	it("opens nothing when the list its stand-in opened was closed before the PR was known", async () => {
		const openPr = vi.fn();
		const standIn = {
			id: "",
			number: 412,
			tone: "failing" as const,
			checks: { state: "failing" as const, total: 10, failed: 2, pending: 1 },
		};
		const show = (id: string, listOpen: boolean) =>
			act(async () => {
				root.render(
					<ThreadPrChip
						pr={{ ...standIn, id }}
						more={0}
						listOpen={listOpen}
						onOpen={openPr}
					/>,
				);
			});
		await show("", false);
		await act(async () => {
			container
				.querySelector<HTMLButtonElement>('[data-testid="thread-pr-chip"]')
				?.click();
		});
		await show("", true);
		await show("", false);
		await show("pr-412", false);

		expect(openPr.mock.calls).toEqual([[""]]);
	});

	it("opens nothing when its stand-in gives way to the PR untapped", async () => {
		const openPr = vi.fn();
		const standIn = {
			id: "",
			number: 412,
			tone: "failing" as const,
			checks: { state: "failing" as const, total: 10, failed: 2, pending: 1 },
		};
		await act(async () => {
			root.render(<ThreadPrChip pr={standIn} more={0} onOpen={vi.fn()} />);
		});

		await act(async () => {
			root.render(
				<ThreadPrChip
					pr={{ ...standIn, id: "pr-412" }}
					more={0}
					onOpen={openPr}
				/>,
			);
		});

		expect(openPr).not.toHaveBeenCalled();
	});
});
