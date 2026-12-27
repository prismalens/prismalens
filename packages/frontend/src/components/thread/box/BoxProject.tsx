// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/contracts";
import { FolderX, MessageSquare, Monitor } from "lucide-react";
import { fact } from "@/components/kit/fact";
import { focusable } from "@/components/kit/Menu";
import { Text } from "@/components/kit/Text";
import { GLYPH, GLYPH_COL } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { cn } from "@/lib/utils";
import { machineName } from "../panel/thread-details";
import type { useDetailsCard } from "../panel/use-details-card";
import { GitButton } from "./BoxGit";
import { SMALL } from "./BoxRow";
import type { DetailsBoxProps } from "./DetailsBox";

type Project = NonNullable<DetailsBoxProps["project"]>;

/** Which code this is, with the one Git step that comes next and the app its folder opens in. */
export function ProjectLine({
	project,
	context,
	card,
	live,
}: {
	project: Project | null;
	context: ThreadContext;
	card: ReturnType<typeof useDetailsCard>;
	live: boolean;
}) {
	return (
		<div className="flex h-7 min-w-0 cursor-grab items-center gap-1 pr-1 pl-2 active:cursor-grabbing touch:h-auto touch:min-h-11 touch:py-1">
			<ProjectName project={project} path={context.workspace?.cwd} />
			{card.repo && !card.repo.missing && <GitButton card={card} live={live} />}
			<Opener context={context} card={card} />
		</div>
	);
}

export function ProjectName({
	project,
	path,
}: {
	project: Project | null | undefined;
	path?: string | undefined;
}) {
	const name = project
		? (project.name.split("/").pop() ?? project.name)
		: "No project";
	return (
		<Hint label={project?.name ?? name} meta={path} side="left">
			<span
				ref={focusable}
				role="note"
				data-testid="details-place"
				data-part="project"
				data-is={project ? "project" : "none"}
				className="flex min-w-0 flex-1 items-center gap-2 rounded-control text-body text-text-1 outline-none focus-visible:ring-2 focus-visible:ring-accent"
				{...fact("folder")}
			>
				<span className={cn(GLYPH_COL, "text-text-3")} aria-hidden>
					{project ? (
						<ProjectMark
							name={project.name}
							iconUrl={project.iconUrl ?? null}
							sign={project.sign ?? null}
							size="row"
						/>
					) : (
						<MessageSquare className={GLYPH} />
					)}
				</span>
				<Text overflow="truncate" told>
					{name}
				</Text>
			</span>
		</Hint>
	);
}

/** The folder's app, or the icon that says why it can't be opened here. */
function Opener({
	context,
	card,
}: {
	context: ThreadContext;
	card: ReturnType<typeof useDetailsCard>;
}) {
	if (card.folder) return card.folder;
	const gone = card.repo?.missing;
	if (!gone && context.machine.isHost) return null;
	const Icon = gone ? FolderX : Monitor;
	const says = gone
		? "The folder was removed"
		: `On another computer: ${machineName(context)}`;
	return (
		<Hint label={says} side="bottom">
			<span
				ref={focusable}
				role="img"
				aria-label={says}
				data-testid="details-elsewhere"
				data-part="open"
				data-is={gone ? "gone" : "elsewhere"}
				className={cn(
					SMALL,
					"w-7 hover:bg-transparent",
					gone ? "text-warn" : "text-text-3",
				)}
				{...(gone ? {} : fact("host"))}
			>
				<Icon className="size-3.5" />
			</span>
		</Hint>
	);
}
