// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type MarkProps,
	ProjectMarkView,
} from "@/components/shared/ProjectMarkView";
import { useHostImages } from "@/lib/api/hooks/use-app-settings-orpc";

export {
	monogramOf,
	ProjectMarkView,
} from "@/components/shared/ProjectMarkView";

/**
 * A project's face: its logo, else a monogram on a surface step. With
 * "Images from the git host" off it is always the monogram, so no image is requested.
 */
export function ProjectMark({
	images,
	...props
}: MarkProps & {
	/** Overrides the setting, for callers that already read it. */
	images?: boolean;
}) {
	const setting = useHostImages();
	return <ProjectMarkView {...props} images={images ?? setting} />;
}
