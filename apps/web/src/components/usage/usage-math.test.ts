// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	agentGap,
	agentName,
	bucketLabel,
	cacheHitRate,
	costlessTurns,
	costPerMillion,
	costTotal,
	countOf,
	formatCost,
	formatCostTotal,
	formatEstimate,
	formatShare,
	formatTokens,
	formatUntil,
	listNames,
	paceElapsed,
	runOut,
	percentLeft,
	share,
	warnHint,
	formatResetAt,
	warnWindow,
	windowLabel,
} from "./usage-math";

describe("usage-math", () => {
	it("agentName returns known agent label or id when unknown", () => {
		expect(agentName("claude-code")).toBe("Claude Code");
		expect(agentName("codex")).toBe("Codex");
		expect(agentName("unknown-agent")).toBe("unknown-agent");
	});

	it("listNames formats names with conjunction", () => {
		expect(listNames(["Codex"])).toBe("Codex");
		expect(listNames(["Codex", "OpenCode"])).toBe("Codex and OpenCode");
		expect(listNames(["A", "B", "C"])).toBe("A, B, and C");
	});

	it("formatTokens formats token counts", () => {
		expect(formatTokens(840)).toBe("840");
		expect(formatTokens(12300)).toBe("12.3K");
		expect(formatTokens(1200000)).toBe("1.2M");
		expect(formatTokens(3000000000)).toBe("3B");
	});

	it("formatCost handles null, tiny amounts, and normal currency", () => {
		expect(formatCost(null)).toBe("Unpriced");
		expect(formatCost(0.005, "USD")).toBe("<$0.01");
		expect(formatCost(12.34, "USD")).toBe("$12.34");
	});

	it("costTotal adds reported to estimate, is null with neither, and costlessTurns leaves the estimated out", () => {
		const cost = {
			amount: 28.17,
			currency: "USD",
			estimate: 2.44,
			unpricedTurns: 5,
			estimatedTurns: 3,
		};
		expect(formatEstimate(costTotal(cost) ?? 0)).toBe("≈ $30.61");
		expect(costTotal({ ...cost, amount: null })).toBe(2.44);
		expect(costTotal({ ...cost, estimate: null })).toBe(28.17);
		expect(costTotal({ ...cost, amount: null, estimate: null })).toBeNull();
		expect(costTotal({ ...cost, amount: 0, estimate: null })).toBe(0);
		expect(costlessTurns(cost)).toBe(2);
	});

	it("costTotal rounds each to a cent before adding when both are at least a cent, and adds a smaller one as it is", () => {
		const of = (amount: number | null, estimate: number | null) => ({
			amount,
			estimate,
			currency: "USD",
			unpricedTurns: 0,
			estimatedTurns: 0,
		});
		expect(costTotal(of(28.174, 2.444))).toBe(30.61);
		expect(costTotal(of(0.004, 2.444))).toBe(0.004 + 2.444);
		expect(costTotal(of(2.444, 0.004))).toBe(2.444 + 0.004);
	});

	it("formatCostTotal reads Unpriced with neither, and marks ≈ only with an estimate", () => {
		const of = (amount: number | null, estimate: number | null) => ({
			amount,
			estimate,
			currency: "USD",
			unpricedTurns: 0,
			estimatedTurns: 0,
		});
		expect(formatCostTotal(of(null, null))).toBe("Unpriced");
		expect(formatCostTotal(of(4, null))).toBe("$4.00");
		expect(formatCostTotal(of(4, 2))).toBe("≈ $6.00");
		expect(formatCostTotal(of(null, 6))).toBe("≈ $6.00");
	});

	it("agentGap says Codex reports no cost or limits", () => {
		expect(agentGap("codex")).toBe("Reports no cost or limits");
	});

	it("share and formatShare compute and format proportions", () => {
		expect(share(0, 0)).toBe(0);
		expect(share(25, 100)).toBe(0.25);

		expect(formatShare(0)).toBe("0%");
		expect(formatShare(0.005)).toBe("<1%");
		expect(formatShare(0.42)).toBe("42%");
	});

	it("cacheHitRate calculates proportion of cache reads over total input", () => {
		expect(
			cacheHitRate({
				input: 100,
				output: 50,
				cacheRead: 0,
				cacheWrite: 0,
				total: 150,
			}),
		).toBe(null);

		expect(
			cacheHitRate({
				input: 100,
				output: 50,
				cacheRead: 100,
				cacheWrite: 0,
				total: 250,
			}),
		).toBe(0.5);
	});

	it("costPerMillion calculates cost per 1M tokens", () => {
		expect(costPerMillion(null, 1000)).toBe(null);
		expect(costPerMillion(10, 0)).toBe(null);
		expect(costPerMillion(5, 1_000_000)).toBe(5);
		expect(costPerMillion(15, 3_000_000)).toBe(5);
	});

	it("percentLeft clamps 100 - usedPercent to [0, 100]", () => {
		expect(percentLeft(null)).toBe(null);
		expect(percentLeft(30)).toBe(70);
		expect(percentLeft(-10)).toBe(100);
		expect(percentLeft(120)).toBe(0);
	});

	it("paceElapsed computes elapsed proportion with fixed now", () => {
		const now = Date.parse("2026-11-12T12:00:00.000Z");
		expect(paceElapsed(null, "2026-11-12T13:00:00.000Z", now)).toBe(null);
		expect(paceElapsed("daily", null, now)).toBe(null);

		// Daily window is 24 hours. Resets in 6 hours means 18 hours elapsed (75%).
		const resetsIn6Hours = new Date(now + 6 * 3600 * 1000).toISOString();
		expect(paceElapsed("daily", resetsIn6Hours, now)).toBe(0.75);
	});

	it("formatUntil produces human readable remaining duration", () => {
		const now = Date.parse("2026-11-12T12:00:00.000Z");
		const past = new Date(now - 1000).toISOString();
		expect(formatUntil(past, now)).toBe("now");

		const in12m = new Date(now + 12 * 60 * 1000).toISOString();
		expect(formatUntil(in12m, now)).toBe("12m");

		const in2h39m = new Date(now + (2 * 60 + 39) * 60 * 1000).toISOString();
		expect(formatUntil(in2h39m, now)).toBe("2h 39m");

		const in3d4h = new Date(
			now + (3 * 24 * 60 + 4 * 60) * 60 * 1000,
		).toISOString();
		expect(formatUntil(in3d4h, now)).toBe("3d 4h");
	});

	it("windowLabel returns formatted window name", () => {
		expect(windowLabel({ window: "session", type: null })).toBe(
			"Session, 5 hours",
		);
		expect(windowLabel({ window: "daily", type: null })).toBe("Daily");
		expect(
			windowLabel({ window: "model", type: "seven_day_claude_3_7_sonnet" }),
		).toBe("Weekly, Claude 3 7 sonnet");
		expect(windowLabel({ window: "model", type: null })).toBe("Weekly");
		expect(windowLabel({ window: null, type: "custom_quota" })).toBe(
			"Custom quota",
		);
	});

	it("bucketLabel formats day in UTC and hour locally", () => {
		// The runner's locale orders day and month; the UTC day must not shift.
		const utcDay = new Intl.DateTimeFormat(undefined, {
			day: "numeric",
			month: "short",
			timeZone: "UTC",
		}).format(Date.UTC(2026, 10, 12));
		expect(bucketLabel("2026-11-12", "day")).toBe(utcDay);
		expect(utcDay.split(/\W+/)).toContain("12");
		expect(utcDay).toMatch(/Nov/);
		// For hour, verify it parses and formats non-empty string
		const hourStr = bucketLabel("2026-11-12T14:00:00.000Z", "hour");
		expect(hourStr).toMatch(/^\d{2}:\d{2}$/);
	});

	it("countOf pluralizes words based on count", () => {
		expect(countOf(1, "turn")).toBe("1 turn");
		expect(countOf(3, "turn")).toBe("3 turns");
	});
});

describe("the composer's usage warning (#1101)", () => {
	const NOW = Date.parse("2026-11-12T10:00:00Z");
	const w = (
		window: "session" | "weekly",
		usedPercent: number | null,
		status: string | null,
		resetsInMin: number | null,
	) => ({
		window,
		type: window === "session" ? "five_hour" : "seven_day",
		usedPercent,
		status,
		resetsAt:
			resetsInMin === null
				? null
				: new Date(NOW + resetsInMin * 60_000).toISOString(),
	});

	it("warns on nothing while every window is under 90%", () => {
		expect(
			warnWindow([w("session", 89, "allowed", 60), w("weekly", 40, null, 3000)], NOW),
		).toBeNull();
	});

	it("warns at 90% and on the agent's own warning below it", () => {
		const near = w("weekly", 90, null, 3000);
		expect(warnWindow([w("session", 50, null, 60), near], NOW)).toBe(near);
		const warned = w("session", 70, "allowed_warning", 60);
		expect(warnWindow([warned], NOW)).toBe(warned);
	});

	it("picks a full window over a fuller-looking near one, as the Limited stop does", () => {
		const full = w("session", 80, "rejected", 60);
		expect(warnWindow([w("weekly", 99, null, 3000), full], NOW)).toBe(full);
	});

	it("picks the more used of two near windows", () => {
		const more = w("weekly", 96, null, 3000);
		expect(warnWindow([w("session", 91, null, 60), more], NOW)).toBe(more);
	});

	it("ignores a window whose reset has already passed", () => {
		expect(warnWindow([w("session", 100, "rejected", -1)], NOW)).toBeNull();
	});

	it("says the window, the share used and when it resets", () => {
		const hint = warnHint(w("session", 93.4, null, 74), NOW);
		expect(hint.startsWith("Session, 5 hours: 93% used, resets ")).toBe(true);
		expect(hint.endsWith(" (in 1h 14m)")).toBe(true);
		expect(warnHint(w("weekly", null, "rejected", null), NOW)).toBe(
			"Weekly: limit reached",
		);
	});
});

describe("runOut", () => {
	const T = Date.parse("2026-12-24T13:20:00.000Z");
	const at = (hours: number) => new Date(T + hours * 3_600_000).toISOString();

	it("says a window lasts to its reset when its average so far would not fill it", () => {
		// 20% in 46 of 168 hours: the other 80 points take 184 hours, past the reset in 122.
		expect(runOut(20, "weekly", at(122), T)).toEqual({ kind: "lasts" });
	});

	it("says when a window runs out at its average so far, and how long before its reset", () => {
		// 93% in 38 of 168 hours: 7 points left at 2.447 points an hour is 2h 52m.
		const r = runOut(93, "weekly", at(130), T);
		expect(r?.kind).toBe("runsOut");
		expect(Math.round((r as { inMs: number }).inMs / 60_000)).toBe(172);
		expect(Math.round((r as { beforeResetMs: number }).beforeResetMs / 3_600_000)).toBe(127);
	});

	it("gives nothing for a full, unused, unknown or unmeasured window", () => {
		expect(runOut(100, "session", at(1), T)).toBeNull();
		expect(runOut(0, "session", at(4.98), T)).toBeNull();
		expect(runOut(null, "session", at(2), T)).toBeNull();
		expect(runOut(40, null, at(2), T)).toBeNull();
		expect(runOut(40, "session", null, T)).toBeNull();
	});

	it("gives nothing once the window has reset", () => {
		expect(runOut(40, "session", at(0), T)).toBeNull();
		expect(runOut(40, "session", at(-1), T)).toBeNull();
	});
});

describe("formatResetAt", () => {
	// Local times, so the expected text holds in any zone the suite runs in.
	const now = new Date(2026, 10, 12, 10, 0).getTime();
	const at = (d: number, h: number, m = 0) =>
		new Date(2026, 10, d, h, m).toISOString();

	it("uses the app's clock, with the day when it is not today and no zone offset", () => {
		expect(formatResetAt(at(12, 14, 30), now)).toBe("14:30");
		const day = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(
			new Date(2026, 10, 14),
		);
		expect(formatResetAt(at(14, 9, 5), now)).toBe(`${day} 09:05`);
		// The date is in the reader's own order: "25 Nov 2026" or "Nov 25, 2026".
		const date = new Intl.DateTimeFormat(undefined, {
			dateStyle: "medium",
		}).format(new Date(2026, 10, 25));
		expect(formatResetAt(at(25, 8), now)).toBe(`${date} 08:00`);
	});
});
