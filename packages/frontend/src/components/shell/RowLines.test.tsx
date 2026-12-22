// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RowBadges } from "./RowBadges";
import { RowPlace, RowProjectIcons, RowProjectMark, useRest } from "./RowLines";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const draw = (el: ReactElement) => act(() => root.render(el));
const waitForMark = () =>
	vi.waitFor(() => {
		expect(host.querySelector('[data-testid="project-mark"]')).not.toBeNull();
	});
const names = () =>
	[...host.querySelectorAll('[role="img"][data-testid^="row-badge-"]')].map(
		(e) => [e.getAttribute("data-testid"), e.getAttribute("aria-label")],
	);

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
	vi.useRealTimers();
});

type Badged = Pick<ThreadRow, "pr" | "commits" | "harness" | "model">;
const t = (over: Partial<Badged> = {}): Badged => ({
	harness: null,
	model: null,
	...over,
});

describe("RowBadges", () => {
	it("draws PR, commits and agent in that order, each named in words, the agent last", async () => {
		await draw(
			<RowBadges
				t={t({
					pr: { number: 412, tone: "failing", count: 3 },
					commits: 2,
					harness: "claude",
					model: "opus",
				})}
			/>,
		);
		expect(names()).toEqual([
			["row-badge-pr", "3 PRs, newest #412, checks failing"],
			["row-badge-commits", "2 commits"],
			["row-badge-agent", "Claude · opus"],
		]);
		expect(
			host.querySelector('[data-testid="row-badge-pr"]')?.textContent,
		).toBe("#412+2");
	});

	it("names one PR as a pull request and one commit in the singular", async () => {
		await draw(
			<RowBadges t={t({ pr: { number: 9, tone: "open" }, commits: 1 })} />,
		);
		expect(names()).toEqual([
			["row-badge-pr", "Pull request #9, open"],
			["row-badge-commits", "1 commit"],
		]);
	});

	it("leaves out a badge with nothing to say: no PR, no commits, no agent", async () => {
		await draw(<RowBadges t={t({ commits: 0 })} />);
		expect(names()).toEqual([]);
	});

	it("hands the PR badge's element to the rest handler as the pointer enters, and says when it leaves", async () => {
		const onPrEnter = vi.fn();
		const onPrLeave = vi.fn();
		await draw(
			<RowBadges
				t={t({ pr: { number: 9, tone: "open" } })}
				onPrEnter={onPrEnter}
				onPrLeave={onPrLeave}
			/>,
		);
		const badge = host.querySelector<HTMLElement>(
			'[data-testid="row-badge-pr"]',
		);
		await act(async () => {
			badge?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
		});
		expect(onPrEnter.mock.calls).toEqual([[badge]]);
		await act(async () => {
			badge?.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
		});
		expect(onPrLeave).toHaveBeenCalledTimes(1);
	});
});

describe("RowPlace", () => {
	it("names the project, and draws nothing without one", async () => {
		await draw(<RowPlace t={{ projectName: "shop" }} />);
		expect(
			host
				.querySelector('[data-testid="row-place"]')
				?.getAttribute("aria-label"),
		).toBe("Project shop");
		await draw(<RowPlace t={{ projectName: null }} />);
		expect(host.innerHTML).toBe("");
	});

	it("shows the project mark without a generic svg icon for a project thread", async () => {
		await draw(
			<RowPlace
				t={{
					projectName: "acme/shop",
					repositoryId: "r1",
				}}
			/>,
		);
		await waitForMark();
		const place = host.querySelector(
			'[data-testid="row-place"]',
		) as HTMLElement;
		expect(place.getAttribute("aria-label")).toBe("Project acme/shop");
		expect(place.querySelector("svg")).toBeNull();
		expect(
			Array.from(
				place.children,
				(el) => el.getAttribute("data-testid") ?? el.tagName.toLowerCase(),
			),
		).toEqual(["project-mark", "span"]);
		const projectMark = place.querySelector('[data-testid="project-mark"]');
		expect(projectMark?.getAttribute("data-mark")).toBe("monogram");
		expect(projectMark?.textContent).toBe("S");
		expect(place.lastElementChild?.textContent).toBe("acme/shop");
	});

	it("says the project once, in its label: the mark is hidden and no row-project-name is drawn", async () => {
		await draw(
			<RowPlace t={{ projectName: "acme/cart", repositoryId: "r1" }} />,
		);
		await waitForMark();
		const place = host.querySelector(
			'[data-testid="row-place"]',
		) as HTMLElement;
		expect(place.getAttribute("aria-label")).toBe("Project acme/cart");
		expect(
			place
				.querySelector('[data-testid="project-mark"]')
				?.getAttribute("aria-hidden"),
		).toBe("true");
		expect(place.querySelector('[data-testid="row-project-name"]')).toBeNull();
	});
});

describe("RowProjectMark", () => {
	it("renders nothing when projectName is null, and draws a monogram without a QueryClientProvider when no icon is provided", async () => {
		await draw(
			<RowProjectMark
				t={{ projectName: null, repositoryId: "r1" }}
				named={true}
			/>,
		);
		expect(host.innerHTML).toBe("");

		await draw(
			<RowProjectMark
				t={{ projectName: "acme/cart", repositoryId: "r1" }}
				named={true}
			/>,
		);
		await waitForMark();
		const mark = host.querySelector('[data-testid="project-mark"]');
		expect(mark?.tagName).toBe("SPAN");
		expect(mark?.getAttribute("data-mark")).toBe("monogram");
		expect(mark?.textContent).toBe("C");
	});

	it("draws the image from RowProjectIcons when repositoryId matches, and falls back to monogram when it does not", async () => {
		await draw(
			<RowProjectIcons.Provider value={new Map([["r1", "https://x/cart.png"]])}>
				<RowProjectMark
					t={{ projectName: "acme/cart", repositoryId: "r1" }}
					named={true}
				/>
			</RowProjectIcons.Provider>,
		);
		await waitForMark();
		const mark = host.querySelector('[data-testid="project-mark"]');
		expect(mark?.tagName).toBe("IMG");
		expect(mark?.getAttribute("data-mark")).toBe("image");
		expect(mark?.getAttribute("src")).toBe("https://x/cart.png");

		await draw(
			<RowProjectIcons.Provider value={new Map([["r1", "https://x/cart.png"]])}>
				<RowProjectMark
					t={{ projectName: "acme/cart", repositoryId: "other" }}
					named={true}
				/>
			</RowProjectIcons.Provider>,
		);
		const fallback = host.querySelector('[data-testid="project-mark"]');
		expect(fallback?.tagName).toBe("SPAN");
		expect(fallback?.getAttribute("data-mark")).toBe("monogram");
		expect(fallback?.textContent).toBe("C");
	});

	it("renders sr-only row-project-name with trailing comma and space when named is false, and omits it when named is true", async () => {
		await draw(
			<RowProjectMark
				t={{ projectName: "acme/cart", repositoryId: "r1" }}
				named={false}
			/>,
		);
		await waitForMark();
		const unnamedMark = host.querySelector('[data-testid="project-mark"]');
		expect(unnamedMark?.getAttribute("aria-hidden")).toBe("true");
		const srName = host.querySelector('[data-testid="row-project-name"]');
		expect(srName?.className).toContain("sr-only");
		expect(srName?.textContent).toBe("Project acme/cart, ");

		await draw(
			<RowProjectMark
				t={{ projectName: "acme/cart", repositoryId: "r1" }}
				named={true}
			/>,
		);
		const namedMark = host.querySelector('[data-testid="project-mark"]');
		expect(namedMark?.getAttribute("aria-hidden")).toBe("true");
		expect(host.querySelector('[data-testid="row-project-name"]')).toBeNull();

		await draw(
			<RowProjectMark
				t={{ projectName: null, repositoryId: "r1" }}
				named={false}
			/>,
		);
		expect(host.innerHTML).toBe("");
	});
});

function Rest({ ms }: { ms: number }) {
	const rest = useRest(ms);
	return (
		<button
			type="button"
			onPointerEnter={(e) => rest.enter(e.currentTarget)}
			onPointerLeave={rest.leave}
			data-open={rest.at ? "yes" : "no"}
		/>
	);
}

describe("useRest", () => {
	it("opens only once the pointer has rested the full wait, and closes as it leaves", async () => {
		vi.useFakeTimers();
		await draw(<Rest ms={450} />);
		const el = host.querySelector("button") as HTMLButtonElement;
		const open = () => el.getAttribute("data-open");
		await act(async () => {
			el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			vi.advanceTimersByTime(449);
		});
		expect(open()).toBe("no");
		await act(async () => {
			vi.advanceTimersByTime(1);
		});
		expect(open()).toBe("yes");
		await act(async () => {
			el.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
		});
		expect(open()).toBe("no");
	});
});

describe("the running badge", () => {
	const running = () => {
		const badge = host.querySelector('[data-testid="row-badge-running"]');
		return badge && [badge.textContent, badge.getAttribute("aria-label")];
	};
	const row = (runningStarted?: number) => (
		<RowBadges t={{ ...t(), ...(runningStarted ? { runningStarted } : {}) }} />
	);

	it("counts several running threads its agent started", async () => {
		await draw(row(3));
		expect(running()).toEqual([
			"3 running",
			"3 threads its agent started are running",
		]);
	});

	it("names one in the singular, and goes once none runs", async () => {
		await draw(row(1));
		expect(running()).toEqual([
			"1 running",
			"1 thread its agent started is running",
		]);
		await draw(row());
		expect(running()).toBeNull();
	});
});
