// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@prismalens/contracts";
import { previewIsOn, usePreviews } from "@/lib/api/hooks/use-previews-orpc";
import { useRead } from "@/lib/api/read";
import { SETTINGS_SECTIONS, type SettingsTab } from "./settings-sections";

/** The pages no list, search or address shows: an off preview's own, and Previews when there are none. */
export function hiddenPages(
	previews: readonly Preview[] | undefined,
): ReadonlySet<SettingsTab> {
	return new Set(
		SETTINGS_SECTIONS.filter((s) =>
			s.tab === "previews"
				? !previews?.length
				: s.preview && !previewIsOn(previews, s.preview),
		).map((s) => s.tab),
	);
}

export const useHiddenPages = (): ReadonlySet<SettingsTab> =>
	hiddenPages(usePreviews().data);

/** The page an address opens: itself, nothing for one that is hidden, or `waiting` until the server has said. */
export function useOpenPage(
	picked: SettingsTab | undefined,
): SettingsTab | undefined | "waiting" {
	const previews = useRead("previews", usePreviews());
	const list = previews.status === "ready" ? previews.data : undefined;
	if (!picked || !hiddenPages(list).has(picked)) return picked;
	if (previews.status === "loading") return "waiting";
	// The list didn't load: its own page says so and offers to try again.
	return picked === "previews" && previews.status === "failed"
		? picked
		: undefined;
}
