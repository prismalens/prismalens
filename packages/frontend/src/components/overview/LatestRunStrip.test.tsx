// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LatestRunStrip } from "./LatestRunStrip";
import type { Overview } from "./use-overview";
import { WhyCard } from "./WhyCard";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/run/RunsMenu", () => ({ RunsMenu: () => null }));
vi.mock("@/components/incidents/RunTree", () => ({ RunDot: () => null }));
vi.mock("@/components/incidents/run-facts", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/components/incidents/run-facts")
	>()),
	runElapsed: () => 0,
	runTimed: () => false,
	useRunAgentModel: () => ({ agent: "Claude Code", model: "haiku" }),
}));
vi.mock("@/lib/api/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks")>()),
	useHarnesses: () => ({ data: undefined }),
}));

const latest = {
	id: "run-2",
	kind: "investigation",
	status: "running",
	createdAt: "2026-10-13T00:00:00Z",
};

const overview = (latestText: string) =>
	({
		record: { incident: { id: "inc-4" }, runs: [latest] },
		latest,
		latestRun: {
			investigation: null,
			state: "working",
			awaiting: false,
			asks: [],
			events: [],
			latestText,
			stopRequested: false,
			stop: () => undefined,
		},
	}) as unknown as Overview;

describe("an agent exit on the overview (#1334 L3)", () => {
	const failed = (cause = "agent_exit") => {
		const o = overview("");
		const run = {
			...latest,
			status: "failed",
			endReason: "interrupted",
			error: "boom",
			cut: { turnId: "t-1", cause },
		};
		return {
			...o,
			report: null,
			reported: null,
			latest: run,
			record: { incident: { id: "inc-4" }, runs: [run] },
			latestRun: { ...o.latestRun, state: "failed", investigation: run },
		} as unknown as Overview;
	};

	it("the strip and the Why card say its agent exited, not that PrismaLens restarted", () => {
		const strip = renderToStaticMarkup(
			createElement(LatestRunStrip, { o: failed() }),
		);
		expect(strip).toContain("Claude Code exited");
		expect(strip).not.toContain("PrismaLens restarted");
		const why = renderToStaticMarkup(
			createElement(WhyCard, { o: failed(), onInvestigate: vi.fn() }),
		);
		expect(why).toContain("was interrupted when its agent exited");
		expect(why).not.toContain("PrismaLens restarted");
	});

	it.each([
		[
			"sign_in",
			"Claude Code&#x27;s sign-in expired",
			"its agent&#x27;s sign-in expired",
		],
		["sleep", "The computer went to sleep", "the computer went to sleep"],
		[
			"reopen",
			"Claude Code could not reopen the conversation",
			"its agent could not reopen the conversation",
		],
	] as const)(
		"the strip and the Why card name a %s cut (#1334 L3)",
		(cause, sentence, when) => {
			const strip = renderToStaticMarkup(
				createElement(LatestRunStrip, { o: failed(cause) }),
			);
			expect(strip).toContain(sentence);
			const why = renderToStaticMarkup(
				createElement(WhyCard, { o: failed(cause), onInvestigate: vi.fn() }),
			);
			expect(why).toContain(`was interrupted when ${when}`);
		},
	);

	it.each(["sign_in", "sleep", "reopen"] as const)(
		"a %s cut never reads PrismaLens restarted on the strip or Why card (#1334 L3)",
		(cause) => {
			const strip = renderToStaticMarkup(
				createElement(LatestRunStrip, { o: failed(cause) }),
			);
			expect(strip).not.toContain("PrismaLens restarted");
			const why = renderToStaticMarkup(
				createElement(WhyCard, { o: failed(cause), onInvestigate: vi.fn() }),
			);
			expect(why).not.toContain("PrismaLens restarted");
		},
	);
});

describe("LatestRunStrip (#673 w9-2)", () => {
	it("Given the agent's message has inline Markdown, Then the one-line preview reads plain", () => {
		const html = renderToStaticMarkup(
			createElement(LatestRunStrip, {
				o: overview("Checking `booklogr-api` with **docker inspect**"),
			}),
		);
		expect(html).toContain("Checking booklogr-api with docker inspect");
		expect(html).not.toContain("`");
	});
});

describe("LatestRunStrip after a restart (#981)", () => {
	const restart = {
		kind: "operator_message",
		via: { restart: { stoppedAt: "a", resumedAt: "b", by: "auto" } },
	};
	const render = (o: Overview) =>
		renderToStaticMarkup(createElement(LatestRunStrip, { o }));

	it("reads Resumed after PrismaLens restarted on a live run whose latest message is a restart", () => {
		const o = overview("Working");
		(o.latestRun as unknown as { events: unknown[] }).events = [restart];
		expect(render(o)).toContain("Resumed after PrismaLens restarted");
	});

	it("says a live run was continued after its agent exited, or resumed by you, when the restart record says so (#1334 L3)", () => {
		const exit = (by: "auto" | "operator") => ({
			kind: "operator_message",
			via: {
				restart: { stoppedAt: "a", resumedAt: "b", by, cause: "agent_exit" },
			},
		});
		const o = overview("Working");
		(o.latestRun as unknown as { events: unknown[] }).events = [exit("auto")];
		expect(render(o)).toContain("Continued after its agent exited");
		(o.latestRun as unknown as { events: unknown[] }).events = [
			exit("operator"),
		];
		expect(render(o)).toContain("Resumed by you after its agent exited");
	});

	it("reads a turn its agent's exits left cut as an exit, though the row names no end reason (#1334 L3)", () => {
		const o = overview("");
		o.latestRun = {
			...o.latestRun,
			state: "failed",
			investigation: {
				endReason: null,
				error: "boom",
				cut: { turnId: "t-2", cause: "agent_exit" },
			},
		} as unknown as Overview["latestRun"];
		expect(render(o)).toContain("Claude Code exited");
	});

	it("reads Working once a later message is the operator's own", () => {
		const o = overview("Checking the pool");
		(o.latestRun as unknown as { events: unknown[] }).events = [
			restart,
			{ kind: "operator_message" },
		];
		expect(render(o)).toContain("Checking the pool");
		expect(render(o)).not.toContain("Resumed after PrismaLens restarted");
	});

	it("reads Interrupted, not resumed with the reason on an interrupted run", () => {
		const o = overview("");
		const error =
			"Not resumed: Codex isn't signed in on studio-mac. Sign in there, then resume.";
		o.latestRun = {
			...o.latestRun,
			state: "failed",
			investigation: {
				endReason: "interrupted",
				error,
				cut: { turnId: "t-0", cause: "restart" },
			},
		} as unknown as Overview["latestRun"];
		expect(render(o)).toContain(
			"Interrupted, not resumed: Codex isn&#x27;t signed in on studio-mac. Sign in there, then resume.",
		);
	});

	it("drops the reason on a phone, which the Next card carries, so the run name reads whole (#1010 N6)", () => {
		const o = overview("");
		o.latestRun = {
			...o.latestRun,
			state: "failed",
			investigation: {
				endReason: "interrupted",
				error: "Not resumed: PrismaLens stopped again.",
				cut: { turnId: "t-0", cause: "restart" },
			},
		} as unknown as Overview["latestRun"];
		expect(render(o)).toMatch(
			/class="[^"]*max-md:hidden[^"]*" data-testid="latest-run-detail"/,
		);
	});
});

describe("WhyCard preRun coverage (#848 case 14)", () => {
	it("renders why-coverage when preRun is non-null, and omits it when null", () => {
		const withPreRun = {
			...overview("test"),
			report: null,
			latest,
			latestRun: {
				...overview("test").latestRun,
				investigation: {
					preRun: {
						state: "ready",
						fetchedAt: "2026-10-25T00:00:00Z",
						window: {
							start: "2026-10-25T00:00:00Z",
							end: "2026-10-25T01:00:00Z",
						},
						notConfigured: [],
						runbooks: [],
						files: [],
						sources: [],
						checkoutsSkipped: [],
					},
				},
			},
		} as unknown as Overview;

		const htmlWith = renderToStaticMarkup(
			createElement(WhyCard, {
				o: withPreRun,
				onInvestigate: vi.fn(),
			}),
		);
		expect(htmlWith).toContain('data-testid="why-coverage"');

		const withoutPreRun = {
			...overview("test"),
			report: null,
			latest,
			latestRun: {
				...overview("test").latestRun,
				investigation: null,
			},
		} as unknown as Overview;

		const htmlWithout = renderToStaticMarkup(
			createElement(WhyCard, {
				o: withoutPreRun,
				onInvestigate: vi.fn(),
			}),
		);
		expect(htmlWithout).not.toContain('data-testid="why-coverage"');
	});
});
