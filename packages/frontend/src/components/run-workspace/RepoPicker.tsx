// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { THREAD_ROOTS_MAX } from "@prismalens/contracts";
import { ChevronDown, FolderGit2 } from "lucide-react";
import { useState } from "react";
import { KitPopover } from "@/components/kit/Popover";
import { Button } from "@/components/ui/button";
import { type RepoRow, repoSummary } from "./repo-choice";

const FILTER_FROM = 8;

/**
 * The repositories a new thread opens, on a project of several. A click applies at once; a
 * repository that is not on this computer is listed apart until it is located or removed here.
 */
export function RepoPicker({
	rows,
	value,
	onChange,
	disabled,
}: {
	rows: readonly RepoRow[];
	/** Chosen ids; the thread opens them in the project's order. */
	value: readonly string[];
	onChange: (ids: string[]) => void;
	disabled?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [filter, setFilter] = useState("");
	const ordered = (ids: Set<string>) =>
		rows.filter((r) => ids.has(r.id)).map((r) => r.id);
	const toggle = (id: string) => {
		const next = new Set(value);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		onChange(ordered(next));
	};
	const here = rows.filter((r) => !r.missing);
	const words = filter.trim().toLowerCase();
	const shown = words
		? here.filter((r) => `${r.name} ${r.path}`.toLowerCase().includes(words))
		: here;
	const summary = repoSummary(rows, value);
	return (
		<KitPopover
			family="picker"
			side="bottom"
			label="Repositories"
			open={disabled ? false : open}
			onOpenChange={setOpen}
			trigger={
				<button
					type="button"
					disabled={disabled}
					aria-label={`Repositories: ${summary}`}
					data-testid="composer-repos"
					className="inline-flex h-7 max-w-[220px] min-w-0 shrink-0 items-center gap-1.5 rounded-control px-2 text-body font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 disabled:text-text-3 data-[state=open]:bg-surface-3 data-[state=open]:text-text-1 max-sm:h-11"
				>
					<FolderGit2 aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
					<span className="truncate">{summary}</span>
					<ChevronDown
						aria-hidden
						className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
					/>
				</button>
			}
		>
			<div className="flex flex-col gap-1 p-1.5" data-testid="repo-list">
				{here.length > FILTER_FROM && (
					<input
						type="search"
						value={filter}
						onChange={(e) => setFilter(e.target.value)}
						placeholder="Filter repositories"
						aria-label="Filter repositories"
						className="h-8 rounded-control bg-surface-2 px-2 text-body outline-none focus-visible:ring-2 focus-visible:ring-accent"
						data-testid="repo-filter"
					/>
				)}
				<div className="flex items-center gap-1 px-1 text-meta text-text-3">
					<span className="grow">
						{value.length} of {rows.length}
						{value.length > THREAD_ROOTS_MAX
							? ` · only ${THREAD_ROOTS_MAX} open`
							: ""}
					</span>
					<Button
						type="button"
						variant="text"
						size="sm"
						onClick={() =>
							onChange(
								ordered(
									new Set([
										...value.filter((id) =>
											rows.some((r) => r.id === id && r.missing),
										),
										...shown.map((r) => r.id),
									]),
								),
							)
						}
						data-testid="repo-all"
					>
						All
					</Button>
					<Button
						type="button"
						variant="text"
						size="sm"
						onClick={() =>
							onChange(value.filter((id) => !shown.some((r) => r.id === id)))
						}
						data-testid="repo-none"
					>
						None
					</Button>
				</div>
				{shown.map((r) => (
					<label
						key={r.id}
						title={r.path}
						className="flex min-h-8 cursor-pointer items-center gap-2 rounded-control px-2 text-body hover:bg-surface-3"
					>
						<input
							type="checkbox"
							checked={value.includes(r.id)}
							onChange={() => toggle(r.id)}
							data-testid="repo-option"
						/>
						<span className="truncate">{r.name}</span>
					</label>
				))}
				{words && !shown.length && (
					<p className="px-2 py-1 text-meta text-text-3">No match</p>
				)}
			</div>
		</KitPopover>
	);
}

/** Chosen repositories that are not on this computer: each blocks Start until located or removed. */
export function MissingRepos({
	rows,
	value,
	onChange,
	onLocate,
}: {
	rows: readonly RepoRow[];
	value: readonly string[];
	onChange: (ids: string[]) => void;
	onLocate: () => void;
}) {
	const missing = rows.filter((r) => r.missing && value.includes(r.id));
	if (!missing.length) return null;
	return (
		<div className="flex flex-col gap-0.5" data-testid="repos-missing">
			{missing.map((r) => (
				<div
					key={r.id}
					role="alert"
					className="flex flex-wrap items-center gap-1 text-meta text-text-2"
				>
					<span className="truncate">{r.name} is not on this computer.</span>
					<Button type="button" variant="text" size="sm" onClick={onLocate}>
						Locate
					</Button>
					<Button
						type="button"
						variant="text"
						size="sm"
						onClick={() => onChange(value.filter((id) => id !== r.id))}
						data-testid="repo-remove-missing"
					>
						Remove from here
					</Button>
				</div>
			))}
		</div>
	);
}
