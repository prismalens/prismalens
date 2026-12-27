// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FolderGit2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { ProjectName } from "./BoxProject";
import { BoxWait } from "./BoxRow";
import { useBoxPrefs } from "./box-prefs";
import type { DetailsBoxProps } from "./DetailsBox";

/**
 * The box until its first reads are in: the project's name where the page knows it, else one grey
 * line. It promises no more, since a row with nothing to say would take its place away again.
 */
export function BoxStandIn({
	className,
	project,
}: {
	className?: string | undefined;
	project?: DetailsBoxProps["project"];
}) {
	const { shows } = useBoxPrefs();
	if (!shows("project")) return null;
	return (
		<section
			aria-label="Details"
			aria-busy
			data-testid="details-card"
			className={cn("flex flex-col overflow-hidden py-1.5", className)}
		>
			<div className="px-1.5" data-part="box" data-is="loading">
				{project ? (
					<div className="flex h-7 min-w-0 items-center pr-1 pl-2 touch:h-auto touch:min-h-11 touch:py-1">
						<ProjectName project={project} />
					</div>
				) : (
					<BoxWait icon={FolderGit2} />
				)}
			</div>
		</section>
	);
}
