// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import type { SettingEntry } from "./setting-form";

/** A value as a person reads it: On, an option's words, a number with its unit. */
export function valueWord(s: SettingEntry, value: unknown): string {
	if (typeof value === "boolean") return value ? "On" : "Off";
	const option = s.options?.find((o) => o.value === value);
	if (option) return option.label;
	if (typeof value === "number" && s.control?.kind === "number")
		return [value.toLocaleString("en"), s.control.unit]
			.filter(Boolean)
			.join(" ");
	return String(value);
}

/** A failed save: what was asked for, where it reads as words, and why it was not taken. */
export function notSaved(s: SettingEntry, asked: unknown, why: string): string {
	const said =
		typeof asked === "boolean" ||
		typeof asked === "number" ||
		s.options?.some((o) => o.value === asked) ||
		(typeof asked === "string" && s.control?.kind === "text");
	const reason = why.replace(/\.$/, "");
	return said
		? `Not saved: ${valueWord(s, asked)}. ${reason}`
		: `Not saved. ${reason}`;
}

/** The default under the name: its value once the setting differs from it, or what it follows. */
export function defaultWord(s: SettingEntry, changed: boolean): string {
	if ("follows" in s.default) return `Default ${s.default.follows}`;
	if (!changed) return "Default";
	const { value } = s.default;
	// The field beside it already carries the unit.
	return `Default ${DEFAULT_WORDS[s.id] ?? (typeof value === "number" && !s.options ? value.toLocaleString("en") : valueWord(s, value))}`;
}

/** Defaults whose stored value is a code no option list spells out. */
const DEFAULT_WORDS: Readonly<Record<string, string>> = {
	"general.openFilesIn": "System default",
	"models.newThread": "the first agent that can run",
	"runs.workspaceRetention": "Until you remove them",
};

/** Where a change shows, in effect: which devices, which computer, which agent. */
function scopeWord(s: SettingEntry): string {
	if (s.scope === "agent") return "Each agent";
	if (s.scope === "device")
		return s.store.kind === "file" || s.store.kind === "os"
			? "This computer"
			: "This browser";
	return "Every device";
}

/** Its scope, and what may set its own value over it. */
export const reachWord = (s: SettingEntry): string =>
	s.overriddenBy
		? `${scopeWord(s)} · A ${s.overriddenBy} can differ`
		: scopeWord(s);

/** The agents a per-agent value is set for, by name. */
export function agentsSet(value: unknown): { id: HarnessId; label: string }[] {
	if (typeof value !== "object" || value === null) return [];
	const ids = Array.isArray(value)
		? value.map(String)
		: Object.entries(value)
				.filter(([, v]) => v !== null && v !== false)
				.map(([k]) => k);
	return ids.flatMap((id) => {
		const agent = HARNESS_REGISTRY[id as HarnessId];
		return agent ? [{ id: id as HarnessId, label: agent.label }] : [];
	});
}

/** A failed number or text, in words that say what is allowed; null when it holds. */
export function invalidWhy(s: SettingEntry, typed: string): string | null {
	const c = s.control;
	if (c?.kind !== "number" || typed === "") return null;
	const n = Number(typed);
	if (Number.isInteger(n) && n >= c.min && n <= c.max) return null;
	return `Not saved. Use ${c.min.toLocaleString("en")} to ${c.max.toLocaleString("en")}`;
}
