// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { Bot, FileText } from "lucide-react";
import { CommandText } from "@/components/kit/CommandText";
import { fact } from "@/components/kit/fact";
import { AskFold } from "@/components/shared/AskFold";
import { Button } from "@/components/ui/button";
import { commandEnds, lineCount } from "@/lib/ask-command";
import { askHeading, askLang, askSubject } from "@/lib/ask-lines";
import { toolTitle } from "@/lib/tool-title";
import { cn } from "@/lib/utils";

/** The answers' row: a card taller than its room scrolls under it. */
export const ASK_ANSWERS = "sticky -bottom-1.5 z-10 bg-surface-2 py-0.5";

const CODE =
	"block min-w-0 bg-transparent p-0 whitespace-pre-wrap [overflow-wrap:break-word] font-mono text-meta text-text-1";

/**
 * The exact command or path an approval is for. A long one keeps its first and last lines and
 * opens whole in the right panel, from between them.
 */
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
	const text = askSubject(ask)?.trim();
	if (!text) return null;
	const lang = askLang(ask);
	const ends = commandEnds(text, wide);
	const lines = lineCount(text);
	const readAll = lines > 1 ? `Read all ${lines} lines` : "Read all";
	// At 200% zoom a command too long for its room has one line, which opens the whole of it.
	const line = lines > 2 || text.length > 48;
	return (
		<div className={cn("flex min-w-0 flex-1 flex-col gap-1", className)}>
			{line && (
				<Link
					to="/threads/$id"
					params={{ id: ask.threadId }}
					search={{ panel: "command", command: ask.askId }}
					aria-label="Read the whole command"
					className="relative hidden min-w-0 items-center gap-1.5 rounded-control bg-surface-3 px-2 py-1 font-mono text-meta text-text-1 after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] max-[280px]:flex"
					data-testid="ask-read-line"
				>
					<FileText aria-hidden className="size-3.5 shrink-0 text-text-3" />
					<span className="truncate">
						{lines > 1 ? `${lines} lines` : text}
					</span>
				</Link>
			)}
			<div
				className={cn(
					"min-w-0 rounded-control bg-surface-3 px-2.5 py-1.5",
					line && "max-[280px]:hidden",
				)}
				data-testid={testId}
				{...fact("cause")}
			>
				{ends ? (
					<>
						<code className={cn(CODE, "max-md:line-clamp-3")}>
							<CommandText
								text={text}
								lang={lang}
								to={ends.head.length - (text.startsWith(ends.head) ? 0 : 1)}
							/>
							{!text.startsWith(ends.head) && "…"}
						</code>
						<Button asChild variant="text" size="sm" className="-ml-2">
							<Link
								to="/threads/$id"
								params={{ id: ask.threadId }}
								search={{ panel: "command", command: ask.askId }}
								data-testid="ask-read-all"
							>
								<FileText aria-hidden />
								{readAll}
							</Link>
						</Button>
						<code className={CODE}>
							{!text.endsWith(ends.tail) && "…"}
							<CommandText
								text={text}
								lang={lang}
								from={
									text.length -
									ends.tail.length +
									(text.endsWith(ends.tail) ? 0 : 1)
								}
							/>
						</code>
					</>
				) : (
					<code className={CODE}>
						<CommandText text={text} lang={lang} />
					</code>
				)}
			</div>
		</div>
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
				panel: "thread",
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
	/** A question of several, in place of the ask's own title. */
	text?: string | null;
	/** Characters one line holds on a wide screen. */
	wide: number;
	className?: string;
	testId: string;
}) {
	if (!text) return null;
	const said = ask.permission?.says ? text : toolTitle(text);
	return (
		<AskFold
			key={ask.askId}
			text={said}
			wide={wide}
			className={cn("min-w-0 flex-1", className)}
		>
			{/* At 200% zoom the command keeps its place; the full view holds the whole reason. */}
			<p
				dir="auto"
				className="min-w-0 pt-0.5 text-body text-text-1 [overflow-wrap:anywhere] max-[280px]:line-clamp-2"
				data-testid={testId}
			>
				{said}
			</p>
		</AskFold>
	);
}
