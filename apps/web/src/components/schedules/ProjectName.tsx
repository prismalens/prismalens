// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { NoProjectSign } from "@/components/kit/signs";
import { Hint } from "@/components/shared/Hint";
import { MARK_SIZE } from "@/components/shared/mark-size";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { cn } from "@/lib/utils";

/** A project's name without its owner. */
export const shortProject = (name: string) =>
	name.slice(name.lastIndexOf("/") + 1) || name;

/** A project's mark, or the shape for none. */
export function ProjectBadge({
	name,
	iconUrl,
}: {
	name: string | null;
	iconUrl?: string | null;
}) {
	return name === null ? (
		<NoProjectSign
			aria-hidden
			className={cn(MARK_SIZE.page, "shrink-0 text-text-3")}
		/>
	) : (
		<ProjectMark name={name} iconUrl={iconUrl} size="page" />
	);
}

/** A project's mark and name; the owner is in the hint. */
export function ProjectName({
	name,
	iconUrl,
	className,
}: {
	name: string | null;
	iconUrl?: string | null;
	className?: string;
}) {
	const words = name ?? "No project";
	return (
		<Hint label={words} when={shortProject(words) !== words}>
			<span
				className={cn("inline-flex min-w-0 items-center gap-1.5", className)}
			>
				<ProjectBadge name={name} iconUrl={iconUrl} />
				<span className="min-w-0 truncate">{shortProject(words)}</span>
			</span>
		</Hint>
	);
}
