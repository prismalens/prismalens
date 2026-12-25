// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Pool, Row } from "@/components/shared/Row";
import { Loading, Problem } from "@/components/shared/State";
import { Input } from "@/components/ui/input";
import { usePreviews } from "@/lib/api/hooks/use-previews-orpc";
import { useRead } from "@/lib/api/read";
import { searchSettings } from "./settings-search";
import { SETTINGS_SECTIONS, type SettingsTab } from "./settings-sections";

/** The search kept in the URL (`?q=`), so a result's Back returns to the list. */
export function useSettingsQuery(): string {
	return useSearch({ strict: false, select: (s) => s.q ?? "" }) as string;
}

const RESULTS = "settings-results";

/** Moves the focus along the results by arrow; up from the first returns to the box. */
function moveInResults(e: KeyboardEvent<HTMLElement>, open = false): void {
	const step = { ArrowDown: 1, ArrowUp: -1 }[e.key] ?? 0;
	if (!step && !(open && e.key === "Enter")) return;
	const links = [...document.querySelectorAll<HTMLElement>(`#${RESULTS} a`)];
	const to = links.indexOf(document.activeElement as HTMLElement) + step;
	if (!step) {
		// From the result, so the focus follows it to its page and doesn't stay in the box.
		links[0]?.focus();
		links[0]?.click();
	} else if (to >= 0) links[to]?.focus();
	else if (!open)
		document.querySelector<HTMLElement>(`[aria-controls=${RESULTS}]`)?.focus();
	if (links.length) e.preventDefault();
}

/** Search across Settings (#1101 cat 18), above the page list and on the phone's landing. */
export function SettingsSearchBox({ query }: { query: string }) {
	const navigate = useNavigate();
	const tab = useSearch({ strict: false, select: (s) => s.tab }) as
		| SettingsTab
		| undefined;
	return (
		<Input
			type="search"
			value={query}
			onChange={(e) =>
				void navigate({
					to: "/settings",
					search: { tab, q: e.target.value || undefined },
					replace: true,
				})
			}
			onKeyDown={(e) => {
				if (query && !e.nativeEvent.isComposing) moveInResults(e, true);
			}}
			placeholder="Search settings"
			aria-label="Search settings"
			aria-controls={query ? RESULTS : undefined}
			className="mb-3"
			data-testid="settings-search"
		/>
	);
}

/** Every row the query finds: its name, one sentence, and the page it lives on. */
export function SettingsResults({ query }: { query: string }) {
	const previews = useRead("previews", usePreviews());
	const found = searchSettings(
		query,
		previews.status === "ready" ? previews.data : undefined,
	);
	// Read here, not at module load: SettingsFrame imports this file too.
	const page = new Map(SETTINGS_SECTIONS.map((s) => [s.tab, s.label]));
	return (
		<div id={RESULTS} data-testid="settings-results">
			{previews.status === "failed" && (
				<Problem
					text="Previews didn't load, so they aren't in these results."
					onRetry={previews.retry}
				/>
			)}
			{found.length === 0 && previews.status === "loading" && (
				<Loading rows={2} />
			)}
			{found.length === 0 && previews.status === "ready" && (
				<p className="text-body text-text-2" data-testid="settings-no-results">
					No setting matches.
				</p>
			)}
			{found.length > 0 && (
				<Pool onKeyDown={moveInResults}>
					{found.map((s) => (
						<Row
							key={`${s.tab}-${s.anchor ?? s.name}`}
							className="relative"
							testId="settings-result"
							label={
								<Link
									to="/settings"
									search={{ tab: s.tab }}
									hash={s.anchor}
									className="after:absolute after:inset-0"
								>
									{s.name}
								</Link>
							}
							meta={s.sentence}
							wholeMeta
							trailing={
								<span className="flex items-center gap-1 text-meta text-text-3">
									{page.get(s.tab)}
									<ChevronRight className="size-4" aria-hidden />
								</span>
							}
						/>
					))}
				</Pool>
			)}
		</div>
	);
}
