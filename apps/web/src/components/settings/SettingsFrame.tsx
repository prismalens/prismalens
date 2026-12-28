// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Help } from "@/components/kit/Help";
import { useLandOnHash } from "@/hooks/use-land-on-hash";
import { usePageTitle } from "@/hooks/use-page-title";
import { cn } from "@/lib/utils";
import { BackMark, PageActionsSlot, PageTop } from "./PageTop";
import {
	SettingsResults,
	SettingsSearchBox,
	useSettingsQuery,
} from "./SettingsSearch";
import { type SettingsTab, shownNav } from "./settings-sections";
import { useHiddenPages } from "./use-hidden-pages";
import { useWaits, WaitsMark } from "./use-waits";

/** One Settings page: its heading, then its rows, or what the search found. */
export function SettingsFrame({
	title,
	intro,
	actions,
	wide,
	lane,
	children,
}: {
	title: string;
	intro?: string;
	actions?: ReactNode;
	/** Master-detail pages take the room beside the list (#848). */
	wide?: boolean;
	/** A list of things, at the width every list of the app has. */
	lane?: boolean;
	children: ReactNode;
}) {
	const query = useSettingsQuery();
	usePageTitle(`${title}, Settings`);
	const frame = useLandOnHash();
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	return (
		<div
			className="h-full overflow-y-auto bg-canvas"
			ref={frame}
			data-testid="settings-frame"
		>
			<div
				className={cn(
					"mx-auto w-full px-4 pb-12",
					wide ? "max-w-[64rem]" : lane ? "max-w-(--lane-w)" : "max-w-[42rem]",
				)}
			>
				<PageTop
					title={query ? "Results" : title}
					titleTestId="settings-title"
					back={
						// Exact, or the router calls Back the current page.
						<Link
							to="/settings"
							activeOptions={{ exact: true, includeSearch: true }}
						>
							<BackMark />
						</Link>
					}
					help={intro && !query && <Help about={title} text={intro} />}
				>
					<SavedMark />
					{actions}
					<span ref={setSlot} className="contents" />
				</PageTop>
				{query ? (
					<SettingsResults query={query} />
				) : (
					<PageActionsSlot value={slot}>{children}</PageActionsSlot>
				)}
			</div>
		</div>
	);
}

/** How long the saved mark stays after a change lands. */
const SAVED_MS = 2500;

/**
 * A tick and "Saved" for a moment after any change on the page lands, so a
 * toggle or a picker confirms itself (#1101 cold start).
 */
function SavedMark() {
	const client = useQueryClient();
	const [at, setAt] = useState(0);
	useEffect(
		() =>
			client.getMutationCache().subscribe((e) => {
				if (
					e.type === "updated" &&
					e.mutation.state.status === "success" &&
					!e.mutation.meta?.notASave
				)
					setAt(Date.now());
			}),
		[client],
	);
	useEffect(() => {
		if (!at) return;
		const t = window.setTimeout(() => setAt(0), SAVED_MS);
		return () => window.clearTimeout(t);
	}, [at]);
	return (
		<span
			role="status"
			className={cn(
				"inline-flex items-center gap-1 text-meta text-text-2 transition-opacity duration-(--dur-fast)",
				at ? "opacity-100" : "opacity-0",
			)}
			data-testid="settings-saved"
		>
			{at ? (
				<>
					<Check aria-hidden className="size-3.5 text-ok" />
					Saved
				</>
			) : null}
		</span>
	);
}

/** Every Settings page, flat under plain headings, beside whichever managing page is open. */
export function SectionList({ current }: { current?: SettingsTab }) {
	const query = useSettingsQuery();
	const waits = useWaits();
	// Results stand where the page was, so no page is the open one.
	const open = query ? undefined : current;
	const hidden = useHiddenPages();
	return (
		<nav
			className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-6"
			aria-label="Settings sections"
			data-testid="settings-sections"
		>
			<SettingsSearchBox query={query} />
			{shownNav(hidden).map(({ group, pages }) => (
				<section
					key={group}
					aria-label={group}
					className="relative mt-3 grid gap-0.5 pt-4 before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-hairline first-of-type:mt-4 first-of-type:pt-0 first-of-type:before:hidden"
				>
					<h2 className="px-3 text-body font-semibold text-text-1">{group}</h2>
					{pages.map(({ tab, label }) => (
						<Link
							key={tab}
							to="/settings"
							search={{ tab }}
							// Exact, so the router leaves a page unlit while a search is on.
							activeOptions={{ exact: true, includeSearch: true }}
							aria-current={open === tab ? "page" : undefined}
							data-testid={`settings-nav-${tab}`}
							className={cn(
								"flex min-h-8 min-w-0 items-center rounded-control px-3 text-body text-text-2 transition-colors duration-(--dur-instant) hover:bg-surface-2 hover:text-text-1",
								open === tab &&
									"bg-surface-3 font-medium text-text-1 hover:bg-surface-3",
							)}
						>
							<span className="truncate">{label}</span>
							<WaitsMark count={waits(tab)} />
						</Link>
					))}
				</section>
			))}
		</nav>
	);
}
