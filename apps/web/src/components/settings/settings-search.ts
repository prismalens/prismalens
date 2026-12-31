// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@prismalens/wire";
import type { PreviewId } from "@prismalens/wire/config/previews";
import { allSettings, settingOf } from "@/components/kit/registry";
import { previewIsOn } from "@/lib/api/hooks/use-previews-orpc";
import { desktopBridge } from "@/lib/desktop";
import { shortcuts } from "@/lib/shortcuts";
import { idleCompactionApplies } from "./ConversationSettings";
import type { SettingsTab } from "./settings-sections";
import { hiddenPages } from "./use-hidden-pages";

/** One search result: a setting's page, the row's anchor, its name and one plain sentence. */
export interface SettingResult {
	tab: SettingsTab;
	/** The row's or group's test id, which is also its anchor; absent opens the page's top. */
	anchor?: string;
	name: string;
	sentence: string;
	/** Other words a person might type for it. */
	also?: string;
	/** The preview it belongs to; left out while that is off. */
	preview?: PreviewId;
}

/** Each page's own name, lowercased, so a query naming a page ranks its rows first; in page order. */
const PAGE_WORDS: Record<SettingsTab, string> = {
	general: "general",
	projects: "projects",
	pullRequests: "pull requests",
	triggers: "schedules",
	models: "models",
	permissions: "permissions",
	organizer: "organizer limits",
	agent: "agents",
	tools: "tools",
	apps: "connected apps",
	appearance: "appearance",
	notifications: "notifications",
	shortcuts: "keyboard shortcuts",
	browser: "browser",
	usage: "usage",
	runs: "runs",
	gitHosts: "git hosts",
	devices: "devices",
	telemetry: "usage data",
	previews: "previews",
	about: "about",
};
const PAGE_ORDER = Object.keys(PAGE_WORDS) as SettingsTab[];

/**
 * What search lists (#1101 cat 18): every registered setting, in page order,
 * then every key from the keyboard, then each preview. Nothing here is hand-kept.
 */
export function settingRows(
	previews: readonly Preview[] = [],
): SettingResult[] {
	const settings = allSettings()
		.map((s, i) => ({ s, i }))
		.sort(
			(a, b) =>
				PAGE_ORDER.indexOf(a.s.page) - PAGE_ORDER.indexOf(b.s.page) ||
				a.i - b.i,
		)
		.map(({ s }) => ({
			tab: s.page,
			anchor: s.anchor,
			name: s.label,
			sentence: s.sentence,
			also: s.also,
			preview: s.preview,
		}));
	const keys = shortcuts().map((s) => ({
		tab: "shortcuts" as const,
		anchor: `shortcut-${s.id}`,
		name: s.label,
		sentence: s.fixed
			? "Keyboard shortcut, fixed."
			: s.keys
				? "Keyboard shortcut; remap it."
				: "Keyboard shortcut; set its keys.",
		also: `shortcut key keyboard ${s.keys}`,
	}));
	const switches = previews.map((p) => ({
		tab: "previews" as const,
		anchor: `preview-row-${p.id}`,
		name: p.label,
		sentence: p.sentence,
		also: "preview unfinished try",
	}));
	return [...settings, ...keys, ...switches];
}

/**
 * Rows whose name, sentence or other words hold every word of the query. A row
 * on a page the query names comes first, then one whose name holds it.
 */
export function searchSettings(
	query: string,
	previews: readonly Preview[] = [],
	index: readonly SettingResult[] = settingRows(previews),
): SettingResult[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	const hay = (s: SettingResult) =>
		`${s.name} ${s.sentence} ${s.also ?? ""}`.toLowerCase();
	const first = words[0] as string;
	const score = (s: SettingResult) =>
		(PAGE_WORDS[s.tab].includes(first) ? 2 : 0) +
		(s.name.toLowerCase().includes(first) ? 1 : 0);
	// Rows their page leaves out here, so a result never opens a page without its row.
	const hidden = new Set([
		...(desktopBridge()?.keepAwake
			? []
			: [settingOf("general.keepAwake").anchor]),
		...(idleCompactionApplies() ? [] : [settingOf("agent.compactIdle").anchor]),
	]);
	const pages = hiddenPages(previews);
	return index
		.filter((s) => !hidden.has(s.anchor) && !pages.has(s.tab))
		.filter((s) => !s.preview || previewIsOn(previews, s.preview))
		.filter((s) => words.every((w) => hay(s).includes(w)))
		.map((s, i) => ({ s, i, score: score(s) }))
		.sort((a, b) => b.score - a.score || a.i - b.i)
		.map((r) => r.s);
}
