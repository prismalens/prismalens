// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, type RefObject, useEffect } from "react";
import { PageHeaderFrame } from "@/components/shell/PageHeaderFrame";
import { Button } from "@/components/ui/button";
import { useLandOnHash } from "@/hooks/use-land-on-hash";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { usePageTitle } from "@/hooks/use-page-title";
import { cn } from "@/lib/utils";
import { useChangedSettings } from "./form/setting-form";
import {
	SettingsResults,
	SettingsSearchBox,
	useSettingsQuery,
} from "./SettingsSearch";
import {
	CHANGED_VIEW,
	SETTINGS_NAV_GROUPS,
	SETTINGS_SECTIONS,
	type SettingsView,
} from "./settings-sections";
import { useLeaveSettings } from "./use-leave-settings";

/** The page list and one page beside it; on a phone the list is a page of its own. */
export function SettingsFrame({
	section,
	title,
	wide,
	children,
}: {
	section: SettingsView;
	title: string;
	/** Charts take the room beside the list (#848). */
	wide?: boolean;
	children: ReactNode;
}) {
	const phone = useMediaQuery(PHONE);
	const query = useSettingsQuery();
	usePageTitle(`${title}, Settings`);
	const frame = useLandOnHash();
	useFocusLanded(frame);
	const leave = useLeaveSettings();
	return (
		<div
			className="flex h-full flex-col bg-canvas"
			ref={frame}
			data-testid="settings-frame"
		>
			<PageHeaderFrame title="Settings">
				{phone ? (
					<Link
						to="/settings"
						className="-order-1 flex h-8 items-center rounded-control pr-1 text-body font-medium text-text-1"
						data-testid="settings-back"
					>
						Back
					</Link>
				) : (
					<span className="-order-1 -ml-1">
						<Button
							variant="text"
							size="sm"
							onClick={leave}
							data-testid="settings-leave"
						>
							<ArrowLeft aria-hidden className="size-4" />
							Back
						</Button>
					</span>
				)}
			</PageHeaderFrame>
			<div className="flex min-h-0 flex-1">
				{!phone && (
					<nav
						className="relative flex w-60 shrink-0 flex-col after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-hairline"
						aria-label="Settings pages"
						data-testid="settings-sections"
					>
						<div className="px-3 pt-4">
							<SettingsSearchBox query={query} />
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
							<PageList current={query ? undefined : section} />
						</div>
					</nav>
				)}
				<div className="min-h-0 flex-1 overflow-y-auto">
					<div
						className={cn(
							"mx-auto w-full px-4 pt-6 pb-16 sm:px-8",
							wide ? "max-w-[64rem]" : "max-w-[48rem]",
						)}
					>
						{phone && <SettingsSearchBox query={query} />}
						{query ? (
							<SettingsResults query={query} />
						) : (
							<>
								<h2 className="mb-5 text-display" data-testid="settings-title">
									{title}
								</h2>
								{children}
							</>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

/** A row a link lands on takes the focus: its control, not its name or its ?. */
function useFocusLanded(frame: RefObject<HTMLElement | null>) {
	useEffect(() => {
		const root = frame.current;
		if (!root) return;
		const seen = new MutationObserver((all) => {
			const row = all.find((m) =>
				(m.target as Element).matches("[data-landed]"),
			);
			if (!row) return;
			const to = (row.target as Element).querySelector<HTMLElement>(
				"[data-control] :is(button, input, textarea, a):not(:disabled)",
			);
			(to ?? (row.target as HTMLElement)).focus({ preventScroll: true });
		});
		seen.observe(root, { subtree: true, attributeFilter: ["data-landed"] });
		return () => seen.disconnect();
	}, [frame]);
}

/** Every page, flat under its group's label, after the settings that differ from their default. */
export function PageList({ current }: { current?: SettingsView }) {
	const changed = useChangedSettings().length;
	return (
		<>
			<PageEntry
				view={CHANGED_VIEW}
				label="Changed"
				count={changed}
				on={current === CHANGED_VIEW}
			/>
			{SETTINGS_NAV_GROUPS.map((group) => (
				<section key={group} aria-label={group} className="mt-4">
					<h3 className="px-2 pb-1 text-meta text-text-3">{group}</h3>
					{SETTINGS_SECTIONS.filter((s) => s.under === group).map((s) => (
						<PageEntry
							key={s.tab}
							view={s.tab}
							label={s.label}
							on={current === s.tab}
						/>
					))}
				</section>
			))}
		</>
	);
}

function PageEntry({
	view,
	label,
	count,
	on,
}: {
	view: SettingsView;
	label: string;
	count?: number;
	on: boolean;
}) {
	return (
		<Link
			to="/settings"
			search={{ tab: view }}
			aria-current={on ? "page" : undefined}
			data-testid={`settings-nav-${view}`}
			className={cn(
				"flex min-h-7 min-w-0 items-center justify-between gap-2 rounded-control px-2 text-body text-text-2 transition-colors duration-(--dur-instant) hover:bg-surface-2 hover:text-text-1 max-sm:min-h-11 max-sm:text-text-1",
				on && "bg-surface-3 font-medium text-text-1 hover:bg-surface-3",
			)}
		>
			<span className="truncate">{label}</span>
			{count !== undefined && (
				<span className="text-meta text-text-3 tabular-nums">{count}</span>
			)}
		</Link>
	);
}
