// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ImportAgentLine,
	type ImportCandidate,
	type ProjectImportResult,
	type ProjectImportScan,
	signToneFor,
} from "@prismalens/wire";
import {
	Check,
	ChevronRight,
	CircleAlert,
	Folder,
	FolderOpen,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AgentMark } from "@/components/agent/AgentMark";
import type { ImportedAgent } from "@/components/agent/import-agent";
import { Text } from "@/components/kit/Text";
import { Time } from "@/components/kit/Time";
import { Hint } from "@/components/shared/Hint";
import { PathTail } from "@/components/shared/PathTail";
import { ProjectMarkView } from "@/components/shared/ProjectMarkView";
import { Ring } from "@/components/shared/Ring";
import { Empty, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
	useCommitImport,
	useScanImport,
} from "@/lib/api/hooks/use-project-import";
import { getErrorMessage } from "@/lib/get-error-message";
import { cn } from "@/lib/utils";
import { HostLogo } from "./ProjectParts";

/** Where the import ends: the project the composer opens, and its agents newest first. */
export interface ImportDone {
	repositoryId: string;
	agents: ImportedAgent[];
	/** How many folders this import added, for the confirmation. */
	added: number;
}

const FILTER_FROM = 20;

/** `https://github.com/o/r.git` and `git@github.com:o/r.git` read as `github.com/o/r`. */
export function shortRemote(remote: string): string {
	const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(remote);
	let host: string;
	let path: string;
	if (scp && !remote.includes("://")) {
		host = scp[1] as string;
		path = scp[2] as string;
	} else {
		try {
			const u = new URL(remote);
			host = u.host;
			path = u.pathname;
		} catch {
			return remote;
		}
	}
	return `${host}/${path
		.replace(/^\/+/, "")
		.replace(/\.git$/i, "")
		.replace(/\/+$/, "")}`;
}

/** `github.com/o/r` as the host its logo is for and the rest. */
function remoteWords(remote: string): { host?: string; name: string } {
	const short = shortRemote(remote);
	const cut = short.indexOf("/");
	return cut > 0
		? { host: short.slice(0, cut), name: short.slice(cut + 1) }
		: { name: short };
}

/** A read error's code, in words a person knows; other codes stay as they are. */
const READ_REASON: Record<string, string> = {
	EACCES: "permission denied",
	EPERM: "permission denied",
	EBUSY: "file in use",
};
const readReason = (code: string) => READ_REASON[code] ?? code;

export interface DoneAction {
	label: string;
	onClick: () => void;
}

/** One agent's line under the list, in a few words. */
export function agentLineText(a: ImportAgentLine): string {
	if (a.cutShort) return `${a.name}: stopped, out of time`;
	switch (a.state) {
		case "found":
			return `${a.name}: ${a.found} found`;
		case "none":
			return `${a.name}: no projects in its history`;
		case "not-installed":
			return `${a.name}: no history on this computer`;
		case "partial":
			return `${a.name}: ${a.found} found, not all read`;
		case "unknown-format":
			return `${a.name}: history format not recognized`;
		case "unreadable":
			return `${a.name}: history could not be read${a.reason ? ` (${readReason(a.reason)})` : ""}`;
	}
}

/** Agent marks a row shows before "+N": the name keeps its width on a narrow screen. */
const MARKS = 3;

/** A failed scan, with Retry and the way past it: choose the folder by hand. */
export function ImportFailed({
	busy,
	onRetry,
	onChooseFolder,
}: {
	busy: boolean;
	onRetry: () => void;
	onChooseFolder: () => void;
}) {
	return (
		<div tabIndex={-1} data-import-focus className="outline-none">
			<Problem
				text={
					busy
						? "The last search is still finishing. Try again in a moment."
						: "Could not look for projects."
				}
				onRetry={onRetry}
				back={
					<Button variant="secondary" size="sm" onClick={onChooseFolder}>
						<FolderOpen />
						Choose a folder
					</Button>
				}
			/>
		</div>
	);
}

/**
 * The import list (#1239): one scan, a settled list of the folders the agents worked in,
 * then each chosen folder added as Add project would. It starts reading only when told to.
 */
export function ImportProjects({
	autoStart = false,
	onDone,
	onChooseFolder,
	head,
	doneAction,
	onOpenRows,
	actionsIn,
	used = [],
}: {
	/** The tones projects have already, so a row shows the one it will get. */
	used?: readonly number[];
	/** A dialog's fixed footer: the list's actions render there and the list leaves scrolling to the dialog. */
	actionsIn?: HTMLElement | null;
	/** Scan on mount: the user already asked (Add project → Your agents, or the card's button). */
	autoStart?: boolean;
	onDone: (done: ImportDone) => void;
	onChooseFolder: () => void;
	/** Shown above the list while there is no list yet: the card's ask. */
	head?: (start: () => void) => React.ReactNode;
	/** The way on when nothing is left to add, led over Choose a folder (first run's own screen). */
	doneAction?: DoneAction;
	/** Rows still to add once a scan settles (0 after results), null before. */
	onOpenRows?: (rows: number | null) => void;
}) {
	const scan = useScanImport();
	const commit = useCommitImport();
	const [picked, setPicked] = useState<Set<string> | null>(null);
	const [filter, setFilter] = useState("");
	const [results, setResults] = useState<ProjectImportResult["results"] | null>(
		null,
	);
	const started = useRef(false);
	const box = useRef<HTMLDivElement>(null);
	const phase = !started.current
		? "ask"
		: scan.isPending
			? "scan"
			: scan.isError || !scan.data
				? "failed"
				: results
					? "results"
					: "list";
	// The button pressed is gone once the card changes; focus follows to the new content. In a
	// dialog the new content also scrolls to the top of its body, above the sources picked from.
	useEffect(() => {
		if (phase === "ask") return;
		const to = box.current?.querySelector<HTMLElement>("[data-import-focus]");
		to?.focus({ preventScroll: !!actionsIn });
		if (actionsIn) to?.scrollIntoView({ block: "start" });
	}, [phase, actionsIn]);
	const start = () => {
		started.current = true;
		setResults(null);
		setPicked(null);
		scan.mutate(
			{},
			{
				onSuccess: (data) =>
					setPicked(
						new Set(
							data.candidates.filter((c) => c.checked).map((c) => c.path),
						),
					),
			},
		);
	};
	useEffect(() => {
		if (autoStart && !started.current) start();
	});

	const data = scan.data;
	const openRows =
		phase === "results"
			? 0
			: phase === "list" && data
				? data.candidates.filter((c) => !c.alreadyAdded).length
				: null;
	useEffect(() => onOpenRows?.(openRows), [openRows, onOpenRows]);
	const byPath = useMemo(
		() => new Map((data?.candidates ?? []).map((c) => [c.path, c])),
		[data],
	);

	// One completion owns the hand-off: Continue and a late Retry never both navigate.
	const ending = useRef(false);
	const finish = (rows: ProjectImportResult["results"]) => {
		if (ending.current) return;
		const ended = rows
			.filter((r) => r.repositoryId && r.outcome !== "failed")
			.map((r) => ({ r, c: byPath.get(r.path) }))
			.sort((a, b) => (b.c?.lastUsed ?? -1) - (a.c?.lastUsed ?? -1))[0];
		if (!ended?.r.repositoryId) return;
		ending.current = true;
		onDone({
			added: rows.filter((r) => r.outcome === "added").length,
			repositoryId: ended.r.repositoryId,
			agents: (ended.c?.agents ?? []).map((a) => ({
				agent: a.agent,
				lastUsed: a.lastUsed,
			})),
		});
	};

	// A failed Add or Retry keeps the phase, so its alert takes focus from the disabled button.
	const focusAlert = () =>
		requestAnimationFrame(() =>
			box.current?.querySelector<HTMLElement>('[role="alert"]')?.focus(),
		);
	const send = (paths: string[]) =>
		!ending.current &&
		commit.mutate(
			{ paths },
			{
				onError: focusAlert,
				onSuccess: ({ results: got }) => {
					// A retry replaces only the rows it resent; the rest keep their outcome.
					const merged = [
						...(results ?? []).filter((r) => !paths.includes(r.path)),
						...got,
					];
					setResults(merged);
					if (merged.every((r) => r.outcome !== "failed")) finish(merged);
				},
			},
		);

	if (!started.current && !scan.isPending && !data) return <>{head?.(start)}</>;

	const commitError = commit.isError ? getErrorMessage(commit.error) : null;

	return (
		<div ref={box} className="min-w-0">
			{scan.isPending ? (
				<ImportScanning />
			) : scan.isError || !data ? (
				<ImportFailed
					busy={getErrorMessage(scan.error) === "BUSY"}
					onRetry={start}
					onChooseFolder={onChooseFolder}
				/>
			) : results ? (
				<ImportResults
					results={results}
					byPath={byPath}
					pending={commit.isPending}
					error={commitError}
					onRetry={() =>
						send(
							results.filter((r) => r.outcome === "failed").map((r) => r.path),
						)
					}
					onContinue={() => finish(results)}
					onChooseFolder={onChooseFolder}
					doneAction={doneAction}
				/>
			) : (
				<ImportList
					data={data}
					picked={picked ?? new Set()}
					setPicked={setPicked}
					filter={filter}
					setFilter={setFilter}
					pending={commit.isPending}
					error={commitError}
					onAdd={(paths) => send(paths)}
					onChooseFolder={onChooseFolder}
					doneAction={doneAction}
					actionsIn={actionsIn}
					used={used}
				/>
			)}
		</div>
	);
}

/** While the scan runs: it settles within about 5 s. */
export function ImportScanning() {
	return (
		<p
			className="flex items-center gap-2 py-3 text-body text-text-2 outline-none"
			role="status"
			tabIndex={-1}
			data-import-focus
			data-testid="import-scanning"
		>
			<Ring />
			Looking for projects
		</p>
	);
}

export function ImportList({
	data,
	picked,
	setPicked,
	filter,
	setFilter,
	pending,
	error,
	onAdd,
	onChooseFolder,
	doneAction,
	actionsIn,
	used = [],
}: {
	used?: readonly number[];
	actionsIn?: HTMLElement | null;
	data: ProjectImportScan;
	picked: Set<string>;
	setPicked: (s: Set<string>) => void;
	filter: string;
	setFilter: (s: string) => void;
	pending: boolean;
	error: string | null;
	onAdd: (paths: string[]) => void;
	onChooseFolder: () => void;
	doneAction?: DoneAction;
}) {
	const [now] = useState(() => Date.now());
	const names = new Map(data.agents.map((a) => [a.agent, a.name]));
	const open = data.candidates.filter((c) => !c.alreadyAdded);
	const added = data.candidates.filter((c) => c.alreadyAdded);
	const needle = filter.trim().toLowerCase();
	const shown = needle
		? open.filter(
				(c) =>
					c.name.toLowerCase().includes(needle) ||
					c.shownPath.toLowerCase().includes(needle) ||
					(c.remote ?? "").toLowerCase().includes(needle),
			)
		: open;
	const chosen = open.filter((c) => picked.has(c.path)).map((c) => c.path);
	const shownPaths = new Set(shown.map((c) => c.path));
	const hiddenChosen = chosen.filter((p) => !shownPaths.has(p)).length;
	const n = chosen.length;
	const addLabel =
		n === 0 ? "Add projects" : n === 1 ? "Add 1 project" : `Add ${n} projects`;
	const toggle = (p: string, on: boolean) => {
		const next = new Set(picked);
		if (on) next.add(p);
		else next.delete(p);
		setPicked(next);
	};

	return (
		<div className="grid min-w-0 gap-3" data-testid="import-list">
			{open.length === 0 ? (
				<div tabIndex={-1} data-import-focus className="outline-none">
					<Empty
						text={added.length > 0 ? "All already added" : "No projects found"}
						testId="import-empty"
						className="text-text-1"
						action={
							<span className="flex flex-wrap items-center justify-center gap-3">
								{doneAction && (
									<Button
										type="button"
										onClick={doneAction.onClick}
										data-testid="import-done"
									>
										{doneAction.label}
									</Button>
								)}
								<Button
									type="button"
									variant={doneAction ? "secondary" : "default"}
									onClick={onChooseFolder}
									data-testid="import-choose-folder"
								>
									<FolderOpen />
									Choose a folder
								</Button>
							</span>
						}
					/>
				</div>
			) : (
				<>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p
							// The Filter beside it is 12 px taller; the margin keeps its top in view when this scrolls up.
							className="scroll-mt-1.5 text-body text-text-2 outline-none"
							tabIndex={-1}
							data-import-focus
							data-testid="import-count"
						>
							{open.length} {open.length === 1 ? "project" : "projects"} found
						</p>
						{open.length > FILTER_FROM && (
							<Input
								value={filter}
								onChange={(e) => setFilter(e.target.value)}
								placeholder="Filter"
								aria-label="Filter projects"
								className="h-8 w-full max-w-56"
								data-testid="import-filter"
							/>
						)}
					</div>
					<ul
						className={cn(
							"grid gap-px rounded-surface bg-surface-2 p-1",
							!actionsIn && "max-h-80 overflow-y-auto",
						)}
						aria-label="Projects found"
					>
						{shown.map((c) => (
							<Row
								key={c.path}
								c={c}
								now={now}
								names={names}
								used={used}
								checked={picked.has(c.path)}
								onChange={(on) => toggle(c.path, on)}
							/>
						))}
						{shown.length === 0 && (
							<li className="px-2 py-1.5 text-meta text-text-3">No matches</li>
						)}
					</ul>
					{(hiddenChosen > 0 || chosen.length > 0) && (
						<p
							className="flex flex-wrap items-center gap-2 text-meta text-text-2"
							data-testid="import-selection"
						>
							{hiddenChosen > 0 &&
								`${hiddenChosen} checked ${hiddenChosen === 1 ? "project is" : "projects are"} hidden by the filter.`}
							<Button
								type="button"
								variant="text"
								size="sm"
								className="-ml-2"
								onClick={() => setPicked(new Set())}
								data-testid="import-clear"
							>
								Clear selection
							</Button>
						</p>
					)}
				</>
			)}
			{added.length > 0 && (
				<AlreadyAdded rows={added} now={now} names={names} />
			)}
			<Notes data={data} />
			{error && (
				<p
					className="text-meta text-danger outline-none"
					role="alert"
					tabIndex={-1}
				>
					{error}
				</p>
			)}
			{open.length > 0 &&
				portalTo(
					actionsIn,
					<div className="flex flex-wrap justify-end gap-2">
						<Button
							type="button"
							variant="text"
							onClick={onChooseFolder}
							data-testid="import-choose-folder"
						>
							<FolderOpen />
							Choose a folder
						</Button>
						<Button
							type="button"
							disabled={n === 0 || pending}
							onClick={() => onAdd(chosen)}
							data-testid="import-add"
						>
							{pending && <Ring className="text-current" />}
							{addLabel}
						</Button>
					</div>,
				)}
		</div>
	);
}

const portalTo = (to: HTMLElement | null | undefined, node: React.ReactNode) =>
	to ? createPortal(node, to) : node;

function Row({
	c,
	now,
	names,
	checked,
	onChange,
	disabled = false,
	used = [],
}: {
	used?: readonly number[];
	c: ImportCandidate;
	now: number;
	names: ReadonlyMap<string, string>;
	checked: boolean;
	onChange?: (on: boolean) => void;
	disabled?: boolean;
}) {
	const id = useId();
	const talks = c.agents.reduce((n, a) => n + a.sessions, 0);
	const remote = c.remote ? remoteWords(c.remote) : null;
	return (
		<li
			className={cn(
				"flex min-w-0 items-center gap-2.5 rounded-control px-2 py-1.5",
				!disabled && "hover:bg-surface-3",
			)}
			data-testid="import-row"
			data-checked={checked}
		>
			{disabled ? (
				<Check aria-hidden className="size-4 shrink-0 text-text-3" />
			) : (
				<Checkbox
					id={id}
					checked={checked}
					onCheckedChange={(v) => onChange?.(v === true)}
					aria-labelledby={`${id}-name ${id}-path`}
					// A 24 px hit area around the 16 px box (rule 19); 48 px on touch, as every control there.
					className="relative after:absolute after:top-1/2 after:left-1/2 after:size-6 pointer-coarse:after:size-12 max-md:after:size-12 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] data-[state=unchecked]:ring-1 data-[state=unchecked]:ring-text-3 data-[state=unchecked]:ring-inset"
				/>
			)}
			<ProjectMarkView
				name={c.name}
				sign={{ kind: "letter", tone: signToneFor(c.name, used) }}
				images={false}
				size="import"
			/>
			<label
				htmlFor={disabled ? undefined : id}
				className="grid min-w-0 flex-1 cursor-pointer gap-0.5"
			>
				<Text
					id={`${id}-name`}
					overflow="truncate"
					className="text-body text-text-1"
				>
					{c.name}
				</Text>
				<span className="flex min-w-0 items-center gap-1.5 text-meta text-text-3">
					{c.plain ? (
						<Folder aria-hidden className="size-3.5 shrink-0" />
					) : (
						<HostLogo host={remote?.host} />
					)}
					{remote && (
						<Text overflow="truncate" className="max-w-[50%] shrink-0">
							{remote.name}
						</Text>
					)}
					<span id={`${id}-path`} className="flex min-w-0 flex-1">
						<PathTail path={c.shownPath} className="min-w-0 flex-1" />
					</span>
				</span>
			</label>
			<span className="flex shrink-0 flex-col items-end gap-0.5">
				<span className="flex items-center gap-2">
					<span className="flex items-center gap-1 has-[[data-clear-space]]:gap-2">
						{c.agents.slice(0, MARKS).map((a) => (
							<Hint
								key={a.agent}
								label={names.get(a.agent) ?? a.agent}
								meta={`${a.sessions} ${a.sessions === 1 ? "conversation" : "conversations"}`}
							>
								<span
									role="img"
									aria-label={names.get(a.agent) ?? a.agent}
									className="flex"
								>
									<AgentMark id={a.agent} size="page" />
								</span>
							</Hint>
						))}
						{c.agents.length > MARKS && (
							<Hint
								label={c.agents
									.slice(MARKS)
									.map((a) => names.get(a.agent) ?? a.agent)
									.join(", ")}
							>
								<span
									role="img"
									aria-label={`and ${c.agents
										.slice(MARKS)
										.map((a) => names.get(a.agent) ?? a.agent)
										.join(", ")}`}
									className="text-meta text-text-3"
								>
									+{c.agents.length - MARKS}
								</span>
							</Hint>
						)}
					</span>
					{c.lastUsed !== null && (
						<Time
							at={c.lastUsed}
							now={now}
							past
							className="w-8 text-right text-meta text-text-3"
						/>
					)}
				</span>
				<span
					className="text-meta text-text-3 tabular-nums"
					data-testid="import-conversations"
				>
					{talks} {talks === 1 ? "conversation" : "conversations"}
				</span>
			</span>
		</li>
	);
}

function AlreadyAdded({
	rows,
	now,
	names,
}: {
	rows: readonly ImportCandidate[];
	now: number;
	names: ReadonlyMap<string, string>;
}) {
	const [open, setOpen] = useState(false);
	return (
		<div className="grid gap-1" data-testid="import-already">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className="flex w-fit items-center gap-1 rounded-control px-1 text-meta text-text-2 hover:text-text-1"
			>
				<ChevronRight
					aria-hidden
					className={cn("size-3.5 transition-transform", open && "rotate-90")}
				/>
				Already added ({rows.length})
			</button>
			{open && (
				<ul className="grid gap-px rounded-surface bg-surface-2 p-1">
					{rows.map((c) => (
						<Row key={c.path} c={c} now={now} names={names} checked disabled />
					))}
				</ul>
			)}
		</div>
	);
}

function Notes({ data }: { data: ProjectImportScan }) {
	const lines = [
		...data.agents.map(agentLineText),
		...(data.dropped.otherDrives
			? [`${data.dropped.otherDrives} on other drives, not read`]
			: []),
		...(data.dropped.notInTime
			? [`${data.dropped.notInTime} not checked in time`]
			: []),
		...(data.dropped.overLimit
			? [`${data.dropped.overLimit} older not shown`]
			: []),
	];
	return (
		<ul
			className="flex flex-wrap gap-x-2 gap-y-0.5 text-meta text-text-3"
			aria-label="What each agent's history gave"
			data-testid="import-notes"
		>
			{lines.map((l) => (
				<li
					key={l}
					className="after:ml-2 after:content-['·'] last:after:content-none"
				>
					{l}
				</li>
			))}
		</ul>
	);
}

export function ImportResults({
	results,
	byPath,
	pending,
	error = null,
	onRetry,
	onContinue,
	onChooseFolder,
	doneAction,
}: {
	results: ProjectImportResult["results"];
	byPath: Map<string, ImportCandidate>;
	pending: boolean;
	/** The Retry request itself failed: the rows above are the last answer. */
	error?: string | null;
	onRetry: () => void;
	onContinue: () => void;
	onChooseFolder: () => void;
	/** First run's way on, so a screen whose every row failed still leaves. */
	doneAction?: DoneAction;
}) {
	const failed = results.filter((r) => r.outcome === "failed").length;
	const anyDone = results.some((r) => r.outcome !== "failed");
	const word = { added: "Added", "already-added": "Already added" } as const;
	return (
		<div className="grid gap-3" data-testid="import-results">
			{/* Retry sits on the line that reports the failure, not with the way on. */}
			<div
				className="flex flex-wrap items-center gap-2"
				data-testid="import-results-summary"
			>
				<p
					className="text-body text-text-1 outline-none"
					role="status"
					tabIndex={-1}
					data-import-focus
				>
					{failed === results.length
						? "No project could be added."
						: `${failed} of ${results.length} could not be added.`}
				</p>
				<Button
					type="button"
					variant="text"
					size="sm"
					disabled={pending}
					onClick={onRetry}
					data-testid="import-retry"
				>
					{pending && <Ring className="text-current" />}
					Retry
				</Button>
			</div>
			<ul className="grid gap-px rounded-surface bg-surface-2 p-1">
				{results.map((r) => {
					const c = byPath.get(r.path);
					return (
						<li
							key={r.path}
							className="flex min-w-0 items-start gap-2 px-2 py-1.5"
							data-testid="import-result"
							data-outcome={r.outcome}
						>
							{r.outcome === "failed" ? (
								<CircleAlert
									aria-hidden
									className="mt-0.5 size-4 shrink-0 text-danger"
								/>
							) : (
								<Check
									aria-hidden
									className="mt-0.5 size-4 shrink-0 text-text-3"
								/>
							)}
							<span className="grid min-w-0 gap-0.5">
								<Text overflow="truncate" className="text-body text-text-1">
									{c?.name ?? r.path}
								</Text>
								<span
									className={cn(
										"text-meta",
										r.outcome === "failed" ? "text-danger" : "text-text-3",
									)}
								>
									{r.outcome === "failed"
										? (r.reason ?? "Could not be added.")
										: word[r.outcome]}
								</span>
							</span>
						</li>
					);
				})}
			</ul>
			{error && (
				<p
					className="text-meta text-danger outline-none"
					role="alert"
					tabIndex={-1}
					data-testid="import-retry-error"
				>
					Retry did not go through: {error}
				</p>
			)}
			<div className="flex flex-wrap justify-end gap-2">
				{anyDone ? (
					<Button
						type="button"
						disabled={pending}
						onClick={onContinue}
						data-testid="import-continue"
					>
						Continue
					</Button>
				) : (
					<>
						{doneAction && (
							<Button
								type="button"
								onClick={doneAction.onClick}
								data-testid="import-done"
							>
								{doneAction.label}
							</Button>
						)}
						<Button
							type="button"
							variant={doneAction ? "secondary" : "default"}
							onClick={onChooseFolder}
							data-testid="import-choose-folder"
						>
							<FolderOpen />
							Choose a folder
						</Button>
					</>
				)}
			</div>
		</div>
	);
}
