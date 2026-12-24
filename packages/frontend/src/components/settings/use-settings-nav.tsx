// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useAppsDoor } from "@/lib/api/hooks/use-tool-clients-orpc";
import { SETTINGS_NAV, type SettingsTab } from "./settings-sections";
import { useHiddenPages } from "./use-hidden-pages";

/** The pages this browser may open: an off preview's stay out, and Connected apps until outside apps are switched on. */
export function useSettingsNav() {
	const { shown, waiting } = useAppsDoor();
	const hidden = useHiddenPages();
	const shows = (tab: SettingsTab) =>
		!hidden.has(tab) && (tab !== "apps" || shown);
	return {
		shows,
		groups: SETTINGS_NAV.map(({ group, pages }) => ({
			group,
			pages: pages.filter((p) => shows(p.tab)),
		})),
		/** What waits for the person on a page. */
		waits: (tab: SettingsTab) => (tab === "apps" ? waiting : 0),
	};
}

export function WaitsMark({ count }: { count: number }) {
	if (!count) return null;
	return (
		<span
			className="ml-auto inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-warn px-1 text-meta font-semibold text-canvas tabular-nums"
			data-testid="settings-waits"
		>
			{count}
			<span className="sr-only"> waiting for you</span>
		</span>
	);
}
