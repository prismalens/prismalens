// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { MODEL_REPORT_KEYS } from "./investigation-values.js";

const REPORT_KEYS: ReadonlySet<string> = new Set(MODEL_REPORT_KEYS);

/** JSON carrying two or more of a retired report's own fields (#673 w8-14). */
function isReportShaped(body: string): boolean {
	const trimmed = body.trim();
	if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
	let keys: string[];
	try {
		const value: unknown = JSON.parse(trimmed);
		keys = value && typeof value === "object" ? Object.keys(value) : [];
	} catch {
		keys = Array.from(trimmed.matchAll(/"(\w+)"\s*:/g), (m) => m[1] ?? "");
	}
	return new Set(keys.filter((k) => REPORT_KEYS.has(k))).size >= 2;
}

/** A report cut off mid-object: it never closes, and opens with `summary` or names two report fields. */
function isCutReport(body: string): boolean {
	const trimmed = body.trim();
	if (!trimmed.startsWith("{") || trimmed.endsWith("}")) return false;
	if (/^\{\s*"summary"\s*:/.test(trimmed)) return true;
	const keys = Array.from(trimmed.matchAll(/"(\w+)"\s*:/g), (m) => m[1] ?? "");
	return new Set(keys.filter((k) => REPORT_KEYS.has(k))).size >= 2;
}

/** Where a retired report's JSON first starts in a step, fenced or bare, whole or cut off; -1 when none. */
export function reportDraftStart(text: string): number {
	const fences = Array.from(text.matchAll(/```(?:json)?[ \t]*\r?\n/gi), (m) => {
		const start = (m.index ?? 0) + m[0].length;
		const close = /^```[ \t]*$/m.exec(text.slice(start));
		const body = text.slice(start, close ? start + close.index : undefined);
		return isReportShaped(body) || isCutReport(body) ? (m.index ?? 0) : -1;
	});
	const bare = Array.from(text.matchAll(/^[ \t]*\{/gm), (m) => {
		const body = text.slice(m.index);
		return isReportShaped(body) || isCutReport(body) ? (m.index ?? 0) : -1;
	});
	const all = [...fences, ...bare].filter((i) => i >= 0);
	return all.length ? Math.min(...all) : -1;
}

/** The text with a retired report's JSON, which old transcripts may still hold, moved to `draft`. */
export function splitReportDraft(text: string): {
	text: string;
	draft?: string;
} {
	const drafts: string[] = [];
	let rest = "";
	let from = 0;
	for (const open of Array.from(text.matchAll(/```(?:json)?[ \t]*\r?\n/gi))) {
		const at = open.index ?? 0;
		if (at < from) continue;
		const start = at + open[0].length;
		for (const close of Array.from(
			text.slice(start).matchAll(/^```[ \t]*$/gm),
		)) {
			const end = start + (close.index ?? 0);
			if (!isReportShaped(text.slice(start, end))) continue;
			drafts.push(text.slice(start, end).trim());
			rest += text.slice(from, at);
			from = end + close[0].length;
			break;
		}
	}
	rest += text.slice(from);
	if (drafts.length === 0)
		for (const line of Array.from(rest.matchAll(/^[ \t]*\{/gm))) {
			if (!isReportShaped(rest.slice(line.index))) continue;
			drafts.push(rest.slice(line.index).trim());
			rest = rest.slice(0, line.index);
			break;
		}
	// A retired report's JSON cut off mid-block never closes; it folds all the same (#805).
	const cut = /```(?:json)?[ \t]*\r?\n(?![\s\S]*^```[ \t]*$)/im.exec(rest);
	if (cut && isCutReport(rest.slice(cut.index + cut[0].length))) {
		drafts.push(rest.slice(cut.index + cut[0].length).trim());
		rest = rest.slice(0, cut.index);
	}
	if (drafts.length === 0) return { text };
	return { text: rest.trim(), draft: drafts.join("\n\n") };
}
