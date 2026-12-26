// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForUi } from "@/test/wait-for-ui";
import { RowBadges } from "./RowBadges";
import { RowProjectIcons, RowProjectMark, useRest } from "./RowLines";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const draw = (el: ReactElement) => act(() => root.render(el));
const waitForMark = () =>
	waitForUi(() => {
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

describe("RowBadges", () => {
	it("draws an open PR with its number, then the agent, each named in words", async () => {
		await draw(
			<RowBadges
				t={{
					pr: { number: 412, tone: "failing", count: 3 },
					harness: "claude-code",
				}}
			/>,
		);
		expect(names()).toEqual([
			["row-badge-pr", "Pull request #412, checks failing, and 2 more"],
			["row-badge-agent", "Claude Code"],
		]);
		expect(
			host.querySelector('[data-testid="row-badge-pr"]')?.textContent,
		).toBe("#412");
	});

	it.each(["merged", "closed"] as const)(
		"draws no badge for a %s PR",
		async (tone) => {
			await draw(<RowBadges t={{ pr: { number: 9, tone }, harness: null }} />);
			expect(names()).toEqual([]);
		},
	);
});

const FACES = new Map([["r1", { iconUrl: "https://x/cart.png" }]]);

describe("RowProjectMark", () => {
	it("leaves the badge empty while the signs are read, never a letter first", async () => {
		await draw(
			<RowProjectIcons.Provider value={null}>
				<RowProjectMark
					t={{ projectName: "acme/cart", repositoryId: "r1" }}
					named={true}
				/>
			</RowProjectIcons.Provider>,
		);
		await waitForUi(() => {
			expect(
				host.querySelector('[data-testid="project-mark-pending"]'),
			).not.toBeNull();
		});
		expect(host.querySelector('[data-testid="project-mark"]')).toBeNull();
		expect(host.textContent).toBe("");
	});

	it("draws the sign chosen for the project", async () => {
		await draw(
			<RowProjectIcons.Provider
				value={
					new Map([
						["r1", { sign: { kind: "emoji", tone: 3, emoji: "\u{1F680}" } }],
					])
				}
			>
				<RowProjectMark
					t={{ projectName: "acme/cart", repositoryId: "r1" }}
					named={true}
				/>
			</RowProjectIcons.Provider>,
		);
		await waitForMark();
		const mark = host.querySelector('[data-testid="project-mark"]');
		expect(mark?.getAttribute("data-mark")).toBe("emoji");
		expect(mark?.textContent).toBe("\u{1F680}");
	});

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
			<RowProjectIcons.Provider value={FACES}>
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
			<RowProjectIcons.Provider value={FACES}>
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
