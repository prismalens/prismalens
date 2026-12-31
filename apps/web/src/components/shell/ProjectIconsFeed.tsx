// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useMemo } from "react";
import { useAllRepositories } from "@/lib/api/hooks/use-repositories-orpc";
import { useHostImages } from "@/lib/api/hooks/use-sources-orpc";

/**
 * Reads each project's logo by repository id for the sidebar rows' badges and hands the map up;
 * none while "Images from the git host" is off. Loaded after first content (ThreadList).
 */
export function ProjectIconsFeed({
	onIcons,
}: {
	onIcons: (icons: ReadonlyMap<string, string>) => void;
}) {
	const { data } = useAllRepositories();
	const images = useHostImages();
	const icons = useMemo(
		() =>
			new Map(
				images
					? (data?.data ?? []).flatMap((r) =>
							r.iconUrl ? [[r.id, r.iconUrl] as const] : [],
						)
					: [],
			),
		[data, images],
	);
	useEffect(() => onIcons(icons), [icons, onIcons]);
	return null;
}
