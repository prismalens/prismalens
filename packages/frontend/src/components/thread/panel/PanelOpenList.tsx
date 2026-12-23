// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { useQueries } from "@tanstack/react-query";
import { FileText, Plus } from "lucide-react";
import { type ReactNode, useDeferredValue, useMemo, useState } from "react";
import { Listbox } from "@/components/kit/Listbox";
import { KitPopover } from "@/components/kit/Popover";
import { ROW, ROW_SEARCH } from "@/components/kit/row";
import { Surface } from "@/components/kit/Surface";
import { Hint, Keys } from "@/components/shared/Hint";
import type { AppCtx } from "@/components/shell/app.actions";
import { orpc } from "@/lib/api/orpc-client";
import { cn } from "@/lib/utils";

/** One row of the list behind `+`: a type, a thing of this thread, a file or a closed tab. */
export interface OpenRow {
	id: string;
	name: string;
	/** Drawn at 14 px; it carries the thing's state. */
	icon: ReactNode;
	/** A count or a state in words, at the row's end. */
	note?: ReactNode;
	/** What the type shows, on the empty panel. */
	detail?: string;
	keys?: readonly string[];
	/** Why it cannot open here, then what to do. */
	unavailable?: { why: string; next: string };
	run: () => void;
}

export interface OpenRows {
	types: readonly OpenRow[];
	/** This thread's own pull requests and sub-agents, worst first. */
	things: readonly OpenRow[];
	/** Shells still running. */
	running: readonly OpenRow[];
	closed: readonly OpenRow[];
}

/** `src/a.ts:42` or `src/a.ts#L42` as the path and its line. */
export function pathAt(text: string): { path: string; line?: number } | null {
	const m = /^\s*(?:\.\/)?([^:#\s][^:#]*?)(?:(?::|#L)(\d+))?\s*$/.exec(text);
	if (!m?.[1]) return null;
	return { path: m[1], ...(m[2] ? { line: Number(m[2]) } : {}) };
}

const HITS = 8;
/** The paths that hold every word typed; a match in the file's own name comes first. */
export function matchPaths(paths: readonly string[], query: string): string[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	const own: string[] = [];
	const rest: string[] = [];
	for (const p of paths) {
		const low = p.toLowerCase();
		if (!words.every((w) => low.includes(w))) continue;
		const name = low.slice(low.lastIndexOf("/") + 1);
		(words.every((w) => name.includes(w)) ? own : rest).push(p);
	}
	return [...own, ...rest].slice(0, HITS);
}

export interface FileHits {
	/** `<repo>:<path>`, as the File tab is keyed. */
	hits: readonly { key: string; path: string; line?: number }[];
	state: "ready" | "loading" | "failed";
}

/** The workspace's files that match, read once something is typed. */
export function useFileHits(
	runId: string,
	workspace: RunWorkspace | null | undefined,
	typed: string,
): FileHits | null {
	const query = useDeferredValue(typed.trim());
	const at = pathAt(query);
	const repos = workspace?.repos ?? [];
	const trees = useQueries({
		queries: repos.map((r) => ({
			...orpc.investigations.getTree.queryOptions({
				input: { id: runId, sha: r.head, recursive: "true" as const },
			}),
			enabled: query.length > 1,
			staleTime: Number.POSITIVE_INFINITY,
			retry: false,
		})),
	});
	if (!repos.length || query.length < 2 || !at) return null;
	const hits = trees
		.flatMap((t, i) => {
			const repo = repos[i];
			if (!repo || t.data?.state !== "ok") return [];
			const files = t.data.entries.flatMap((e) =>
				e.path.endsWith("/") ? [] : e.path,
			);
			return matchPaths(files, at.path).map((path) => ({
				key: `${repo.name}:${path}`,
				path: repos.length > 1 ? `${repo.name}/${path}` : path,
				...(at.line ? { line: at.line } : {}),
			}));
		})
		.slice(0, HITS);
	const failed = trees.some(
		(t) => t.isError || (t.data && t.data.state !== "ok"),
	);
	return {
		hits,
		state: trees.some((t) => t.isPending)
			? "loading"
			: failed && !hits.length
				? "failed"
				: "ready",
	};
}

const has = (row: OpenRow, query: string) =>
	query
		.toLowerCase()
		.split(/\s+/)
		.every((w) => row.name.toLowerCase().includes(w));

/**
 * What the panel can open. `+` shows it as a menu, the empty panel laid open: the same rows, words
 * and order.
 */
export function PanelOpenList({
	rows,
	files,
	query,
	onQuery,
	onFile,
	page = false,
	findsFiles,
}: {
	rows: OpenRows;
	files: FileHits | null;
	query: string;
	onQuery: (q: string) => void;
	onFile: (key: string, line?: number) => void;
	/** Laid open in the empty panel. */
	page?: boolean;
	/** The thread has files to find by name. */
	findsFiles: boolean;
}) {
	const q = query.trim();
	const pick = (all: readonly OpenRow[]) =>
		q ? all.filter((r) => has(r, q)) : all;
	const types = pick(rows.types);
	const things = pick(rows.things);
	const running = pick(rows.running);
	// The menu stays short; closed tabs are one key away there.
	const closed = page && !q ? rows.closed : [];
	const words = findsFiles
		? "Open a tab or a file by name"
		: "Open a tab by name";
	const nothing =
		!types.length && !things.length && !running.length && !files?.hits.length;
	const groups = [
		{ id: "types", title: "Open", rows: types },
		{ id: "things", title: "This thread", rows: things },
		{ id: "running", title: "Running", rows: running },
		{ id: "closed", title: "Recently closed", rows: closed },
	].filter((g) => g.rows.length);
	return (
		<Listbox
			shouldFilter={false}
			label={words}
			className={cn(
				"flex min-h-0 flex-col outline-none",
				page && "mx-auto w-full max-w-[34rem] flex-1 px-3 pt-4",
			)}
			data-testid={page ? "panel-empty" : "panel-open-list"}
		>
			<div
				className={cn(
					"shrink-0 shadow-[0_1px_0_var(--hairline)]",
					page ? "mb-3" : "-mx-1 mb-1 px-1",
				)}
			>
				<Listbox.Search
					value={query}
					onValueChange={onQuery}
					placeholder={words}
					className={ROW_SEARCH}
					data-testid="panel-open-search"
				/>
			</div>
			<Listbox.Items
				className={cn(
					"min-h-0 overflow-y-auto",
					page ? "flex-1 pb-5" : "max-h-[min(26rem,60vh)]",
				)}
			>
				{groups.map((g, i) => (
					<Listbox.Group
						key={g.id}
						heading={
							page ? g.title : <span className="sr-only">{g.title}</span>
						}
						className={cn(
							page
								? "pb-3 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:text-text-3"
								: i > 0 &&
										"-mx-1 mt-1 px-1 pt-1 shadow-[0_-1px_0_var(--hairline)]",
						)}
					>
						{g.rows.map((r) => (
							<Row key={r.id} row={r} page={page} />
						))}
					</Listbox.Group>
				))}
				{files && (
					<Listbox.Group
						heading={page ? "Files" : <span className="sr-only">Files</span>}
						className={cn(
							page
								? "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:text-text-3"
								: groups.length > 0 &&
										"-mx-1 mt-1 px-1 pt-1 shadow-[0_-1px_0_var(--hairline)]",
						)}
					>
						{files.hits.map((h) => (
							<Row
								key={h.key}
								page={page}
								row={{
									id: `file:${h.key}`,
									name: h.path,
									icon: <FileText className="size-3.5" />,
									...(h.line ? { note: `line ${h.line}` } : {}),
									run: () => onFile(h.key, h.line),
								}}
							/>
						))}
					</Listbox.Group>
				)}
				{files && files.state !== "ready" && !files.hits.length && (
					<p className="px-2 py-1.5 text-body text-text-3" role="status">
						{files.state === "loading"
							? "Looking through the files"
							: "The files could not be read"}
					</p>
				)}
				{nothing && files?.state !== "loading" && (
					<p className="px-2 py-1.5 text-body text-text-3" role="status">
						No match
					</p>
				)}
			</Listbox.Items>
		</Listbox>
	);
}

function Row({ row, page }: { row: OpenRow; page: boolean }) {
	const off = row.unavailable;
	return (
		<Listbox.Option
			value={row.id}
			// Not `disabled`: it stays in the walk, so its reason, part of its name, is heard.
			onSelect={() => {
				if (!off) row.run();
			}}
			className={cn(
				ROW,
				"text-text-1 outline-none data-[selected=true]:bg-surface-3",
			)}
			data-testid={`panel-open-${row.id}`}
		>
			<span
				aria-hidden
				className={cn(
					"flex size-3.5 shrink-0 items-center justify-center text-text-2",
					off && "opacity-50",
				)}
			>
				{row.icon}
			</span>
			<span
				className={cn(
					"min-w-0 truncate",
					(page && row.detail) || off ? "shrink-0" : "flex-1",
					off && "text-text-3",
				)}
			>
				{row.name}
			</span>
			{off ? (
				<Hint label={`${off.why} ${off.next}`}>
					<span className="min-w-0 flex-1 truncate text-right text-meta text-text-3">
						{off.why}
					</span>
				</Hint>
			) : (
				<>
					{page && row.detail && (
						<span className="min-w-0 flex-1 truncate text-meta text-text-3">
							{row.detail}
						</span>
					)}
					{row.note && (
						<span className="shrink-0 text-meta text-text-3 tabular-nums">
							{row.note}
						</span>
					)}
					{!!row.keys?.length && (
						<span className="shrink-0 pointer-coarse:hidden">
							<Keys keys={[...row.keys]} />
						</span>
					)}
				</>
			)}
		</Listbox.Option>
	);
}

/** The `+` after the tabs: the list as a menu, and its rows by right-click. */
export function PanelPlus({
	ctx,
	list,
	open,
	onOpenChange,
}: {
	ctx: AppCtx;
	list: ReactNode;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Surface id="pane.open" ctx={ctx}>
			<span className="flex shrink-0" tabIndex={-1}>
				<KitPopover
					family="picker"
					side="bottom"
					align="start"
					label="Open a tab"
					hint="Open a tab"
					open={open}
					onOpenChange={onOpenChange}
					trigger={
						<button
							type="button"
							aria-label="Open a tab"
							className="grid size-7 shrink-0 place-items-center rounded-control text-text-3 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1 data-[state=open]:bg-surface-3 pointer-coarse:size-11"
							data-testid="panel-plus"
						>
							<Plus aria-hidden className="size-3.5" />
						</button>
					}
				>
					{list}
				</KitPopover>
			</span>
		</Surface>
	);
}

/** The list with its own search and the files it finds. */
export function PanelOpen({
	runId,
	workspace,
	rows,
	onFile,
	page,
}: {
	runId: string;
	workspace: RunWorkspace | null | undefined;
	rows: OpenRows;
	onFile: (key: string, line?: number) => void;
	page?: boolean;
}) {
	const [query, setQuery] = useState("");
	const files = useFileHits(runId, workspace, query);
	const findsFiles = useMemo(
		() => (workspace?.repos.length ?? 0) > 0,
		[workspace],
	);
	return (
		<PanelOpenList
			rows={rows}
			files={files}
			query={query}
			onQuery={setQuery}
			onFile={onFile}
			page={page}
			findsFiles={findsFiles}
		/>
	);
}
