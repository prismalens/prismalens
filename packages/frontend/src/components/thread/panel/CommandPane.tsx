// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FileContents } from "@pierre/diffs";
import { File, WorkerPoolContextProvider } from "@pierre/diffs/react";
import {
	type CanonicalEvent,
	type PendingAsk,
	projectAsks,
} from "@prismalens/contracts";
import { type ReactNode, useMemo } from "react";
import { CODE_STYLE, POOL } from "@/components/run/EvidenceFileView";
import { AskAnswers } from "@/components/shared/AskAnswers";
import { AskContext } from "@/components/shared/AskCommand";
import { useRowAsk } from "@/components/shell/RowAsk";
import { DIFF_THEMES } from "@/components/thread/diff/diff-themes";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { actionButton } from "@/lib/ask-action";
import { commandFile, commandSummary } from "@/lib/ask-command";
import { askSubject, onceOffered } from "@/lib/ask-lines";
import { useTheme } from "@/lib/providers/theme-provider";
import { PaneUnavailable } from "./PaneBodies";

/** A command an agent asked to run, whole, read as a file while its answer waits beside it. */
export function CommandPane({
	threadId,
	askId,
	asks,
	events,
	agent,
	project,
	onClose,
}: {
	threadId: string;
	askId: string;
	/** Closes the panel, which covers the thread on a phone. */
	onClose?: () => void;
	/** The asks still open. */
	asks: readonly PendingAsk[];
	/** The loaded events, which hold the answered ones. */
	events: readonly CanonicalEvent[];
	agent?: string | null;
	project?: string | null;
}) {
	const ask = useMemo(
		() =>
			asks.find((a) => a.askId === askId) ??
			projectAsks(threadId, events).find((a) => a.ask.askId === askId)?.ask,
		[asks, events, threadId, askId],
	);
	const open = asks.some((a) => a.askId === askId);
	return ask ? (
		<WholeCommand ask={ask} agent={agent} project={project}>
			{open && <Answers ask={ask} onClose={onClose} />}
		</WholeCommand>
	) : (
		<PaneUnavailable
			title="Command not found"
			why="Its request is no longer in this thread."
			testId="command-gone"
		/>
	);
}

/** The ask's two answers, under the command they are about. */
function Answers({ ask, onClose }: { ask: PendingAsk; onClose?: () => void }) {
	const state = useRowAsk({ ask, ended: false, accessLevel: null });
	const phone = useMediaQuery(PHONE);
	if (!state.can || ask.kind !== "permission") return null;
	const action = ask.permission?.action;
	const then = (answer: () => void) => () => {
		answer();
		if (phone) onClose?.();
	};
	return (
		<div className="flex shrink-0 flex-wrap items-center gap-1.5 bg-surface-2 px-3 py-2 max-md:[&_button]:min-h-11">
			{state.error && (
				<p role="alert" className="w-full text-meta text-danger">
					{state.error}
				</p>
			)}
			<AskAnswers
				busy={state.busy}
				decline={{
					label: "Decline",
					run: then(() => state.decline()),
					testId: "command-decline",
				}}
				approve={
					onceOffered(ask)
						? {
								label: action ? actionButton(action) : "Approve",
								run: then(state.approve),
								testId: "command-approve",
							}
						: undefined
				}
			/>
		</div>
	);
}

function WholeCommand({
	ask,
	agent,
	project,
	children,
}: {
	ask: PendingAsk;
	agent?: string | null;
	project?: string | null;
	children?: ReactNode;
}) {
	const { theme } = useTheme();
	const text = askSubject(ask) ?? "";
	const file = useMemo<FileContents>(
		() => ({ name: commandFile(text), contents: text, cacheKey: ask.askId }),
		[ask.askId, text],
	);
	const summary = ask.permission?.command ? commandSummary(text) : null;
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="command-pane">
			<div className="flex shrink-0 flex-col gap-1 px-3 pt-2.5 pb-2 empty:hidden">
				{summary && (
					<p className="text-body font-medium text-text-1">{summary}</p>
				)}
				<AskContext ask={ask} agent={agent} project={project} />
			</div>
			<WorkerPoolContextProvider {...POOL}>
				<section
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must take focus to scroll by keyboard.
					tabIndex={0}
					aria-label="The whole command"
					className="min-h-0 flex-1 overflow-auto outline-none focus-visible:shadow-[0_0_0_2px_var(--accent)]"
					style={CODE_STYLE}
				>
					{/* Drawn whole: a windowed view can open past line 1 while the panel is still sliding in. */}
					<File
						file={file}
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
			{children}
		</div>
	);
}
