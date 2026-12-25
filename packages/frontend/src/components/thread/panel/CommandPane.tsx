// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FileContents } from "@pierre/diffs";
import { CodeView, WorkerPoolContextProvider } from "@pierre/diffs/react";
import {
	type CanonicalEvent,
	type PendingAsk,
	projectAsks,
} from "@prismalens/contracts";
import { useMemo } from "react";
import { CODE_STYLE, POOL } from "@/components/run/EvidenceFileView";
import { AskContext } from "@/components/shared/AskCommand";
import { DIFF_THEMES } from "@/components/thread/diff/diff-themes";
import { commandFile, commandSummary } from "@/lib/ask-command";
import { askSubject } from "@/lib/ask-lines";
import { useTheme } from "@/lib/providers/theme-provider";
import { PaneUnavailable } from "./PaneBodies";

/** A command an agent asked to run, whole, read as a file while its answer waits beside it. */
export function CommandPane({
	threadId,
	askId,
	asks,
	events,
	agent,
}: {
	threadId: string;
	askId: string;
	/** The asks still open. */
	asks: readonly PendingAsk[];
	/** The loaded events, which hold the answered ones. */
	events: readonly CanonicalEvent[];
	agent?: string | null;
}) {
	const ask = useMemo(
		() =>
			asks.find((a) => a.askId === askId) ??
			projectAsks(threadId, events).find((a) => a.ask.askId === askId)?.ask,
		[asks, events, threadId, askId],
	);
	return ask ? (
		<WholeCommand ask={ask} agent={agent} />
	) : (
		<PaneUnavailable
			title="Command not found"
			why="Its request is no longer in this thread."
			testId="command-gone"
		/>
	);
}

function WholeCommand({
	ask,
	agent,
}: {
	ask: PendingAsk;
	agent?: string | null;
}) {
	const { theme } = useTheme();
	const text = askSubject(ask) ?? "";
	const items = useMemo(() => {
		const file: FileContents = {
			name: commandFile(text),
			contents: text,
			cacheKey: ask.askId,
		};
		return [{ id: ask.askId, type: "file" as const, file }];
	}, [ask.askId, text]);
	const summary = ask.permission?.command ? commandSummary(text) : null;
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="command-pane">
			<div className="flex shrink-0 flex-col gap-1 px-3 pt-2.5 pb-2 empty:hidden">
				{summary && (
					<p className="text-body font-medium text-text-1">{summary}</p>
				)}
				<AskContext ask={ask} agent={agent} />
			</div>
			<WorkerPoolContextProvider {...POOL}>
				<section
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must take focus to scroll by keyboard.
					tabIndex={0}
					aria-label="The whole command"
					className="flex min-h-0 flex-1 flex-col outline-none focus-visible:shadow-[0_0_0_2px_var(--accent)]"
					style={CODE_STYLE}
				>
					<CodeView
						items={items}
						className="min-h-0 flex-1 overflow-auto"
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
		</div>
	);
}
