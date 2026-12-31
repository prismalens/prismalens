// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type RunWorkspace, threadFolders } from "@prismalens/wire";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { intoResults } from "@/components/kit/edges";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { Input } from "@/components/ui/input";
import type { FileAt } from "@/lib/evidence-files";
import { lazyPart } from "@/lib/lazy";
import { Behind } from "./Behind";
import {
	FolderTree,
	FoundTree,
	PANE,
	retryIn,
	treeMemory,
	useSlow,
} from "./FolderTree";
import { type Place, rowOf } from "./folder-tree-paths";
import { useFileMarks } from "./use-file-marks";
import { useFoundFiles } from "./use-folders";

const FileView = lazyPart(
	() => import("../diff/FileView").then((m) => m.FileView),
	<Loading className="px-3" />,
);

interface FilesPaneProps {
	threadId: string;
	/** Absent until the thread's first turn has its folder. */
	workspace: RunWorkspace | null | undefined;
	live: boolean;
	viewing: FileAt | null;
	/** The file was opened from a row of the tree in another tab, so Back takes the keyboard. */
	fromTree?: boolean;
	/** The file a tab of its own just closed on, whose row takes the keyboard. */
	returning?: FileAt | null;
	onOpen: (f: FileAt) => void;
	onBack: () => void;
	onShowChanges: (f: FileAt) => void;
}

/** The Files tab: the folder the thread works in, as it is on disk now, or one file of it. */
export function FilesPane({ workspace, ...props }: FilesPaneProps) {
	if (workspace)
		// Another thread's pane shares nothing with this one, its search included.
		return <Files key={props.threadId} {...props} workspace={workspace} />;
	return props.live ? (
		<Loading className="px-3" />
	) : (
		<Empty className="px-3" text="No folder yet" testId="files-none" />
	);
}

function Files({
	threadId,
	workspace,
	live,
	viewing,
	fromTree = false,
	returning = null,
	onOpen,
	onBack,
	onShowChanges,
}: FilesPaneProps & { workspace: RunWorkspace }) {
	const names = threadFolders(workspace)
		.map((f) => f.root)
		.join("\0");
	const roots = useMemo(() => names.split("\0"), [names]);
	const marks = useFileMarks(threadId, workspace, roots, live);
	const memory = treeMemory(threadId);
	const [query, setQuery] = useState(memory.query);
	const q = useDeferredValue(query.trim());
	const found = useFoundFiles(threadId, q, live && !viewing);
	const stale = found.isPlaceholderData || q !== query.trim();
	const slow = useSlow(q !== "" && stale);
	const field = useRef<HTMLInputElement>(null);
	const intoFound = useRef<(() => void) | null>(null);
	// The file shown last, so Back returns to its row.
	const left = useRef<Place | null>(null);
	const returned = useRef<FileAt | null>(null);
	// A tab kept behind the file's holds a tree already in place: each return builds it anew, at the row.
	const returns = useRef(0);
	if (returning && returned.current !== returning) {
		returned.current = returning;
		returns.current += 1;
		left.current = { root: returning.repo, path: returning.path };
	}
	const search = (text: string) => {
		// The keyboard is in the field now, so no tree takes it back.
		left.current = null;
		memory.query = text;
		setQuery(text);
	};
	const fromRow = useRef(false);
	const open = (at: Place) => {
		fromRow.current = true;
		onOpen({ repo: at.root, path: at.path, line: null, end: null });
	};

	if (viewing) {
		const at = { root: viewing.repo, path: viewing.path };
		left.current = at;
		const row = rowOf(roots, at);
		return (
			<FileView
				key={row}
				threadId={threadId}
				workspace={workspace}
				at={at}
				line={viewing.line}
				live={live}
				onBack={() => {
					fromRow.current = false;
					onBack();
				}}
				takesFocus={fromTree || fromRow.current}
				onShowChanges={
					workspace.repos.some((r) => r.name === at.root) &&
					marks.some((m) => m.path === row)
						? () => onShowChanges(viewing)
						: undefined
				}
			/>
		);
	}
	const total = found.data?.total ?? 0;
	const files = found.data?.files ?? [];
	return (
		<div
			className="flex min-h-0 flex-1 flex-col"
			data-testid="files-pane"
			id={PANE}
			tabIndex={-1}
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing) return;
				if (e.key === "Escape" && query) {
					// Clears the search first, from its results too; the next Escape is the panel's.
					e.preventDefault();
					e.stopPropagation();
					search("");
					field.current?.focus({ preventScroll: true });
				}
				// From the field, or from the pane Retry left the keyboard in.
				const outside =
					e.target === field.current || e.target === e.currentTarget;
				if (q && outside && intoResults(e)) {
					e.preventDefault();
					if (!stale) intoFound.current?.();
				}
			}}
		>
			<div className="shrink-0 px-3 pt-3 pb-1.5">
				<Input
					ref={field}
					type="search"
					value={query}
					onChange={(e) => search(e.target.value)}
					className="text-[16px] md:text-body"
					autoComplete="off"
					spellCheck={false}
					placeholder="Search files"
					aria-label="Search files"
					data-testid="files-search"
				/>
			</div>
			{!q ? (
				<FolderTree
					key={returns.current}
					threadId={threadId}
					roots={roots}
					live={live}
					marks={marks}
					returning={left.current}
					onOpen={open}
				/>
			) : found.isError && !found.data ? (
				<Problem
					className="px-3"
					text="The search did not finish."
					onRetry={retryIn(PANE, () => void found.refetch())}
				/>
			) : !found.data || slow ? (
				<Loading className="px-3" />
			) : !files.length ? (
				<Empty className="px-3" text="No files found" testId="files-no-match" />
			) : (
				<>
					{total > files.length && (
						<p className="shrink-0 px-3 pb-1 text-meta text-text-3">
							Best {files.length} of {total.toLocaleString()}
						</p>
					)}
					<FoundTree
						key={returns.current}
						found={files}
						roots={roots}
						marks={marks}
						returning={left.current}
						onOpen={open}
						modelRef={intoFound}
						stale={stale}
					/>
					{found.isError && (
						<Behind onRetry={retryIn(PANE, () => void found.refetch())} />
					)}
				</>
			)}
		</div>
	);
}
