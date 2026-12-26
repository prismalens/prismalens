// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useMemo } from "react";
import type { ProjectFaces } from "@/components/shell/RowLines";
import { useAllRepositories } from "@/lib/api/hooks/use-repositories-orpc";
import { useHostImages } from "@/lib/api/hooks/use-sources-orpc";

/**
 * Reads each project's sign for the sidebar rows' badges and hands the map up; no logo while
 * "Images from the git host" is off. Loaded after first content (ThreadList).
 */
export function ProjectIconsFeed({
	onIcons,
}: {
	onIcons: (icons: ProjectFaces) => void;
}) {
	const { data, failure } = useAllRepositories();
	const images = useHostImages();
	const faces = useMemo<ProjectFaces | null>(
		() =>
			data || failure
				? new Map(
						(data?.data ?? []).map((r) => [
							r.id,
							{
								...(r.iconUrl && (images || r.sign?.kind === "picture")
									? { iconUrl: r.iconUrl }
									: {}),
								...(r.sign ? { sign: r.sign } : {}),
							},
						]),
					)
				: null,
		[data, failure, images],
	);
	useEffect(() => {
		if (faces) onIcons(faces);
	}, [faces, onIcons]);
	return null;
}
