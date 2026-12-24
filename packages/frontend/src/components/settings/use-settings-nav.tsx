// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useAppsDoor } from "@/lib/api/hooks/use-tool-clients-orpc";
import { SETTINGS_NAV, type SettingsTab } from "./settings-sections";

/** The pages this browser may open: Connected apps stays out until outside apps are switched on. */
export function useSettingsNav() {
	const { shown, waiting } = useAppsDoor();
	return {
		shows: (tab: SettingsTab) => tab !== "apps" || shown,
		groups: shown
			? SETTINGS_NAV
			: SETTINGS_NAV.map(({ group, pages }) => ({
					group,
					pages: pages.filter((p) => p.tab !== "apps"),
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
