// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PendingAsk, prHostTerms, prLabel } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { FileText, FolderGit2, GitBranch, GitPullRequest } from "lucide-react";
import { useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { CommandText } from "@/components/kit/CommandText";
import { fact } from "@/components/kit/fact";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import { commandEnds, commandSummary, lineCount } from "@/lib/ask-command";
import { alwaysCovers, askSubject } from "@/lib/ask-lines";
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
	summary = true,
	testId,
	className,
}: {
	ask: PendingAsk;
	/** Characters one line holds on a wide screen. */
	wide: number;
	/** Say what a long command is; false when the card's heading does. */
	summary?: boolean;
	testId: string;
	className?: string;
}) {
	const text = askSubject(ask);
	if (!text) return null;
	const ends = commandEnds(text, wide);
	const lines = lineCount(text);
	const readAll = lines > 1 ? `Read all ${lines} lines` : "Read all";
	const what = summary && ask.permission?.command ? commandSummary(text) : null;
	return (
		<div className={cn("flex min-w-0 flex-1 flex-col gap-1", className)}>
			{what && (
				<p
					className="text-body font-medium text-text-1"
					data-testid="ask-summary"
				>
					{what}
				</p>
			)}
			<div
				className="min-w-0 rounded-control bg-surface-3 px-2.5 py-1.5"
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

/** A worktree PrismaLens made, whose folder ends in its thread's whole id. */
const WORKTREE = /^(pl-[0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The folder's own name; a worktree's shortened, with the folders under it. */
const folderName = (path: string) => {
	const parts = path.split(/[\\/]/).filter(Boolean);
	const at = parts.findIndex((p) => WORKTREE.test(p));
	return at < 0
		? (parts.at(-1) ?? path)
		: [parts[at]?.replace(WORKTREE, "$1"), ...parts.slice(at + 1)].join("/");
};

/** The folder by its name; its full path on a resting pointer, or in its place after a press. */
function Folder({ path }: { path: string }) {
	const [whole, setWhole] = useState(false);
	return (
		<Hint label={path}>
			<button
				type="button"
				aria-expanded={whole}
				onClick={() => setWhole((w) => !w)}
				className="relative inline-flex min-w-0 items-center gap-1 rounded-sm text-left outline-none after:absolute after:-inset-1 after:content-[''] hover:text-text-2 focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-0! max-md:min-w-0! touch:after:-inset-y-3"
				data-testid="ask-folder"
			>
				<FolderGit2 aria-hidden />
				<span className="sr-only">In folder</span>
				<span
					className={whole ? "[overflow-wrap:anywhere]" : "truncate"}
					data-full-text={whole ? undefined : ""}
				>
					{whole ? path : folderName(path)}
				</span>
			</button>
		</Hint>
	);
}

/** The agent's own words for the call, under its mark, then the folder and branch it runs in. */
export function AskContext({
	ask,
	agent,
	branch = true,
}: {
	ask: PendingAsk;
	/** The agent whose mark its words stand under. */
	agent?: string | null;
	/** False when the card already draws its branches. */
	branch?: boolean;
}) {
	const { says, cwd, branch: on, pr } = ask.permission ?? {};
	return (
		<>
			{says && (
				<p
					dir="auto"
					className="flex min-w-0 items-start gap-1.5 text-meta text-text-2"
					data-testid="ask-says"
				>
					<span className="flex h-lh shrink-0 items-center">
						<AgentMark id={agent ?? ""} className="size-3.5" />
					</span>
					<q className="line-clamp-2 min-w-0 [overflow-wrap:break-word]">
						{says}
					</q>
				</p>
			)}
			{(cwd || pr) && (
				<p
					className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-meta text-text-3 [&_svg]:size-3.5 [&_svg]:shrink-0"
					data-testid="ask-place"
				>
					{cwd && <Folder path={cwd} />}
					{branch && on && (
						<span className="inline-flex min-w-0 items-center gap-1">
							<GitBranch aria-hidden />
							<span className="sr-only">On branch</span>
							<span className="truncate">{on}</span>
						</span>
					)}
					{pr && (
						<a
							href={pr.url}
							target="_blank"
							rel="noreferrer"
							aria-label={[prLabel(pr.host, pr.number), pr.title]
								.filter(Boolean)
								.join(": ")}
							className="relative inline-flex min-w-0 items-center gap-1 rounded-sm outline-none after:absolute after:-inset-1 after:content-[''] hover:text-text-2 focus-visible:ring-2 focus-visible:ring-accent touch:after:-inset-y-3"
							data-testid="ask-pr"
						>
							<GitPullRequest aria-hidden />
							<span className="truncate">
								{prHostTerms(pr.host).numberPrefix}
								{pr.number} {pr.title}
							</span>
						</a>
					)}
				</p>
			)}
		</>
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
		<div className="flex min-w-0 flex-wrap items-center gap-x-1">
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
