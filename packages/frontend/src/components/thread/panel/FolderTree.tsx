// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitStatusEntry } from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import {
	type CSSProperties,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { useMediaQuery } from "@/hooks/use-media-query";
import { Behind } from "./Behind";
import {
	changesTo,
	foldersAbove,
	type Place,
	placeOfRow,
	rowOf,
	rowsOf,
} from "./folder-tree-paths";
import { useFolders } from "./use-folders";

const TREE_STYLE = {
	"--trees-fg-override": "var(--text-2)",
	"--trees-selected-bg-override": "var(--surface-3)",
	"--trees-border-color-override": "transparent",
	// Opaque: a name too long for its row is cut by this colour drawn over it.
	"--trees-bg-override": "var(--surface-1)",
	"--trees-font-family-override": "var(--font-sans)",
	"--trees-accent-override": "var(--accent)",
	"--trees-git-added-color-override": "var(--ok)",
	"--trees-git-modified-color-override": "var(--warn)",
} as CSSProperties;

/** Beside an open folder with no rows: why it has none. A failed read is asked again on its own. */
const NOTE = {
	loading: "Loading",
	failed: "Did not load",
	unreadable: "Can't be opened",
	empty: "Empty",
} as const;

const GONE = {
	gone: "This folder was deleted",
	outside: "Links outside this folder",
	unreadable: "This folder can't be opened",
} as const;

/** The name gives way to the note, which is short and says what the name can't. */
const NOTE_CSS =
	'[data-item-section="decoration"]{flex:1 0 auto;padding-left:6px;color:var(--text-2)}';

/** Retry leaves the page once pressed, so the pane takes the keyboard from it. */
export const retryIn = (pane: string, retry: () => void) => () => {
	document.getElementById(pane)?.focus({ preventScroll: true });
	retry();
};
export const PANE = "run-files-tree";

/** What a tree looked like when it was left; one per thread, until the page reloads. */
export interface TreeMemory {
	open: string[];
	scrollTop: number;
	/** The file opened last, to come back to. */
	at: string | null;
	query: string;
}
const memories = new Map<string, TreeMemory>();
export function treeMemory(threadId: string): TreeMemory {
	const had = memories.get(threadId);
	if (had) return had;
	const fresh = { open: [], scrollTop: 0, at: null, query: "" };
	memories.set(threadId, fresh);
	return fresh;
}

type Model = ReturnType<typeof useFileTree>["model"];

const treeOf = (model: Model) =>
	model
		.getFileTreeContainer()
		?.shadowRoot?.querySelector<HTMLElement>("[role=tree]");
const scrollerOf = (model: Model) =>
	model
		.getFileTreeContainer()
		?.shadowRoot?.querySelector<HTMLElement>(
			'[data-file-tree-virtualized-scroll="true"]',
		);

/** Moves the keyboard to a row, or to the first one. */
export function focusRow(model: Model, row?: string) {
	const tree = treeOf(model);
	const at = row
		? tree?.querySelector<HTMLElement>(
				`[role=treeitem][data-item-path="${CSS.escape(row)}"]`,
			)
		: tree?.querySelector<HTMLElement>("[role=treeitem]");
	if (!at && tree) tree.tabIndex = -1;
	(at ?? tree)?.focus({ preventScroll: true });
}

/** Runs `ready` each frame until it answers true, for a second at most: the tree draws itself later. */
function whenDrawn(ready: () => boolean): () => void {
	let left = 60;
	let frame = 0;
	const next = () => {
		if (!ready() && left-- > 0) frame = requestAnimationFrame(next);
	};
	frame = requestAnimationFrame(next);
	return () => cancelAnimationFrame(frame);
}

/** Rows a finger can hit, where there is one. */
const useRowSize = () =>
	useMediaQuery("(pointer: coarse), (max-width: 767px)")
		? ("relaxed" as const)
		: ("compact" as const);

/** Most reads answer at once: only a slow one says it is loading. */
export function useSlow(waiting: boolean) {
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		if (!waiting) return setSlow(false);
		const t = window.setTimeout(() => setSlow(true), 400);
		return () => window.clearTimeout(t);
	}, [waiting]);
	return slow;
}

/** What both trees do: a name for the tree, the marks, and a row's whole path on hover, and a press or Enter on a file opens it. */
function useTreeHost(
	model: Model,
	host: RefObject<HTMLDivElement | null>,
	label: string,
	marks: GitStatusEntry[],
	onOpen: (row: string) => void,
) {
	useEffect(() => model.setGitStatus(marks), [model, marks]);
	// The library's `role=tree` sits in an open shadow root and has no name of its own.
	useEffect(
		() =>
			whenDrawn(() => {
				const tree = treeOf(model);
				tree?.setAttribute("aria-label", label);
				return !!tree;
			}),
		[model, label],
	);
	const open = useRef(onOpen);
	open.current = onOpen;
	// A press, not a selection: the file already selected opens again too.
	useEffect(() => {
		const el = host.current;
		const onClick = (e: MouseEvent) => {
			for (const n of e.composedPath())
				if (n instanceof HTMLElement && n.dataset.itemPath) {
					const row = n.dataset.itemPath;
					if (!row.endsWith("/")) open.current(row);
					return;
				}
		};
		// Not `mouseover`: one between two rows of the shadow root never leaves it.
		const onMove = (e: MouseEvent) => {
			for (const n of e.composedPath())
				if (n instanceof HTMLElement && n.dataset.itemPath) {
					const path = n.dataset.itemPath.replace(/\/$/, "");
					if (n.title !== path) n.title = path;
					return;
				}
		};
		el?.addEventListener("click", onClick);
		el?.addEventListener("mousemove", onMove);
		return () => {
			el?.removeEventListener("click", onClick);
			el?.removeEventListener("mousemove", onMove);
		};
	}, [host]);
}

/** More changes than this at once rebuild the tree: one by one, thousands take seconds. */
const REBUILD_OVER = 300;

/**
 * The thread's folder as it is on disk (one row per root when it has several). A folder is read
 * when it is opened; what changes on disk changes only its own rows.
 */
export function FolderTree({
	threadId,
	roots,
	live,
	marks,
	returning,
	onOpen,
}: {
	threadId: string;
	roots: readonly string[];
	live: boolean;
	marks: GitStatusEntry[];
	/** The file just left: its row is shown and takes the focus. */
	returning: Place | null;
	onOpen: (at: Place) => void;
}) {
	const memory = treeMemory(threadId);
	const back = returning ? rowOf(roots, returning) : null;
	// A link opened it, not this tree: its folders open and it scrolls into view.
	const reveal = useRef(back !== null && back !== memory.at);
	/** Folders to open once their rows are here. */
	const wanted = useRef(
		new Set([...memory.open, ...(back ? foldersAbove(back) : [])]),
	);
	const [open, setOpen] = useState<string[]>(() => [...wanted.current]);
	const disk = useFolders({ threadId, roots, open, live });
	const { listed } = disk;
	const rows = useMemo(() => rowsOf(roots, listed), [roots, listed]);
	const slow = useSlow([...disk.notes.values()].includes("loading"));
	const notes = useRef({ of: disk.notes, slow });
	notes.current = { of: disk.notes, slow };
	const { model } = useFileTree({
		paths: rows,
		renderRowDecoration: ({ item }) => {
			const note = notes.current.of.get(`${item.path.replace(/\/$/, "")}/`);
			if (!note || (note === "loading" && !notes.current.slow)) return null;
			return { text: NOTE[note] };
		},
		initialExpansion: "closed",
		initialExpandedPaths: open.filter((f) => rows.includes(f)),
		initialSelectedPaths: back && rows.includes(back) ? [back] : [],
		// A joined chain would split and join again as its folders are read.
		flattenEmptyDirectories: false,
		density: useRowSize(),
		unsafeCSS: NOTE_CSS,
	});
	const host = useRef<HTMLDivElement>(null);
	useTreeHost(model, host, "Files", marks, (row) => {
		memory.at = row;
		onOpen(placeOfRow(roots, row));
	});

	// The tree asks for a row's note only when it draws; setting its icons, unlike the same marks, draws it.
	const said = [slow, ...disk.notes].join("\0");
	const drawn = useRef(said);
	useEffect(() => {
		if (drawn.current === said) return;
		drawn.current = said;
		model.setIcons("complete");
	}, [model, said]);

	const shown = useRef<ReadonlySet<string> | null>(null);
	if (!shown.current) shown.current = new Set(rows);
	useLayoutEffect(() => {
		const isOpen = (row: string) => {
			const item = model.getItem(row);
			return !!item && "isExpanded" in item && item.isExpanded();
		};
		const folders = rows.filter((r) => r.endsWith("/"));
		const changes = changesTo(shown.current as ReadonlySet<string>, rows);
		shown.current = new Set(rows);
		if (changes.length > REBUILD_OVER)
			model.resetPaths(rows, {
				initialExpandedPaths: folders.filter(
					(f) => isOpen(f) || wanted.current.has(f),
				),
			});
		else if (changes.length) model.batch(changes);
		for (const f of folders)
			if (wanted.current.delete(f)) {
				const item = model.getItem(f);
				if (item && "expand" in item) item.expand();
			}
		const note = () => {
			const next = [...folders.filter(isOpen), ...wanted.current];
			memory.open = next;
			setOpen((had) =>
				had.length === next.length && had.every((f, i) => f === next[i])
					? had
					: next,
			);
		};
		note();
		return model.subscribe(note);
	}, [model, rows, memory]);

	// Back where it was left, once every folder open then has its rows.
	const placed = useRef(false);
	const ready = disk.settled;
	useEffect(() => {
		if (!ready || placed.current) return;
		return whenDrawn(() => {
			const scroller = scrollerOf(model);
			if (!scroller) return false;
			if (reveal.current && back && model.getItem(back))
				model.scrollToPath(back, { focus: false });
			else scroller.scrollTop = memory.scrollTop;
			placed.current = true;
			// The row is drawn a frame after the scroll that brings it in.
			if (back) requestAnimationFrame(() => focusRow(model, back));
			return true;
		});
	}, [model, ready, back, memory]);
	useLayoutEffect(
		() => () => {
			const scroller = scrollerOf(model);
			if (scroller && placed.current) memory.scrollTop = scroller.scrollTop;
		},
		[model, memory],
	);

	const empty = !rows.length && !disk.loading && !disk.failed;
	return (
		<>
			{disk.loading && !rows.length && <Loading className="px-3" />}
			{disk.failed && !rows.length && (
				<Problem
					className="px-3"
					text="This folder did not load."
					onRetry={retryIn(PANE, disk.retry)}
				/>
			)}
			{empty && (
				<Empty
					className="px-3"
					text={disk.gone ? GONE[disk.gone] : "This folder is empty"}
					testId={disk.gone ? "files-gone" : "files-empty"}
				/>
			)}
			<div
				ref={host}
				className="min-h-0 flex-1 px-1"
				style={TREE_STYLE}
				hidden={!rows.length}
				data-testid="files-tree"
			>
				<FileTree model={model} style={{ height: "100%" }} />
			</div>
			{disk.behind && <Behind onRetry={retryIn(PANE, disk.retry)} />}
		</>
	);
}

/** The files a search found, each under its folders, all open. */
export function FoundTree({
	found,
	roots,
	marks,
	returning,
	onOpen,
	modelRef,
	stale,
}: {
	found: readonly Place[];
	roots: readonly string[];
	marks: GitStatusEntry[];
	/** The file just left: its row takes the focus. */
	returning: Place | null;
	onOpen: (at: Place) => void;
	/** For the search field to move the keyboard into the results. */
	modelRef: RefObject<(() => void) | null>;
	/** They answer an earlier search, so none can be opened. */
	stale: boolean;
}) {
	const rows = found.map((f) => rowOf(roots, f));
	const { model } = useFileTree({
		paths: rows,
		initialExpansion: "open",
		flattenEmptyDirectories: true,
		density: useRowSize(),
	});
	const host = useRef<HTMLDivElement>(null);
	useTreeHost(model, host, "Files found", marks, (row) =>
		onOpen(placeOfRow(roots, row)),
	);
	const back = useRef(returning && rowOf(roots, returning));
	useEffect(() => {
		const row = back.current;
		if (!row) return;
		if (model.getItem(row)) model.scrollToPath(row, { focus: false });
		return whenDrawn(() => {
			if (!treeOf(model)?.querySelector("[role=treeitem]")) return false;
			focusRow(model, row);
			return true;
		});
	}, [model]);
	const key = rows.join("\0");
	const builtFrom = useRef(key);
	useEffect(() => {
		if (builtFrom.current === key) return;
		builtFrom.current = key;
		model.resetPaths(key ? key.split("\0") : []);
	}, [model, key]);
	useEffect(() => {
		modelRef.current = () => focusRow(model);
		return () => {
			modelRef.current = null;
		};
	}, [model, modelRef]);
	return (
		<div
			ref={host}
			className="min-h-0 flex-1 px-1"
			style={TREE_STYLE}
			inert={stale}
			data-testid="files-found"
		>
			<FileTree model={model} style={{ height: "100%" }} />
		</div>
	);
}
