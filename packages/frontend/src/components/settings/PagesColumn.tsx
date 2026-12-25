// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link, useLocation, useSearch } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useEffect } from "react";
import { BADGE_CLASS, BadgeFace } from "@/components/shell/NeedsBadge";
import { useThreadListModel } from "@/components/shell/ThreadList";
import { Button } from "@/components/ui/button";
import { needsWords } from "@/lib/thread-list";
import { threadLink } from "@/lib/thread-rows";
import { isAskStatus } from "@/lib/thread-status";
import { cn } from "@/lib/utils";
import { SectionList } from "./SettingsFrame";
import { FIRST_SETTINGS_TAB, type SettingsTab } from "./settings-sections";
import { useOpenPage } from "./use-hidden-pages";
import { useLeave } from "./use-leave";

/** The one left column of every managing page: Back, what waits for you, then Settings' pages. */
export function PagesColumn() {
	const leave = useLeave();
	const path = useLocation({ select: (l) => l.pathname });
	const tab = useSearch({ strict: false, select: (s) => s.tab }) as
		| SettingsTab
		| undefined;
	// A hidden page's address opens the first page, so that is the one lit.
	const open = useOpenPage(tab);
	const page = open === "waiting" ? tab : open;
	// A project and a schedule are opened from these pages' lists.
	const lit: SettingsTab = path.startsWith("/projects")
		? "projects"
		: path.startsWith("/schedules")
			? "triggers"
			: (page ?? FIRST_SETTINGS_TAB);
	return (
		<div
			className="relative flex w-60 shrink-0 xl:w-72 min-[1440px]:w-80 flex-col bg-sidebar after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-hairline"
			data-testid="pages-column"
		>
			<div
				data-title-row
				className="flex h-(--header-h) shrink-0 items-center gap-1 pr-2 pl-2"
			>
				<Button
					variant="text"
					size="sm"
					onClick={leave}
					data-testid="pages-back"
				>
					<ArrowLeft aria-hidden />
					Back
				</Button>
				<Waiting />
			</div>
			<SectionList current={lit} />
		</div>
	);
}

/** The sidebar's count of threads that wait for you; pressing it opens the most urgent one. */
function Waiting() {
	const { model, feed } = useThreadListModel();
	const ask = model.needs.find((n) => isAskStatus(n.info.status));
	const first = ask ?? model.needs[0];
	// An answer someone waits for can be past the first page, below newer threads that only want a look.
	const { fetchNextPage } = feed;
	const seeking =
		!ask && model.asksCount > 0 && feed.hasNextPage && !feed.isError;
	const seek = seeking && !feed.isFetching;
	useEffect(() => {
		if (seek) void fetchNextPage();
	}, [seek, fetchNextPage]);
	if (!model.needsCount || !first) return null;
	const face = (
		<BadgeFace count={model.needsCount} asks={model.asksCount > 0} />
	);
	// Until that thread is read, a press could only open the wrong one.
	if (seeking)
		return (
			<span
				role="img"
				aria-label={needsWords(model)}
				className={cn(BADGE_CLASS, "h-8 px-2 text-meta hover:bg-transparent")}
				data-testid="pages-needs"
			>
				{face}
			</span>
		);
	return (
		<Link
			{...threadLink(first.thread)}
			aria-label={`${needsWords(model)}, open the first`}
			className={cn(BADGE_CLASS, "h-8 px-2 text-meta")}
			data-testid="pages-needs"
		>
			{face}
		</Link>
	);
}
