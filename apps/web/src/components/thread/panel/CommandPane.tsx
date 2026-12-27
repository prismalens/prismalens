// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FileContents } from "@pierre/diffs";
import { File, WorkerPoolContextProvider } from "@pierre/diffs/react";
import {
	type CanonicalEvent,
	type PendingAsk,
	projectAsks,
} from "@prismalens/wire";
import { type ReactNode, useMemo } from "react";
import { fact } from "@/components/kit/fact";
import { CodeRegion, POOL } from "@/components/run/EvidenceFileView";
import { AskAnswers } from "@/components/shared/AskAnswers";
import { AskHeading, AskWho } from "@/components/shared/AskCommand";
import { MutationError } from "@/components/shared/MutationError";
import { useRowAsk } from "@/components/shell/RowAsk";
import { DIFF_THEMES } from "@/components/thread/diff/diff-themes";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import {
	alwaysCovers,
	askLang,
	askSubject,
	onceOffered,
} from "@/lib/ask-lines";
import { useMode } from "@/lib/providers/theme-provider";
import { PaneUnavailable } from "./PaneBodies";

/** A command an agent asked to run, whole, read as a file while its answer waits beside it. */
export function CommandPane({
	threadId,
	askId,
	asks,
	events,
	inProject,
	onClose,
}: {
	threadId: string;
	askId: string;
	/** Whether the thread works in a project, where Always allow counts. */
	inProject: boolean;
	/** Closes the panel, which covers the thread on a phone. */
	onClose?: () => void;
	/** The asks still open. */
	asks: readonly PendingAsk[];
	/** The loaded events, which hold the answered ones. */
	events: readonly CanonicalEvent[];
}) {
	const ask = useMemo(
		() =>
			asks.find((a) => a.askId === askId) ??
			projectAsks(threadId, events).find((a) => a.ask.askId === askId)?.ask,
		[asks, events, threadId, askId],
	);
	const open = asks.some((a) => a.askId === askId);
	return ask ? (
		<WholeCommand ask={ask}>
			{open && <Answers ask={ask} inProject={inProject} onClose={onClose} />}
		</WholeCommand>
	) : (
		<PaneUnavailable
			title="Command not found"
			why="Its request is no longer in this thread."
			testId="command-gone"
		/>
	);
}

/** The ask's answers, under the command they are about. */
function Answers({
	ask,
	inProject,
	onClose,
}: {
	ask: PendingAsk;
	inProject: boolean;
	onClose?: () => void;
}) {
	const state = useRowAsk({ ask, ended: false, accessLevel: null });
	const phone = useMediaQuery(PHONE);
	const covers = alwaysCovers(ask, inProject);
	if (!state.can || ask.kind !== "permission") return null;
	const then = (answer: () => void) => () => {
		answer();
		if (phone) onClose?.();
	};
	return (
		<div className="flex shrink-0 flex-wrap items-center gap-1.5 bg-surface-2 px-3 py-2">
			<MutationError error={state.error} className="w-full" />
			<AskAnswers
				busy={state.busy}
				decline={{
					label: "Decline",
					run: then(() => state.decline()),
					testId: "command-decline",
				}}
				always={
					covers
						? {
								covers,
								run: then(state.always),
								testId: "command-always",
							}
						: undefined
				}
				approve={
					onceOffered(ask)
						? {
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
	children,
}: {
	ask: PendingAsk;
	children?: ReactNode;
}) {
	const mode = useMode();
	const text = askSubject(ask) ?? "";
	const lang = askLang(ask);
	const name =
		lang === "json"
			? "input.json"
			: `command.${lang === "ps1" ? "ps1" : lang ? "sh" : "txt"}`;
	const file = useMemo<FileContents>(
		() => ({ name, contents: text, cacheKey: ask.askId }),
		[ask.askId, name, text],
	);
	return (
		<div
			className="flex min-h-0 flex-1 flex-col"
			data-testid="command-pane"
			{...fact("cause")}
		>
			<div className="flex shrink-0 flex-col gap-1 px-3 pt-2.5 pb-2 empty:hidden">
				<AskWho ask={ask} />
				<AskHeading ask={ask} wide={60} testId="command-reason" />
			</div>
			<WorkerPoolContextProvider {...POOL}>
				<CodeRegion label="The whole command" className="overflow-auto">
					{/* Drawn whole: a windowed view can open past line 1 while the panel is still sliding in. */}
					<File
						file={file}
						options={{
							overflow: "wrap",
							themeType: mode,
							theme: DIFF_THEMES,
							disableFileHeader: true,
							preferredHighlighter: "shiki-js",
						}}
					/>
				</CodeRegion>
			</WorkerPoolContextProvider>
			{children}
		</div>
	);
}
