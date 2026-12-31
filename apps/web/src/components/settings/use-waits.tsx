// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useAppsWaiting } from "@/lib/api/hooks/use-tool-clients-orpc";
import type { SettingsTab } from "./settings-sections";

/** How many things wait for the person on a page. */
export function useWaits() {
	const apps = useAppsWaiting();
	return (tab: SettingsTab) => (tab === "apps" ? apps : 0);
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
