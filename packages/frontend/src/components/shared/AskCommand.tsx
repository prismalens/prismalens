// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { AgentMark } from "@/components/agent/AgentMark";
import { CommandText } from "@/components/kit/CommandText";
import { fact } from "@/components/kit/fact";
import { AskFold } from "@/components/shared/AskFold";
import { Button } from "@/components/ui/button";
import { commandEnds, lineCount } from "@/lib/ask-command";
import { alwaysCovers, askHeading, askSubject } from "@/lib/ask-lines";
import { toolTitle } from "@/lib/tool-title";
import { cn } from "@/lib/utils";

/** The answers' row: a card taller than its room scrolls under it. */
export const ASK_ANSWERS = "sticky -bottom-1.5 z-10 bg-surface-2 py-0.5";

const CODE =
	"block min-w-0 whitespace-pre-wrap [overflow-wrap:break-word] font-mono text-meta text-text-1";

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
	const text = askSubject(ask);
	if (!text) return null;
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
						<code className={cn(CODE, "max-md:line-clamp-3")}>{ends.head}</code>
						<Button
							asChild
							variant="text"
							size="sm"
							className="-ml-2 max-md:min-h-11"
						>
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
						<code className={CODE}>{ends.tail}</code>
					</>
				) : (
					<code className={CODE}>
						<CommandText text={text} />
					</code>
				)}
			</div>
		</div>
	);
}

/** What heads a card: the agent's own reason under its mark, or the plain title of a call with none. */
export function AskHeading({
	ask,
	agent,
	who,
	wide,
	className,
	testId,
}: {
	ask: PendingAsk;
	/** The agent whose mark its reason stands under. */
	agent?: string | null;
	/** The sub-agent that asks, when it is one. */
	who?: string | null;
	/** Characters one line holds on a wide screen. */
	wide: number;
	className?: string;
	testId: string;
}) {
	const heading = askHeading(ask);
	if (!heading) return null;
	const text = heading.reason ? heading.text : toolTitle(heading.text);
	return (
		<AskFold
			key={ask.askId}
			text={text}
			wide={wide}
			className={cn("min-w-0 flex-1", className)}
		>
			<p
				dir="auto"
				className="flex min-w-0 items-start gap-2 pt-0.5 text-body text-text-1"
			>
				{heading.reason && (
					<span className="flex h-lh shrink-0 items-center">
						<AgentMark id={agent ?? ""} className="size-4" />
					</span>
				)}
				{/* At 200% zoom the command keeps its place; the full view holds the whole reason. */}
				<span
					className="min-w-0 [overflow-wrap:anywhere] max-[280px]:line-clamp-2"
					data-testid={testId}
				>
					{who && (
						<span className="text-text-3" data-testid="ask-dock-who">
							{who} ·{" "}
						</span>
					)}
					{text}
				</span>
			</p>
		</AskFold>
	);
}

/** Always allow, with what it covers beside it; nothing when no standing yes can be held. */
export function AlwaysAllow({
	ask,
	inProject,
	busy,
	onAlways,
	testId,
}: {
	ask: PendingAsk;
	/** The thread belongs to a project, so the yes counts in all of it. */
	inProject: boolean;
	busy: boolean;
	onAlways: () => void;
	testId: string;
}) {
	const covers = alwaysCovers(ask, inProject);
	if (!covers) return null;
	const id = `${testId}-${ask.askId}`;
	return (
		<div
			className="flex min-w-0 flex-wrap items-center gap-x-1"
			data-ask-answers
		>
			<Button
				variant="text"
				size="sm"
				className="-ml-2 touch:min-h-11"
				disabled={busy}
				aria-describedby={id}
				onClick={onAlways}
				data-testid={testId}
			>
				Always allow
			</Button>
			<span
				id={id}
				className="min-w-0 text-meta text-text-3 [overflow-wrap:break-word]"
				data-testid={`${testId}-covers`}
			>
				{covers}
			</span>
		</div>
	);
}
