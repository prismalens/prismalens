// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FileContents } from "@pierre/diffs";
import {
	CodeView,
	type CodeViewHandle,
	WorkerPoolContextProvider,
} from "@pierre/diffs/react";
import { OWN_FOLDER, type RunWorkspace } from "@prismalens/wire";
import {
	ChevronLeft,
	ExternalLink,
	FileDiff,
	Link2,
	Paperclip,
} from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { Block } from "@/components/kit/Block";
import { CODE_STYLE, POOL } from "@/components/run/code-view";
import { Hint } from "@/components/shared/Hint";
import { PathTail } from "@/components/shared/PathTail";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { DIFF_THEMES } from "@/components/thread/diff/diff-themes";
import { fileExcerptBlock } from "@/components/thread/diff/file.blocks";
import { Button } from "@/components/ui/button";
import { copyPath } from "@/lib/clipboard";
import { notice } from "@/lib/feedback";
import { openInEditor } from "@/lib/open-on-host";
import { useTheme } from "@/lib/providers/theme-provider";
import { sendReference } from "../composer/quote";
import { Behind } from "../panel/Behind";
import type { Place } from "../panel/folder-tree-paths";
import { useDiskFile } from "../panel/use-folders";
import { fileLines } from "./file.blocks";

const UNAVAILABLE = {
	gone: "This file was deleted",
	outside: "Links outside this folder",
	unreadable: "This file can't be opened",
	"not-a-file": "Not a file",
	binary: "Binary file",
	"too-large": "Too large to show",
} as const;

/**
 * One file of the thread's folder as it is on disk now, the cited line selected (#1101 categories
 * 16 and 21): Open in editor at that line, Copy path, Attach to message, Show changes.
 */
export function FileView({
	threadId,
	workspace,
	at,
	line,
	live,
	onBack,
	backLabel = "Files",
	takesFocus = false,
	onShowChanges,
}: {
	threadId: string;
	workspace: RunWorkspace;
	at: Place;
	line: number | null;
	live: boolean;
	onBack: () => void;
	/** The tab Back returns to. */
	backLabel?: string;
	/** Opened from a row that is gone now, so Back takes the keyboard. */
	takesFocus?: boolean;
	/** Set when the thread's diff has this file. */
	onShowChanges?: () => void;
}) {
	const { path } = at;
	const { theme } = useTheme();
	const file = useDiskFile(threadId, at, live);
	const text = file.data?.state === "ok" ? file.data.contents : null;
	// The viewer redraws on a new version only, so this moves with the text.
	const version = useRef({ text, n: 0 });
	if (version.current.text !== text)
		version.current = { text, n: version.current.n + 1 };
	const { n } = version.current;
	const view = useRef<CodeViewHandle<undefined, undefined>>(null);
	const back = useRef<HTMLButtonElement>(null);
	// Once per opening: a tab shown again later leaves the keyboard where it is.
	const taken = useRef(false);
	useEffect(() => {
		if (takesFocus && !taken.current)
			back.current?.focus({ preventScroll: true });
	}, [takesFocus]);
	const items = useMemo(() => {
		if (text === null) return [];
		const f: FileContents = {
			name: path,
			contents: text,
			cacheKey: `${threadId}:${at.root}:${path}:${n}`,
		};
		return [{ id: path, type: "file" as const, file: f, version: n }];
	}, [text, n, threadId, at.root, path]);
	const range = line ? { start: line, end: line } : null;
	useEffect(() => {
		if (!line || !items.length) return;
		const t = window.setTimeout(
			() =>
				view.current?.scrollTo({
					type: "line",
					id: path,
					lineNumber: line,
					align: "center",
				}),
			0,
		);
		return () => window.clearTimeout(t);
	}, [line, items.length, path]);
	/** From the folder the agent starts in: how a person or the agent would name it. */
	const fromCwd =
		workspace.layout === "multi" && at.root !== OWN_FOLDER
			? `${at.root}/${path}`
			: path;
	const contents = text ?? "";
	const behind = file.isError && !!file.data;
	const again = () => {
		back.current?.focus({ preventScroll: true });
		void file.refetch();
	};
	return (
		<Block
			spec={fileExcerptBlock}
			data={{ path: fromCwd, contents, line: line ?? undefined }}
			className="flex min-h-0 flex-1 flex-col"
			testId="file-view"
			shadow
			linesText={(a, b) => fileLines(contents, a, b)}
		>
			{(chrome) => (
				<>
					{/* In a narrow split the path keeps the first row and the actions take one of their own. */}
					<div className="@container shrink-0 shadow-[0_1px_0_var(--hairline)]">
						<div className="flex flex-wrap items-center gap-1 px-2 py-1.5 max-md:gap-3 pointer-coarse:gap-3">
							<Button
								ref={back}
								variant="text"
								size="sm"
								onClick={onBack}
								onFocus={() => {
									taken.current = true;
								}}
								data-takes-focus={takesFocus || undefined}
								data-testid="file-view-back"
							>
								<ChevronLeft className="size-3.5" />
								<span className="@max-sm:sr-only">{backLabel}</span>
							</Button>
							<span className="flex min-w-0 flex-1 font-mono text-mono text-text-1">
								<PathTail
									path={path}
									className="min-w-0"
									testId="file-view-path"
								/>
								{line ? <span className="text-text-3">:{line}</span> : null}
							</span>
							<div className="flex items-center gap-1 @max-sm:basis-full @max-sm:justify-end max-md:gap-3 pointer-coarse:gap-3">
								{onShowChanges && (
									<Hint label="Show changes">
										<Button
											variant="text"
											size="icon"
											aria-label="Show changes"
											onClick={onShowChanges}
											data-testid="file-view-changes"
										>
											<FileDiff className="size-3.5" />
										</Button>
									</Hint>
								)}
								<Hint label="Open in editor">
									<Button
										variant="text"
										size="icon"
										aria-label="Open in editor"
										onClick={() =>
											openInEditor(threadId, path, line ?? undefined, at.root)
										}
										data-testid="file-view-editor"
									>
										<ExternalLink className="size-3.5" />
									</Button>
								</Hint>
								<Hint label="Copy path">
									<Button
										variant="text"
										size="icon"
										aria-label="Copy path"
										onClick={() => void copyPath(fromCwd)}
										data-testid="file-view-copy"
									>
										<Link2 className="size-3.5" />
									</Button>
								</Hint>
								<Hint label="Attach to message">
									<Button
										variant="text"
										size="icon"
										aria-label="Attach to message"
										onClick={() =>
											sendReference(threadId, {
												kind: "file",
												id: fromCwd,
												label: path.split("/").pop() ?? path,
											})
												? notice({ title: "Attached to your message" })
												: notice({
														title: "Open the composer to attach",
														variant: "neutral",
													})
										}
										data-testid="file-view-attach"
									>
										<Paperclip className="size-3.5" />
									</Button>
								</Hint>
								{contents && chrome}
							</div>
						</div>
					</div>
					{file.isPending ? (
						<div className="px-3 pt-3">
							<Loading rows={6} />
						</div>
					) : file.data?.state === "unavailable" ? (
						<Empty
							className="px-3"
							text={UNAVAILABLE[file.data.reason]}
							testId="file-view-unavailable"
						/>
					) : !file.data ? (
						<Problem
							className="px-3"
							text="This file did not load."
							onRetry={again}
						/>
					) : !text ? (
						<Empty
							className="px-3"
							text="This file is empty"
							testId="file-view-empty"
						/>
					) : (
						<WorkerPoolContextProvider {...POOL}>
							<section
								// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must take focus to scroll by keyboard.
								tabIndex={0}
								aria-label={behind ? path : `${path} as it is now`}
								className="flex min-h-0 flex-1 flex-col outline-none focus-visible:shadow-[0_0_0_2px_var(--accent)]"
								style={CODE_STYLE}
								data-testid="file-view-code"
							>
								<CodeView
									ref={view}
									items={items}
									className="min-h-0 flex-1 overflow-auto"
									selectedLines={range ? { id: path, range } : null}
									options={{
										overflow: "wrap",
										themeType: theme === "dark" ? "dark" : "light",
										theme: DIFF_THEMES,
										disableFileHeader: true,
										preferredHighlighter: "shiki-js",
									}}
								/>
							</section>
						</WorkerPoolContextProvider>
					)}
					{behind && <Behind onRetry={again} />}
				</>
			)}
		</Block>
	);
}
