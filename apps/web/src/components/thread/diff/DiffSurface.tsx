// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	DiffScope,
	RunWorkspace,
	WorktreeRepoChanges,
} from "@prismalens/wire";
import { useQueryClient } from "@tanstack/react-query";
import {
	ChevronDown,
	ChevronLeft,
	ChevronUp,
	Columns2,
	Rows2,
	WrapText,
} from "lucide-react";
import {
	type ComponentProps,
	type Ref,
	type SyntheticEvent,
	useDeferredValue,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	Picker as PickerImpl,
	PickerOption,
} from "@/components/kit/Picker";
import { Hint } from "@/components/shared/Hint";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { copyPath } from "@/lib/clipboard";
import { notice } from "@/lib/feedback";
import {
	FILE_GROUP_IDS,
	type FileGroup,
	fileGroupOf,
	foldsBehindLoad,
} from "@/lib/file-groups";
import { markFirstContent } from "@/lib/first-paint";
import { lazyPart, useAfterFirstPaint } from "@/lib/lazy";
import { openInEditor } from "@/lib/open-on-host";
import { splitPatch } from "@/lib/run-panel";
import { noiseLine, reviewTurn } from "@/lib/turn-review";
import { cn } from "@/lib/utils";
import { sendReference } from "../composer/quote";
import type { PanelSearch } from "../panel/panel-model";
import type { ChangesBase as ChangesBaseImpl } from "./ChangesBase";
import {
	type DiffTreeProps,
	DiffTreeStandIn,
	standInRows,
} from "./DiffTreeStandIn";
import type { DiffFileCtx } from "./diff.actions";
import type { FileDiffPane as FileDiffPaneImpl } from "./FileDiffPane";
import { FileGroupBar, groupCounts } from "./FileGroups";
import { LazyTurnUndo } from "./LazyTurnUndo";
import { PatchStandIn } from "./PatchStandIn";
import type { PatchHunk } from "./patch-lines";
import {
	filePatchOptions,
	revertKey,
	revertOrSay,
	revertToast,
	useFilePatch,
	useRevert,
	useScopedChanges,
} from "./use-scoped-changes";

// The patch viewer and its highlighter load after the tree paints (#1101 category 16 item 7).
// Meanwhile the patch draws as plain rows once it is in, so its code isn't on the first patch's path.
// The pickers' code follows the first paint; until then each draws as its trigger alone (#1130).
const Picker = lazyPart<ComponentProps<typeof PickerImpl>>(
	() => import("@/components/kit/Picker").then((m) => m.Picker),
	(p) => (
		<span
			className="inline-flex h-7 shrink-0 items-center rounded-control px-2 text-body font-medium text-text-2"
			data-testid={p.testId}
		>
			{p.options.find((o) => o.id === p.value)?.name ?? p.label}
		</span>
	),
	{ now: true },
);
const FileDiffPane = lazyPart<ComponentProps<typeof FileDiffPaneImpl>>(
	() => import("./FileDiffPane").then((m) => m.FileDiffPane),
	(p) => <PatchWhileLoading {...p} />,
);

function PatchWhileLoading(p: ComponentProps<typeof FileDiffPaneImpl>) {
	const readable = p.status !== "link" && p.status !== "submodule";
	const remote = useFilePatch(
		p.runId,
		p.repo.repo,
		p.repo.scoped,
		p.path,
		p.perFile && readable && !p.folded,
	);
	const patch =
		p.inline ?? (remote.data?.state === "ok" ? remote.data.patch : null);
	return patch ? <PatchStandIn patch={patch} wrap={p.wrap} /> : <Loading />;
}
const ChangesBase = lazyPart<ComponentProps<typeof ChangesBaseImpl>>(
	() => import("./ChangesBase").then((m) => m.ChangesBase),
	(p) => (
		<span
			className="inline-flex h-7 shrink-0 items-center rounded-control px-2 text-body font-medium text-text-2"
			data-testid="changes-base"
		>
			{p.against ? `vs ${p.against.name}` : "vs start"}
		</span>
	),
	{ now: true },
);
const FileView = lazyPart(
	() => import("./FileView").then((m) => m.FileView),
	<Loading />,
);
// The tree's library loads after first content; its first rows draw as plain markup meanwhile.
const DiffTree = lazyPart<DiffTreeProps>(
	() => import("./DiffTree").then((m) => m.DiffTree),
	(p) => <DiffTreeStandIn {...p} />,
	{ afterFirstContent: true },
);

/** The tree's code, fetched before the pane opens; the caller already holds a lane turn (#1130). */
export const preloadDiffParts = () => DiffTree.preload(true);

/** The library's first build is a long task: the plain rows paint with the pane, it follows (#1130). */
function TreeAfterPaint(p: DiffTreeProps) {
	return useAfterFirstPaint() ? (
		<DiffTree {...p} />
	) : (
		<DiffTreeStandIn {...p} />
	);
}

export const SCOPE_WORDS: Record<DiffScope, { label: string; detail: string }> =
	{
		all: {
			label: "All changes",
			detail: "Every change since the branch it is compared with",
		},
		turn: { label: "This turn", detail: "What one agent turn changed" },
		uncommitted: {
			label: "Uncommitted",
			detail: "Changes since the last commit",
		},
		outside: {
			label: "Outside turns",
			detail: "Changed between or after the agent's turns",
		},
	};
const SCOPES = ["all", "turn", "uncommitted", "outside"] as const;

type TurnRef = { seq: number; ended?: boolean };

/** The repository each thread's Changes tab showed last, by thread id. */
const pickedRepo = new Map<string, string>();

/**
 * The scope is one picker in the summary line (#1101 category 16): the latest turn reads
 * "This turn", earlier ones sit under Earlier turns as `turn:<seq>`.
 */
export function scopeOptions(turns: readonly TurnRef[]): PickerOption[] {
	const earlier = turns.slice(0, -1);
	return [
		...SCOPES.map((s) => ({
			id: s,
			name: SCOPE_WORDS[s].label,
			description: SCOPE_WORDS[s].detail,
			testId: `diff-scope-${s}`,
		})),
		...earlier.map((t, i) => ({
			id: `turn:${t.seq}`,
			name: `Turn ${i + 1}`,
			group: "Earlier turns",
			testId: `diff-scope-turn-${t.seq}`,
		})),
	];
}

export function scopeValue(
	scope: DiffScope,
	turn: number | null | undefined,
	turns: readonly TurnRef[],
): string {
	if (scope !== "turn") return scope;
	const latest = turns.at(-1)?.seq;
	return turn == null || turn === latest ? "turn" : `turn:${turn}`;
}

export function scopeSearch(id: string): PanelSearch {
	if (id.startsWith("turn:"))
		return { scope: "turn", turn: Number(id.slice(5)) };
	return { scope: id as DiffScope };
}
export type ViewStyle = "auto" | "split" | "unified";

/** The view's toggles; with neither style pressed the diff goes split when there is room. */
const VIEW_TOGGLES = [
	{ id: "unified", label: "Unified", icon: Rows2 },
	{ id: "split", label: "Side by side", icon: Columns2 },
	{ id: "wrap", label: "Wrap lines", icon: WrapText },
] as const;

const bulkOf = (files: readonly { add: number; del: number }[]) => ({
	add: files.reduce((n, f) => n + f.add, 0),
	del: files.reduce((n, f) => n + f.del, 0),
});
const PREFS_KEY = "pl.diff.prefs";

interface Prefs {
	style: ViewStyle;
	wrap: boolean;
	/** File kinds left out of the tree. */
	hidden: FileGroup[];
}

function readPrefs(): Prefs {
	try {
		const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as {
			style?: unknown;
			wrap?: unknown;
			hidden?: unknown;
		};
		return {
			style: v.style === "split" || v.style === "unified" ? v.style : "auto",
			wrap: v.wrap !== false,
			hidden: Array.isArray(v.hidden)
				? FILE_GROUP_IDS.filter((g) => (v.hidden as unknown[]).includes(g))
				: [],
		};
	} catch {
		return { style: "auto", wrap: true, hidden: [] };
	}
}

/**
 * The library words a gap "N unmodified lines" or, when it cannot count, a hedged
 * sentence; both read as the one control they are (#1101 category 16).
 */
export const SEPARATOR_CSS =
	'[data-unmodified-lines]{font-size:0}[data-unmodified-lines]::after{content:"Show more lines";font-size:var(--diffs-font-size,13px)}';

/** Split needs room for two columns of code; narrower goes unified by itself (#1101 category 16). */
export const SPLIT_MIN_PX = 720;

export type Note =
	| { kind: "draft" }
	| { kind: "added"; text: string }
	| { kind: "hunk"; hunk: PatchHunk };

/**
 * The thread's one diff surface (#1101 category 16): a scope, a file tree with a filter and
 * +/−, split or unified diffs with wrap and expandable context, line comments that go to the
 * composer as chips, and revert by file or hunk, each confirmed and undoable.
 */
export function DiffSurface({
	runId,
	threadId,
	live,
	workspace,
	search,
	onSearch,
}: {
	runId: string;
	threadId: string;
	live: boolean;
	workspace: RunWorkspace;
	search: PanelSearch;
	onSearch: (next: PanelSearch) => void;
}) {
	const scope: DiffScope = search.scope ?? "all";
	const query = useScopedChanges(runId, scope, search.turn, live);
	// With no tree to draw (nothing changed, or the read failed), the answer is the content.
	const settled = !query.isLoading;
	useEffect(() => {
		if (
			settled &&
			!query.data?.repos.some((r) => r.state === "ok" && r.files.length)
		)
			markFirstContent();
	}, [settled, query.data]);
	// Kept per thread for this tab's life: switching panels drops the address's own fields.
	const [repoName, setRepoNameState] = useState(() => pickedRepo.get(threadId));
	const setRepoName = (name: string) => {
		pickedRepo.set(threadId, name);
		setRepoNameState(name);
	};
	const [prefs, setPrefsState] = useState(readPrefs);
	const setPrefs = (next: Partial<typeof prefs>) =>
		setPrefsState((p) => {
			const out = { ...p, ...next };
			try {
				localStorage.setItem(PREFS_KEY, JSON.stringify(out));
			} catch {}
			return out;
		});
	const repos = query.data?.repos ?? [];
	const recovery = repos.find(
		(r) => r.state === "ok" && (r.scoped?.interrupted.length || r.scoped?.redo),
	);
	const revert = useRevert(runId);
	const recoveryScope = recovery?.state === "ok" ? recovery.scoped : undefined;
	const interrupted = recoveryScope?.interrupted[0];
	const revertId = interrupted ?? recoveryScope?.redo;
	const restore = async () => {
		if (!recoveryScope || !recovery || !revertId) return;
		const input = {
			repo: recovery.repo,
			scope: recoveryScope.scope,
			turn: recoveryScope.turn ?? undefined,
			from: recoveryScope.from,
			target: { kind: "undo" as const, revertId },
			expect: {},
		};
		const result = await revertOrSay(
			runId,
			revert,
			notice,
			"Not restored",
		)(input);
		if (result)
			notice(
				revertToast(
					result,
					"Files restored",
					"Not restored",
					revertKey(runId, input),
				),
			);
	};
	const fromPath = search.path?.split(":")[0];
	const wanted = repos.findIndex((r) => r.repo === fromPath);
	const repo =
		repos[wanted] ?? repos.find((r) => r.repo === repoName) ?? repos[0];
	// The whole file this diff opened by itself (a revert took the asked file out of the diff)
	// goes back to the diff once the file is in it again, as after an Undo (#1130).
	const autoFile = useRef<AutoFile | null>(null);
	const askedInDiff =
		!!search.path &&
		repos.some(
			(r) =>
				r.state === "ok" &&
				r.files.some((f) => `${r.repo}:${f.path}` === search.path),
		);
	useEffect(() => {
		const auto = autoFile.current;
		if (!auto) return;
		if (search.view !== "file") {
			// Left by hand, or not shown yet: the switch is in the same commit as this effect.
			if (auto.shown) autoFile.current = null;
			return;
		}
		if (auto.path !== search.path) autoFile.current = null;
		else if (!askedInDiff) auto.shown = true;
		else {
			autoFile.current = null;
			onSearch({ ...search, view: undefined });
		}
	}, [askedInDiff, search, onSearch]);
	/** Back from the whole file: its View file button takes the focus Back had. */
	const [cameBack, setCameBack] = useState(false);
	const ok = repo?.state === "ok" ? repo : null;
	const scoped = ok?.scoped;
	// A turn with no snapshot answers with no turn list, so the whole diff's keeps the picker's choices.
	const unsaved =
		repo?.state === "unavailable" && repo.reason === "no-snapshot";
	const whole = useScopedChanges(unsaved ? runId : "", "all", undefined, false);
	const listed = whole.data?.repos.find((r) => r.repo === repo?.repo);
	const turns =
		scoped?.turns ??
		(unsaved && listed?.state === "ok" ? listed.scoped?.turns : undefined) ??
		[];
	const turnShown = scoped?.turn ?? (unsaved ? search.turn : undefined);
	const [scopeOpen, setScopeOpen] = useState(false);
	const scoping = scopeValue(scope, turnShown, turns) !== "all";
	// Bulk (lockfiles, snapshots, generated) is counted apart, out of the reviewed total (#1110).
	// Once per answer: a file pick re-renders this, and 1,000 files cost 100+ ms to classify.
	const okFiles = ok?.files;
	const review = useMemo(
		() =>
			okFiles
				? reviewTurn(
						okFiles.map((f) => ({
							path: f.path,
							add: f.additions ?? 0,
							del: f.deletions ?? 0,
							status: f.status,
						})),
					)
				: null,
		[okFiles],
	);
	const noise = useMemo(
		() => (review ? noiseLine(review.noise) : null),
		[review],
	);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: C opens the scope from anywhere in the pane; the picker is the keyboard path.
		<div
			className="flex min-h-0 flex-1 flex-col @container"
			data-testid="diff-surface"
			data-scope={scope}
			onKeyDown={(e) => {
				const t = e.target as HTMLElement;
				if (
					e.key.toLowerCase() !== "c" ||
					e.ctrlKey ||
					e.metaKey ||
					e.altKey ||
					t.closest("input, textarea, [contenteditable=true]")
				)
					return;
				e.preventDefault();
				e.stopPropagation();
				setScopeOpen(true);
			}}
		>
			<div className="flex shrink-0 flex-wrap items-center gap-1.5 px-2 pt-1.5 pb-1">
				{repos.length > 1 && (
					<Picker
						label="Repository"
						side="bottom"
						value={repo?.repo ?? ""}
						onChange={setRepoName}
						options={repos.map((r) => ({
							id: r.repo,
							name: r.repo,
							testId: "diff-repo-option",
						}))}
					/>
				)}
				<span className="relative inline-flex shrink-0">
					<Picker
						label="Compare"
						side="bottom"
						testId="diff-scope"
						open={scopeOpen}
						onOpenChange={setScopeOpen}
						value={scopeValue(scope, turnShown, turns)}
						onChange={(id) => onSearch(scopeSearch(id))}
						options={scopeOptions(turns)}
					/>
					{scoping && (
						<span
							aria-hidden
							className="pointer-events-none absolute top-1 right-0.5 size-1.5 rounded-full bg-accent"
							data-testid="diff-scope-dot"
						/>
					)}
				</span>
				{ok && scoped?.against !== undefined && (
					<ChangesBase runId={runId} repo={ok.repo} against={scoped.against} />
				)}
				<p
					className="m-0 min-w-0 flex-1 truncate text-meta text-text-2 tabular-nums @max-sm:order-last @max-sm:basis-full @max-sm:px-2"
					data-testid="diff-scope-named"
				>
					{ok && review && (
						<>
							<span className="@max-sm:hidden">{"· "}</span>
							{ok.files.length} {ok.files.length === 1 ? "file" : "files"}{" "}
							<span className="text-ok" data-testid="diff-total-add">
								+{ok.additions}
							</span>{" "}
							<span className="text-danger" data-testid="diff-total-del">
								−{ok.deletions}
							</span>
							{noise && (
								<Hint
									label={`Bulk, not read line by line: +${bulkOf(review.noise).add} −${bulkOf(review.noise).del}`}
								>
									<span className="text-text-3"> · {noise}</span>
								</Hint>
							)}
							{scoped?.live ? " · working" : ""}
						</>
					)}
				</p>
				{scoping && (
					<button
						type="button"
						onClick={() => onSearch({ scope: "all" })}
						className="h-7 shrink-0 rounded-control px-1.5 text-meta text-text-2 hover:text-text-1"
						data-testid="diff-scope-clear"
					>
						Clear
					</button>
				)}
				{scope === "turn" &&
					scoped?.turn !== null &&
					scoped?.turn !== undefined && (
						<LazyTurnUndo runId={runId} turnId={scoped.turn} repo={ok?.repo} />
					)}
				<fieldset
					className="m-0 ml-auto flex shrink-0 items-center border-0 p-0"
					aria-label="Diff view"
					data-testid="diff-view"
				>
					{VIEW_TOGGLES.map((v) => {
						const on = v.id === "wrap" ? prefs.wrap : prefs.style === v.id;
						return (
							<Hint key={v.id} label={v.label}>
								<button
									type="button"
									aria-label={v.label}
									aria-pressed={on}
									onClick={() =>
										v.id === "wrap"
											? setPrefs({ wrap: !prefs.wrap })
											: setPrefs({ style: on ? "auto" : v.id })
									}
									className={cn(
										"grid size-7 shrink-0 place-items-center rounded-control outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:outline focus-visible:outline-accent",
										on ? "bg-surface-3 text-text-1" : "text-text-3",
									)}
									data-testid={`diff-style-${v.id}`}
								>
									<v.icon aria-hidden className="size-3.5" />
								</button>
							</Hint>
						);
					})}
				</fieldset>
			</div>
			{scoped?.against?.gone && (
				<p
					className="m-0 px-3 py-1 text-meta text-text-2"
					data-testid="changes-base-gone"
				>
					{scoped.against.gone} no longer exists, so this compares with{" "}
					{scoped.against.name}.
				</p>
			)}
			{revertId && (
				<div className="flex items-center gap-2 px-3 py-1 text-meta">
					{interrupted
						? `An interrupted change may have left files partly restored in ${interrupted.startsWith("turn-") ? workspace.repos.map((r) => r.name).join(", ") : recovery?.repo}.`
						: "The agent undid a turn."}
					<button
						type="button"
						className="underline"
						disabled={!!recoveryScope?.revert || revert.isPending}
						onClick={() => void restore()}
					>
						{interrupted ? "Restore files" : "Redo"}
					</button>
				</div>
			)}
			{search.view === "file" && search.path?.includes(":") ? (
				<FileView
					threadId={threadId}
					workspace={workspace}
					at={{
						root: search.path.split(":")[0] as string,
						path: search.path.slice(search.path.indexOf(":") + 1),
					}}
					line={search.line ?? null}
					live={live}
					onBack={() => {
						setCameBack(true);
						onSearch({ ...search, view: undefined });
					}}
					backLabel="Changes"
				/>
			) : query.isLoading ? (
				<div className="px-3 pt-3">
					<Loading rows={4} />
				</div>
			) : query.error || !query.data ? (
				<Problem
					className="px-3"
					text="Changes did not load"
					onRetry={() => void query.refetch()}
				/>
			) : !repo ? (
				<Empty className="px-3" text="No code here" testId="diff-none" />
			) : repo.state === "unavailable" ? (
				<Empty
					className="px-3"
					text={
						repo.reason === "no-snapshot"
							? scope === "outside"
								? "No turn has ended yet"
								: "This turn was not saved, so its changes can't be shown or undone"
							: repo.reason === "removed"
								? "Workspace removed"
								: "Workspace not available"
					}
					testId="diff-unavailable"
				/>
			) : (
				<RepoDiff
					key={`${repo.repo}:${scope}:${scoped?.turn ?? ""}`}
					runId={runId}
					threadId={threadId}
					workspace={workspace}
					repo={repo}
					scope={scope}
					style={prefs.style}
					wrap={prefs.wrap}
					hidden={prefs.hidden}
					onToggleGroup={(g) =>
						setPrefs({
							hidden: prefs.hidden.includes(g)
								? prefs.hidden.filter((x) => x !== g)
								: [...prefs.hidden, g],
						})
					}
					search={search}
					onSearch={onSearch}
					autoFile={autoFile}
					focusView={cameBack}
					onViewFocused={() => setCameBack(false)}
				/>
			)}
		</div>
	);
}

/** The PR view's Files tab: the same surface against the base, its picks kept in the tab. */
export function PrFiles(props: {
	runId: string;
	threadId: string;
	live: boolean;
	workspace: RunWorkspace;
}) {
	const [search, setSearch] = useState<PanelSearch>({ scope: "all" });
	return <DiffSurface {...props} search={search} onSearch={setSearch} />;
}

export type OkRepo = Extract<WorktreeRepoChanges, { state: "ok" }>;

export function diffLineAt(
	e: SyntheticEvent,
): { side: "additions" | "deletions"; n: number } | null {
	for (const el of e.nativeEvent.composedPath()) {
		if (!(el instanceof HTMLElement) || !el.dataset.line) continue;
		const n = Number(el.dataset.line);
		if (!Number.isFinite(n)) return null;
		return {
			side:
				el.dataset.lineType === "change-deletion" ? "deletions" : "additions",
			n,
		};
	}
	return null;
}

type AutoFile = { path: string; shown: boolean };

function RepoDiff({
	runId,
	threadId,
	workspace,
	repo,
	scope,
	style,
	wrap,
	hidden,
	onToggleGroup,
	search,
	onSearch,
	autoFile,
	focusView,
	onViewFocused,
}: {
	runId: string;
	threadId: string;
	workspace: RunWorkspace;
	repo: OkRepo;
	scope: DiffScope;
	style: ViewStyle;
	wrap: boolean;
	hidden: readonly FileGroup[];
	onToggleGroup: (group: FileGroup) => void;
	search: PanelSearch;
	onSearch: (next: PanelSearch) => void;
	/** The path this diff itself opened whole, so it can come back to the diff. */
	autoFile?: { current: AutoFile | null };
	focusView: boolean;
	onViewFocused: () => void;
}) {
	const scoped = repo.scoped;
	const client = useQueryClient();
	const patches = useMemo(
		() => (repo.patch ? splitPatch(repo.patch) : []),
		[repo.patch],
	);
	const counts = useMemo(() => groupCounts(repo.files), [repo.files]);
	const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
	const visible = useMemo(
		() => repo.files.filter((f) => !hiddenSet.has(fileGroupOf(f.path))),
		[repo.files, hiddenSet],
	);
	const prefix = `${repo.repo}:`;
	const asked = search.path?.startsWith(prefix)
		? search.path.slice(prefix.length)
		: null;
	// A line asked of a file this diff doesn't touch (a review comment on an older change) opens the file.
	const askedOutside =
		!!asked && !!search.line && !repo.files.some((f) => f.path === asked);
	useEffect(() => {
		if (!askedOutside) return;
		if (autoFile && search.path)
			autoFile.current = { path: search.path, shown: false };
		onSearch({ ...search, view: "file" });
	}, [askedOutside, onSearch, search, autoFile]);
	// The tab opens on a file worth reading: shown in the tree and not folded behind Load.
	const readable = visible.filter((f) => !foldsBehindLoad(f));
	const shown =
		asked && repo.files.some((f) => f.path === asked)
			? asked
			: pickShownFile(readable.length ? readable : repo.files, null);
	const outside = new Set(scoped?.outside ?? []);
	const perFile = repo.omitted === "per-file" && !!scoped;
	// The open file's patch is asked for here, before its pane's code, and first on a slow link.
	const shownFile = repo.files.find((f) => f.path === shown);
	const shownPatch = useFilePatch(
		runId,
		repo.repo,
		scoped ?? undefined,
		shown ?? "",
		perFile &&
			!!shownFile &&
			shownFile.status !== "link" &&
			shownFile.status !== "submodule" &&
			!foldsBehindLoad(shownFile),
	);
	const shownSettled = !shownPatch.isFetching;
	// The next two files' patches ride behind the open one, so stepping down the tree is instant.
	useEffect(() => {
		if (!perFile || !scoped || !shown || !shownSettled) return;
		const at = visible.findIndex((f) => f.path === shown);
		for (const f of visible.slice(at + 1, at + 3))
			if (
				f.status !== "link" &&
				f.status !== "submodule" &&
				!foldsBehindLoad(f)
			)
				void client.prefetchQuery(
					filePatchOptions(runId, repo.repo, scoped, f.path),
				);
	}, [perFile, scoped, shown, shownSettled, visible, client, runId, repo.repo]);
	// The tree marks a pick at once; the patch follows in its own render, so no one task does both.
	const paneFile = useDeferredValue(shown);
	// Narrow, the tree and the patch take turns at full height: a pick opens the file, Files goes back.
	const [narrowFile, setNarrowFile] = useState(!!asked);
	useEffect(() => {
		if (asked) setNarrowFile(true);
	}, [asked]);
	// Each turn hides the control that was pressed, so focus goes to its counterpart.
	const filesButton = useRef<HTMLButtonElement>(null);
	const [picked, setPicked] = useState(0);
	useEffect(() => {
		if (picked) filesButton.current?.focus();
	}, [picked]);
	const [focusOn, setFocusOn] = useState<string | null>(null);
	const order = useMemo(
		() =>
			standInRows(visible, Number.POSITIVE_INFINITY, true).flatMap((r) =>
				r.kind === "file" ? [r.path] : [],
			),
		[visible],
	);
	if (repo.files.length === 0)
		return (
			<Empty
				className="px-3"
				text={
					scoped?.scope === "all" && scoped.against?.contained
						? `Everything here is already in ${scoped.against.name}`
						: "No changes here"
				}
				testId="diff-empty"
			/>
		);
	const file = repo.files.find((f) => f.path === paneFile);
	const patch = patches.find((p) => p.path === paneFile);
	const pick = (p: string) => {
		if (!narrowFile) setPicked((n) => n + 1);
		setNarrowFile(true);
		onSearch({ ...search, path: `${prefix}${p}`, line: undefined });
	};
	const at = shown ? order.indexOf(shown) : -1;
	// A tree row's menu: the same file actions as the open file's header, plus Open diff.
	const rowCtx = (p: string): DiffFileCtx => {
		const at = cwdPath(workspace, repo.repo, p);
		return {
			openDiff: () => pick(p),
			viewFile: () =>
				onSearch({ ...search, path: `${prefix}${p}`, view: "file" }),
			openEditor: () => openInEditor(runId, at),
			copyPath: () => void copyPath(at),
			attach: () =>
				sendReference(threadId, {
					kind: "file",
					id: at,
					label: p.split("/").pop() ?? p,
				})
					? notice({ title: "Attached to your message" })
					: notice({
							title: "Open the composer to attach",
							variant: "neutral",
						}),
			revert: () => undefined,
			facts: { is: { tree: true } },
		};
	};
	return (
		<div className="flex min-h-0 flex-1 flex-col @xl:flex-row">
			<div
				className={cn(
					"flex min-h-0 flex-col @xl:w-72 @xl:shrink-0 @xl:shadow-[1px_0_0_var(--hairline)] @4xl:w-80",
					narrowFile ? "@max-xl:hidden" : "flex-1 @xl:flex-none",
				)}
				data-testid="diff-tree-column"
			>
				{counts.length > 1 && (
					<FileGroupBar
						counts={counts}
						hidden={hiddenSet}
						onToggle={onToggleGroup}
					/>
				)}
				<TreeAfterPaint
					files={visible}
					outside={outside}
					selected={shown}
					onPick={pick}
					focusOn={focusOn}
					onFocused={() => setFocusOn(null)}
					rowCtx={rowCtx}
				/>
			</div>
			<div
				className={cn(
					"flex min-h-0 min-w-0 flex-1 flex-col",
					!narrowFile && "@max-xl:hidden",
				)}
			>
				<NarrowFileBar
					at={at}
					count={order.length}
					filesRef={filesButton}
					onFiles={() => {
						setNarrowFile(false);
						setFocusOn(shown);
					}}
					onStep={(d) => {
						const next = order[at + d];
						if (next) pick(next);
					}}
				/>
				{file && (
					<FileDiffPane
						key={`${paneFile}:${scoped?.to ?? ""}`}
						runId={runId}
						threadId={threadId}
						workspace={workspace}
						repo={repo}
						scope={scope}
						path={file.path}
						status={file.status}
						inline={patch?.text ?? null}
						perFile={perFile}
						folded={foldsBehindLoad(file)}
						outside={outside.has(file.path)}
						line={asked === file.path ? (search.line ?? null) : null}
						style={style}
						wrap={wrap}
						focusView={focusView}
						onViewFocused={onViewFocused}
						onViewFile={(at) =>
							onSearch({
								...search,
								path: `${prefix}${file.path}`,
								view: "file",
								line: at,
							})
						}
					/>
				)}
			</div>
		</div>
	);
}

/** Narrow only: back to the file list, where this file sits in it, and the next or previous file. */
function NarrowFileBar({
	at,
	count,
	filesRef,
	onFiles,
	onStep,
}: {
	at: number;
	count: number;
	filesRef: Ref<HTMLButtonElement>;
	onFiles: () => void;
	onStep: (delta: -1 | 1) => void;
}) {
	const step =
		"grid size-11 shrink-0 place-items-center rounded-control text-text-2 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent disabled:text-text-3";
	return (
		<div
			className="flex shrink-0 items-center gap-1 px-1 shadow-[0_1px_0_var(--hairline)] @xl:hidden"
			data-testid="diff-narrow-bar"
		>
			<button
				ref={filesRef}
				type="button"
				onClick={onFiles}
				className="inline-flex min-h-11 items-center gap-1 rounded-control px-2 text-body text-text-1 outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent"
				data-testid="diff-narrow-files"
			>
				<ChevronLeft aria-hidden className="size-4" />
				Files
			</button>
			<span className="min-w-0 flex-1 text-center text-meta text-text-3 tabular-nums">
				{at >= 0 && `${at + 1} of ${count}`}
			</span>
			<button
				type="button"
				aria-label="Previous file"
				disabled={at <= 0}
				onClick={() => onStep(-1)}
				className={step}
				data-testid="diff-narrow-prev"
			>
				<ChevronUp aria-hidden className="size-4" />
			</button>
			<button
				type="button"
				aria-label="Next file"
				disabled={at < 0 || at >= count - 1}
				onClick={() => onStep(1)}
				className={step}
				data-testid="diff-narrow-next"
			>
				<ChevronDown aria-hidden className="size-4" />
			</button>
		</div>
	);
}

/** `path` as the workspace's cwd sees it: a multi-repo run keeps each repo in its own folder. */
export function cwdPath(ws: RunWorkspace, repo: string, path: string): string {
	return ws.layout === "multi" ? `${repo}/${path}` : path;
}

/** The file the tab opens on: the asked one, else the first modified, so its hunks can revert. */
export function pickShownFile(
	files: readonly { path: string; status: string }[],
	asked: string | null,
): string | null {
	if (asked && files.some((f) => f.path === asked)) return asked;
	return (
		files.find((f) => f.status === "modified")?.path ??
		files.find((f) => f.status !== "link")?.path ??
		files[0]?.path ??
		null
	);
}

/** "lines 3 to 5" for a hunk's Revert, from its last changed line back over its change. */
export function hunkLinesWord(h: PatchHunk): string {
	const n = h.side === "additions" ? h.additions : h.deletions;
	const first = Math.max(1, h.line - n + 1);
	return first === h.line ? `line ${h.line}` : `lines ${first} to ${h.line}`;
}
