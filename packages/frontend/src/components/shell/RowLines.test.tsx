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
	it("draws PR, commits, alerts and agent in that order, each named in words, the agent last", async () => {
		await draw(
			<RowBadges
				t={t({
					pr: { number: 412, tone: "failing", count: 3 },
					commits: 2,
					harness: "claude",
					model: "opus",
				})}
				alerts={4}
			/>,
		);
		expect(names()).toEqual([
			["row-badge-pr", "3 PRs, newest #412, checks failing"],
			["row-badge-commits", "2 commits"],
			["row-badge-alerts", "4 alerts"],
			["row-badge-agent", "Claude · opus"],
		]);
		expect(
			host.querySelector('[data-testid="row-badge-pr"]')?.textContent,
		).toBe("#412+2");
	});

	it("names one PR as a pull request, one commit and one alert in the singular", async () => {
		await draw(
			<RowBadges
				t={t({ pr: { number: 9, tone: "open" }, commits: 1 })}
				alerts={1}
			/>,
		);
		expect(names()).toEqual([
			["row-badge-pr", "Pull request #9, open"],
			["row-badge-commits", "1 commit"],
			["row-badge-alerts", "1 alert"],
		]);
	});

	it("leaves out a badge with nothing to say: no PR, no commits, no alerts, no agent", async () => {
		await draw(<RowBadges t={t({ commits: 0 })} alerts={0} />);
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
	it("names a service before a project, and draws nothing for neither", async () => {
		await draw(
			<RowPlace t={{ serviceName: "checkout-api", projectName: "shop" }} />,
		);
		const place = host.querySelector('[data-testid="row-place"]');
		expect([
			place?.getAttribute("aria-label"),
			place?.getAttribute("data-place"),
		]).toEqual(["Service checkout-api, project shop", "service"]);
		await draw(<RowPlace t={{ serviceName: null, projectName: "shop" }} />);
		expect(
			host
				.querySelector('[data-testid="row-place"]')
				?.getAttribute("aria-label"),
		).toBe("Project shop");
		await draw(<RowPlace t={{ serviceName: null, projectName: null }} />);
		expect(host.innerHTML).toBe("");
	});

	it("shows the project mark without a generic svg icon for a project thread, and puts the project mark before the service icon when a service thread has a projectName", async () => {
		await draw(
			<RowPlace
				t={{
					serviceName: null,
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
		expect(place.getAttribute("data-place")).toBe("project");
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

		await draw(
			<RowPlace
				t={{
					serviceName: "checkout-api",
					projectName: "acme/shop",
					repositoryId: "r1",
				}}
			/>,
		);
		await waitForMark();
		const svcWithProject = host.querySelector(
			'[data-testid="row-place"]',
		) as HTMLElement;
		expect(svcWithProject.getAttribute("aria-label")).toBe(
			"Service checkout-api, project acme/shop",
		);
		expect(svcWithProject.getAttribute("data-place")).toBe("service");
		expect(
			Array.from(
				svcWithProject.children,
				(el) => el.getAttribute("data-testid") ?? el.tagName.toLowerCase(),
			),
		).toEqual(["project-mark", "svg", "span"]);
		expect(svcWithProject.lastElementChild?.textContent).toBe("checkout-api");

		await draw(
			<RowPlace
				t={{
					serviceName: "checkout-api",
					projectName: null,
					repositoryId: null,
				}}
			/>,
		);
		const svcOnly = host.querySelector(
			'[data-testid="row-place"]',
		) as HTMLElement;
		expect(svcOnly.getAttribute("aria-label")).toBe("Service checkout-api");
		expect(svcOnly.querySelector('[data-testid="project-mark"]')).toBeNull();
		expect(
			Array.from(svcOnly.children, (el) => el.tagName.toLowerCase()),
		).toEqual(["svg", "span"]);
	});

	it("announces service and project together in aria-label without row-project-name, and keeps project-only and service-only labels single", async () => {
		await draw(
			<RowPlace
				t={{
					serviceName: "Checkout API",
					projectName: "acme/cart",
					repositoryId: "r1",
				}}
			/>,
		);
		await waitForMark();
		const both = host.querySelector('[data-testid="row-place"]') as HTMLElement;
		expect(both.getAttribute("aria-label")).toBe(
			"Service Checkout API, project acme/cart",
		);
		expect(
			both
				.querySelector('[data-testid="project-mark"]')
				?.getAttribute("aria-hidden"),
		).toBe("true");
		expect(both.querySelector('[data-testid="row-project-name"]')).toBeNull();

		await draw(
			<RowPlace
				t={{
					serviceName: null,
					projectName: "acme/cart",
					repositoryId: "r1",
				}}
			/>,
		);
		const projectOnly = host.querySelector(
			'[data-testid="row-place"]',
		) as HTMLElement;
		expect(projectOnly.getAttribute("aria-label")).toBe("Project acme/cart");
		expect(
			projectOnly.querySelector('[data-testid="row-project-name"]'),
		).toBeNull();

		await draw(
			<RowPlace
				t={{
					serviceName: "Checkout API",
					projectName: null,
					repositoryId: null,
				}}
			/>,
		);
		const serviceOnly = host.querySelector(
			'[data-testid="row-place"]',
		) as HTMLElement;
		expect(serviceOnly.getAttribute("aria-label")).toBe("Service Checkout API");
		expect(
			serviceOnly.querySelector('[data-testid="row-project-name"]'),
		).toBeNull();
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
