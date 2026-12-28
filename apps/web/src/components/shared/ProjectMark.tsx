// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type MarkProps,
	ProjectMarkView,
} from "@/components/shared/ProjectMarkView";
import { useHostImages } from "@/lib/api/hooks/use-sources-orpc";

export {
	monogramOf,
	ProjectMarkView,
} from "@/components/shared/ProjectMarkView";

/**
 * A project's face: the sign chosen for it, else its logo or its letter. With "Images from
 * the git host" off no logo is requested.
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
