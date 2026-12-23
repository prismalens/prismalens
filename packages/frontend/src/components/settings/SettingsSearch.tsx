// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useNavigate, useSearch } from "@tanstack/react-router";
import type { ComponentType } from "react";
import { Loading } from "@/components/shared/State";
import { Input } from "@/components/ui/input";
import { lazyPart } from "@/lib/lazy";
import { type SettingResult, searchSettings } from "./settings-search";
import type { SettingsView } from "./settings-sections";

const ResultRows = lazyPart(
	(): Promise<
		ComponentType<{ found: readonly SettingResult[]; query: string }>
	> => import("./form/ResultRows").then((m) => m.ResultRows),
	<Loading rows={3} />,
	{ now: true },
);

/** The search kept in the URL (`?q=`), so a result's Back returns to the list. */
export function useSettingsQuery(): string {
	return useSearch({ strict: false, select: (s) => s.q ?? "" }) as string;
}

/** Search across Settings (#1101 cat 18), above the page list and on the phone's landing. */
export function SettingsSearchBox({ query }: { query: string }) {
	const navigate = useNavigate();
	const tab = useSearch({ strict: false, select: (s) => s.tab }) as
		| SettingsView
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
			placeholder="Search settings"
			aria-label="Search settings"
			className="mb-3"
			data-testid="settings-search"
		/>
	);
}

/** Every setting the query finds, changeable right here, with the page it lives on. */
export function SettingsResults({ query }: { query: string }) {
	const found = searchSettings(query);
	return (
		<div data-testid="settings-results">
			<h2 className="mb-5 flex items-baseline gap-2 text-display">
				Results
				<span
					role="status"
					className="text-body font-normal text-text-3 tabular-nums"
				>
					{found.length || ""}
				</span>
			</h2>
			{found.length === 0 ? (
				<p className="text-body text-text-2" data-testid="settings-no-results">
					No setting matches.
				</p>
			) : (
				<ResultRows found={found} query={query} />
			)}
		</div>
	);
}
