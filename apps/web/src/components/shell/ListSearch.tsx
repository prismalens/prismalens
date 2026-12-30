// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Search, X } from "lucide-react";
import { type KeyboardEvent, useRef } from "react";
import { composing } from "@/components/kit/edges";
import { setListSearch, useListSearch } from "@/lib/list-search";

const firstRow = () =>
	[
		...document.querySelectorAll<HTMLElement>(
			"[data-testid=thread-sections] [data-list-row]",
		),
	].find((r) => r.getClientRects().length > 0);

/** The sidebar's search: it narrows the list under it, so a result keeps its state, age and ask. */
export function ListSearch({ onMore }: { onMore: (words: string) => void }) {
	const q = useListSearch();
	const input = useRef<HTMLInputElement>(null);
	const onKeyDown = (e: KeyboardEvent) => {
		if (composing(e)) return;
		if (e.key === "Escape" && q) setListSearch("");
		else if (e.key === "Escape") input.current?.blur();
		else if (e.key === "ArrowDown") firstRow()?.focus();
		else if (e.key === "Enter" && q.trim()) {
			const row = firstRow();
			if (row) row.click();
			else onMore(q);
		} else return;
		e.preventDefault();
		e.stopPropagation();
	};
	return (
		<search className="relative flex min-w-0 flex-1 items-center">
			<Search
				aria-hidden
				className="pointer-events-none absolute left-2.5 size-3.5 text-text-3"
			/>
			<input
				ref={input}
				value={q}
				onChange={(e) => setListSearch(e.target.value)}
				onKeyDown={onKeyDown}
				placeholder="Search threads"
				aria-label="Search threads"
				data-testid="list-search"
				className="h-8 w-full min-w-0 rounded-control bg-surface-2 pr-8 pl-8 text-body text-text-1 outline-none placeholder:text-text-3 focus-visible:ring-2 focus-visible:ring-accent touch:h-11"
			/>
			{q && (
				<button
					type="button"
					aria-label="Clear search"
					onClick={() => {
						setListSearch("");
						input.current?.focus();
					}}
					className="absolute right-1 flex size-6 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:size-9"
					data-testid="list-search-clear"
				>
					<X aria-hidden className="size-3.5" />
				</button>
			)}
		</search>
	);
}
