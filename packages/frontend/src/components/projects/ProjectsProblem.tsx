// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Problem } from "@/components/shared/State";
import type { RepositoriesFailure } from "@/lib/api/hooks/use-repositories-orpc";

/** The one way a `useAllRepositories` caller reports a failed read, with its Retry. */
export function ProjectsProblem({
	failure,
	className,
}: {
	failure: RepositoriesFailure | null;
	className?: string;
}) {
	if (!failure) return null;
	return (
		<Problem
			className={className}
			text={
				failure.partial
					? "Couldn't load every project."
					: "Projects did not load."
			}
			onRetry={failure.retry}
		/>
	);
}
