// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type LimitWindow,
	type UsageBucket,
	type UsageTokens,
	type UsageWindow,
	usageWindowState,
} from "@prismalens/wire";
import { HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import { agentFacts } from "@/lib/agent-facts";
import { formatComingClock } from "@/lib/format-time";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** An agent id's name, or the id when the registry does not know it. */
export function agentName(id: string): string {
	const known = HARNESS_REGISTRY as Record<
		string,
		{ label: string } | undefined
	>;
	return known[id]?.label ?? id;
}

/** Names joined for a sentence: "Codex", "Codex and OpenCode". */
export function listNames(names: string[]): string {
	return new Intl.ListFormat("en", { type: "conjunction" }).format(names);
}

/** `840`, `12.3K`, `1.2M`, `3B`. */
export function formatTokens(n: number): string {
	const units: [number, string][] = [
		[1e9, "B"],
		[1e6, "M"],
		[1e3, "K"],
	];
	for (const [size, suffix] of units) {
		if (n >= size) {
			const v = n / size;
			const text = v >= 100 ? v.toFixed(0) : v.toFixed(1);
			return `${text.replace(/\.0$/, "")}${suffix}`;
		}
	}
	return String(Math.round(n));
}

/** A reported cost; null is "Unpriced", never $0. A cost under a cent reads `<$0.01`. */
export function formatCost(amount: number | null, currency = "USD"): string {
	if (amount === null) return "Unpriced";
	const money = new Intl.NumberFormat("en", {
		style: "currency",
		currency,
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	});
	if (amount > 0 && amount < 0.01) return `<${money.format(0.01)}`;
	return money.format(amount);
}

/**
 * What agents reported plus the estimate of the turns they didn't; null when there is neither.
 * Both are rounded first, so the two figures shown add up to the total shown.
 */
export function costTotal(cost: UsageBucket["cost"]): number | null {
	const { amount, estimate } = cost;
	if (amount === null || estimate === null) return amount ?? estimate;
	if (amount < 0.01 || estimate < 0.01) return amount + estimate;
	return (Math.round(amount * 100) + Math.round(estimate * 100)) / 100;
}

/** The combined cost as shown: `≈` only when an estimate is part of it. */
export function formatCostTotal(cost: UsageBucket["cost"]): string {
	const total = costTotal(cost);
	return total !== null && cost.estimate !== null
		? formatEstimate(total, cost.currency)
		: formatCost(total, cost.currency);
}

/** `≈ $2.44`: a cost worked out from list prices, or a total holding one. */
export const formatEstimate = (amount: number, currency?: string) =>
	`≈ ${formatCost(amount, currency)}`;

/** The turns neither an agent nor a price put a cost on. */
export const costlessTurns = (cost: UsageBucket["cost"]) =>
	cost.unpricedTurns - cost.estimatedTurns;

/** `part / whole`, 0 when the whole is 0. */
export function share(part: number, whole: number): number {
	return whole > 0 ? part / whole : 0;
}

/** A 0..1 share as `42%`; a share above 0 but under 1% reads `<1%`. */
export function formatShare(fraction: number): string {
	if (fraction > 0 && fraction < 0.01) return "<1%";
	return `${Math.round(fraction * 100)}%`;
}

/** Cache reads over all input read (fresh plus cached); null when no cache read was reported. */
export function cacheHitRate(tokens: UsageTokens): number | null {
	if (tokens.cacheRead === 0) return null;
	return tokens.cacheRead / (tokens.input + tokens.cacheRead);
}

/** Cost per million tokens; null when unpriced or no tokens. */
export function costPerMillion(
	amount: number | null,
	totalTokens: number,
): number | null {
	if (amount === null || totalTokens === 0) return null;
	return (amount / totalTokens) * 1e6;
}

/** `100 - usedPercent`, or null when the agent gave no percent. */
export function percentLeft(usedPercent: number | null): number | null {
	if (usedPercent === null) return null;
	return Math.max(0, Math.min(100, 100 - usedPercent));
}

export const WINDOW_MS: Record<LimitWindow, number> = {
	session: 5 * HOUR_MS,
	daily: DAY_MS,
	weekly: 7 * DAY_MS,
	monthly: 30 * DAY_MS,
	model: 7 * DAY_MS,
};

/** The share of the window already elapsed, 0..1; null without a reset time or a known length. */
export function paceElapsed(
	window: LimitWindow | null,
	resetsAt: string | null,
	now: number,
): number | null {
	if (!window || !resetsAt) return null;
	const left = Date.parse(resetsAt) - now;
	return Math.max(0, Math.min(1, 1 - left / WINDOW_MS[window]));
}

export type RunOut =
	{ kind: "lasts" } | { kind: "runsOut"; inMs: number; beforeResetMs: number };

/** At the window's average rate so far: lasts to the reset, or runs out how soon; null when unmeasurable. */
export function runOut(
	usedPercent: number | null,
	window: LimitWindow | null,
	resetsAt: string | null,
	now: number,
): RunOut | null {
	if (usedPercent === null || usedPercent <= 0 || usedPercent >= 100)
		return null;
	const elapsed = paceElapsed(window, resetsAt, now);
	if (!window || !resetsAt || !elapsed) return null;
	const elapsedMs = elapsed * WINDOW_MS[window];
	const toReset = Date.parse(resetsAt) - now;
	if (toReset <= 0) return null;
	const inMs = ((100 - usedPercent) / usedPercent) * elapsedMs;
	return inMs >= toReset
		? { kind: "lasts" }
		: { kind: "runsOut", inMs, beforeResetMs: toReset - inMs };
}

/** Time until a moment: `2h 39m`, `3d 4h`, `12m`; `now` once it has passed. */
export function formatUntil(iso: string, now: number): string {
	const ms = Date.parse(iso) - now;
	if (ms <= 0) return "now";
	const mins = Math.ceil(ms / 60_000);
	const d = Math.floor(mins / 1440);
	const h = Math.floor((mins % 1440) / 60);
	const m = mins % 60;
	if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
	if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
	return `${m}m`;
}

const WINDOW_WORD: Record<LimitWindow, string> = {
	session: "Session, 5 hours",
	daily: "Daily",
	weekly: "Weekly",
	monthly: "Monthly",
	model: "Weekly",
};

/** A window's name: "Session, 5 hours", "Weekly", "Weekly, Opus" for a per-model window. */
export function windowLabel(w: Pick<UsageWindow, "window" | "type">): string {
	if (w.window === "model") {
		const model = w.type?.replace(/^(seven_day|weekly)_?/, "");
		if (!model) return WINDOW_WORD.model;
		return `${WINDOW_WORD.model}, ${model.charAt(0).toUpperCase()}${model.slice(1).replaceAll("_", " ")}`;
	}
	if (w.window) return WINDOW_WORD[w.window];
	const words = (w.type ?? "Usage window").replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A bucket key on the chart: `12 Nov` for a UTC day, `14:00` local for an hour. */
export function bucketLabel(key: string, step: "hour" | "day"): string {
	if (step === "day")
		return new Intl.DateTimeFormat(undefined, {
			day: "numeric",
			month: "short",
			timeZone: "UTC",
		}).format(new Date(`${key}T00:00:00Z`));
	return new Intl.DateTimeFormat(undefined, {
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(new Date(key));
}

/** A model as the usage view names it: a turn that named none reads as such, not `unknown`. */
export const modelName = (model: string) =>
	model === "unknown" ? "Model not named" : model;

/** An agent's missing usage data in a few words; null when it reports all of it or is unknown. */
export function agentGap(id: string): string | null {
	const has = agentFacts(id)?.usageReports;
	if (!has) return null;
	if (has.length === 0) return "Tokens only";
	const missing = (["cost", "limits"] as const).filter((r) => !has.includes(r));
	if (missing.length === 0) return null;
	return `Reports no ${missing.join(" or ")}`;
}

/** A reset in the app's clock, local zone: `17:54` today, `Thu 17:54` this week, else with the date. */
export const formatResetAt = (iso: string, now: number): string =>
	formatComingClock(iso, now);

/** "1 turn", "3 turns". */
export function countOf(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

type Warnable = Pick<
	UsageWindow,
	"usedPercent" | "status" | "resetsAt" | "window" | "type"
>;

/**
 * The window the composer warns on before a turn: full beats near, then the
 * most used. The Limited stop's own rule (`usageWindowState`) decides both, and
 * a window whose reset has passed counts for neither; null when all have room.
 */
export function warnWindow<W extends Warnable>(
	windows: readonly W[],
	now: number,
): W | null {
	let worst: W | null = null;
	let rank = 0;
	for (const w of windows) {
		if (w.resetsAt && Date.parse(w.resetsAt) <= now) continue;
		const state = usageWindowState(w);
		const r = state === "full" ? 2 : state === "near" ? 1 : 0;
		if (
			r > rank ||
			(r > 0 && r === rank && (w.usedPercent ?? 0) > (worst?.usedPercent ?? 0))
		) {
			worst = w;
			rank = r;
		}
	}
	return worst;
}

/** The warning ring's hint: "Weekly: 94% used, resets Thu 17:54 (in 2d 3h)". */
export function warnHint(w: Warnable, now: number): string {
	const full = usageWindowState(w) === "full";
	const used =
		w.usedPercent === null
			? full
				? "limit reached"
				: "near the limit"
			: `${Math.round(w.usedPercent)}% used`;
	const reset = w.resetsAt
		? `, resets ${formatResetAt(w.resetsAt, now)} (in ${formatUntil(w.resetsAt, now)})`
		: "";
	return `${windowLabel(w)}: ${used}${reset}`;
}
