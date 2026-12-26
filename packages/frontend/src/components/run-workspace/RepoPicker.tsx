// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { THREAD_ROOTS_MAX } from "@prismalens/contracts";
import { ChevronDown, FolderGit2 } from "lucide-react";
import { useState } from "react";
import { KitPopover } from "@/components/kit/Popover";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useMemberBranches } from "@/lib/api/hooks/use-project-settings-orpc";
import { checkoutLine, type RepoRow, repoSummary } from "./repo-choice";

const FILTER_FROM = 8;
/** Radix Select takes no empty value; "~" is never in a branch name, so this one means the checkout as it is. */
const CURRENT = "~current";

/**
 * The repositories a new thread opens, on a project of several. A click applies at once; a
 * repository that is not on this computer is listed apart until it is located or removed here.
 */
export function RepoPicker({
	rows,
	value,
	onChange,
	bases,
	checkout,
	disabled,
}: {
	rows: readonly RepoRow[];
	/** Chosen ids; the thread opens them in the project's order. */
	value: readonly string[];
	onChange: (ids: string[]) => void;
	/** Each new worktree's starting branch, by id; absent in My checkout, which starts from the files. */
	bases?: {
		projectId: string;
		value: Readonly<Record<string, string>>;
		onChange: (id: string, ref: string | null) => void;
	};
	/** In My checkout: each picked repository's branch and uncommitted work, read from this project. */
	checkout?: { projectId: string };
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
	const summary = repoSummary(rows, value, bases?.value);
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
					<div key={r.id} className="flex min-w-0 items-center gap-1">
						<label
							title={r.path}
							className="flex min-h-8 min-w-0 grow cursor-pointer items-center gap-2 rounded-control px-2 text-body hover:bg-surface-3"
						>
							<input
								type="checkbox"
								checked={value.includes(r.id)}
								onChange={() => toggle(r.id)}
								data-testid="repo-option"
							/>
							<span className="truncate">{r.name}</span>
						</label>
						{checkout && value.includes(r.id) && (
							<CheckoutState projectId={checkout.projectId} row={r} />
						)}
						{bases && value.includes(r.id) && (
							<BaseBranch
								projectId={bases.projectId}
								row={r}
								value={bases.value[r.id] ?? null}
								onChange={(ref) => bases.onChange(r.id, ref)}
							/>
						)}
					</div>
				))}
				{words && !shown.length && (
					<p className="px-2 py-1 text-meta text-text-3">No match</p>
				)}
			</div>
		</KitPopover>
	);
}

/** A checkout as My checkout will find it: nothing is stashed or reset first. */
function CheckoutState({
	projectId,
	row,
}: {
	projectId: string;
	row: RepoRow;
}) {
	const read = useMemberBranches(projectId, row.id);
	const state = read.data;
	if (!state) return <BranchesFailed row={row} read={read} />;
	return (
		<span
			className="max-w-[140px] shrink-0 truncate px-1 text-meta text-text-3"
			title={checkoutLine(state)}
			data-testid="repo-checkout"
		>
			{checkoutLine(state)}
		</span>
	);
}

/** Said in the row's place for its branch, once the read failed. */
function BranchesFailed({
	row,
	read,
}: {
	row: RepoRow;
	read: { isError: boolean; refetch: () => unknown };
}) {
	if (!read.isError) return null;
	return (
		<span className="flex shrink-0 items-center gap-1 text-meta text-text-2">
			Branches did not load.
			<Button
				type="button"
				variant="text"
				size="sm"
				aria-label={`Retry ${row.name}'s branches`}
				onClick={() => void read.refetch()}
				data-testid="repo-branches-retry"
			>
				Retry
			</Button>
		</span>
	);
}

/** Where one repository's new worktree starts: its current branch, or a local one named here. */
function BaseBranch({
	projectId,
	row,
	value,
	onChange,
}: {
	projectId: string;
	row: RepoRow;
	value: string | null;
	onChange: (ref: string | null) => void;
}) {
	const read = useMemberBranches(projectId, row.id);
	const list = read.data;
	const current = list?.current;
	if (!list && read.isError) return <BranchesFailed row={row} read={read} />;
	return (
		<Select
			value={value ?? CURRENT}
			onValueChange={(v) => onChange(v === CURRENT ? null : v)}
		>
			<SelectTrigger
				aria-label={`${row.name} starts from`}
				data-testid="repo-base"
				data-member={row.id}
				className="h-7 w-auto max-w-[120px] shrink-0 text-meta"
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={CURRENT}>
					{current ? `Current branch (${current})` : "Current commit"}
				</SelectItem>
				{[
					...(list?.branches ?? []),
					...(value && !list?.branches.includes(value) ? [value] : []),
				].map((b) => (
					<SelectItem key={b} value={b}>
						{b}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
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
