// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskEdit, PendingAsk } from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { Bot } from "lucide-react";
import { type ComponentType, useCallback, useEffect, useState } from "react";
import { CommandText } from "@/components/kit/CommandText";
import { fact } from "@/components/kit/fact";
import { AskFold } from "@/components/shared/AskFold";
import { Problem } from "@/components/shared/State";
import { askHeading, askLang, askSubject, revealed } from "@/lib/ask-lines";
import { toolTitle } from "@/lib/tool-title";
import { cn } from "@/lib/utils";

type Edits = ComponentType<{ edits: readonly AskEdit[] }>;
// The diff library loads with the first edit to approve, not with the thread list.
let loaded: Edits | null = null;

/** What an edit would change, file by file; nothing for any other ask. */
export function AskChange({ ask }: { ask: PendingAsk }) {
	const edits = ask.permission?.edits;
	return edits?.length ? <LoadedEdits key={ask.askId} edits={edits} /> : null;
}

/** A view that can't load says so in its place: the rest of the card still takes the answer. */
function LoadedEdits({ edits }: { edits: readonly AskEdit[] }) {
	const [state, setState] = useState<"loading" | "ready" | "failed">(
		loaded ? "ready" : "loading",
	);
	const load = useCallback(async () => {
		setState("loading");
		try {
			loaded = (await import("./AskEdits")).default;
			setState("ready");
		} catch {
			setState("failed");
		}
	}, []);
	useEffect(() => {
		if (!loaded) void load();
	}, [load]);
	if (state === "failed")
		return <Problem text="Couldn't load the change." onRetry={load} />;
	const View = loaded;
	return View ? (
		<View edits={edits} />
	) : (
		<p className="text-meta text-text-3">Loading the change</p>
	);
}

/** The exact command or path an approval is for, whole. */
export function AskCommand({
	ask,
	wide,
	testId,
	className,
}: {
	ask: PendingAsk;
	/** Characters one line holds on a wide screen. */
	wide: number;
	testId: string;
	className?: string;
}) {
	const subject = askSubject(ask)?.trim();
	if (!subject) return null;
	const text = revealed(subject);
	return (
		<AskFold
			key={ask.askId}
			text={text}
			wide={wide}
			className={cn("min-w-0 flex-1", className)}
		>
			<code
				className="block min-w-0 rounded-control bg-surface-3 px-2.5 py-1.5 font-mono text-meta whitespace-pre-wrap text-text-1 [overflow-wrap:anywhere]"
				data-testid={testId}
				{...fact("cause")}
			>
				<CommandText text={text} lang={askLang(ask)} />
			</code>
		</AskFold>
	);
}

/** The sub-agent that asks, by name; it opens there. The thread's own agent needs no line. */
export function AskWho({
	ask,
	className,
}: {
	ask: PendingAsk;
	className?: string;
}) {
	if (ask.source.kind !== "subagent") return null;
	return (
		<Link
			to="/threads/$id"
			params={{ id: ask.threadId }}
			search={{
				panel: "sub-agents",
				section: `sub-agent:${ask.source.sessionId}`,
			}}
			className={cn(
				"relative flex w-fit max-w-full min-w-0 items-center gap-1.5 rounded-control text-meta text-text-2 outline-none hover:text-text-1 hover:underline focus-visible:ring-2 focus-visible:ring-accent touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-3 touch:after:content-['']",
				className,
			)}
			data-testid="ask-who"
		>
			<Bot aria-hidden className="size-3.5 shrink-0 text-text-3" />
			<span className="truncate">{ask.source.title}</span>
		</Link>
	);
}

/** What heads a card: the agent's own reason, or the plain title of a call with none. */
export function AskHeading({
	ask,
	text = askHeading(ask),
	wide,
	className,
	testId,
}: {
	ask: PendingAsk;
	/** In place of the ask's own heading. */
	text?: string | null;
	/** Characters one line holds on a wide screen. */
	wide: number;
	className?: string;
	testId: string;
}) {
	if (!text) return null;
	const said = revealed(ask.permission?.says ? text : toolTitle(text));
	return (
		<AskFold
			key={ask.askId}
			text={said}
			wide={wide}
			className={cn("min-w-0 flex-1", className)}
		>
			<p
				dir="auto"
				className="min-w-0 pt-0.5 text-body text-text-1 [overflow-wrap:anywhere]"
				data-testid={testId}
			>
				{said}
			</p>
		</AskFold>
	);
}
