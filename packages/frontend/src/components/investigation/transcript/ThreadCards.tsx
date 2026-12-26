// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Threads that start and message threads, as a transcript shows them (#1101 cat 9, 10):
 * a "Started thread X" row, and one card per message that names its peer as a link.
 */
import {
	type CanonicalEvent,
	type ThreadLink as Linked,
	type ThreadMessageOutcome,
	withoutReadWholeLine,
} from "@prismalens/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { markLook } from "@/components/kit/marks";
import { Status } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { TOOL_LINE } from "@/components/kit/ToolLine";
import { useCancelInvestigation } from "@/lib/api/hooks/use-investigations-orpc";
import { useThreadLinks } from "@/lib/api/hooks/use-thread-tree-orpc";
import { formatClock } from "@/lib/format-time";
import { cn } from "@/lib/utils";
import { stopReasons } from "@/registry/closed/stop-reason";
import { Stopper } from "./Author";
import { linkStates } from "./link-states";
import { SenderFrame } from "./SenderFrame";
import { SteeredLine } from "./SteerLine";

type Ev<K extends CanonicalEvent["kind"]> = Extract<
	CanonicalEvent,
	{ kind: K }
>;

const LINK =
	"text-text-1 underline decoration-hairline underline-offset-[3px] hover:decoration-current";

const idOf = (link: string, fallback: string) =>
	link.split("?")[0]?.split("/").pop() || fallback;

export function ThreadLink({ id, children }: { id: string; children: string }) {
	return (
		<Link to="/threads/$id" params={{ id }} className={LINK}>
			{children}
		</Link>
	);
}

/** "Started thread X" (sheet §2): one flat line with the started thread's status mark. */
export function ThreadStartedCard({ event }: { event: Ev<"thread_started"> }) {
	const navigate = useNavigate();
	const cancel = useCancelInvestigation();
	const links = useThreadLinks(event.runId);
	const started: Linked | undefined = links.data?.started.find(
		(l) => l.id === event.childId,
	);
	const mark = markLook("startedBy");
	return (
		<Surface
			id="child.card"
			ctx={{
				href: `${window.location.origin}/threads/${event.childId}`,
				open: () =>
					void navigate({ to: "/threads/$id", params: { id: event.childId } }),
				stop: () => cancel.mutate({ id: event.childId }),
				facts: { is: { running: started?.state === "running" } },
			}}
		>
			<p
				className={cn(TOOL_LINE, "hover:text-text-2")}
				data-testid="tree-started"
			>
				<mark.icon
					aria-hidden
					className={cn("size-3.5 shrink-0 stroke-[1.75]", mark.className)}
				/>
				<span className="shrink-0">Started thread</span>
				<span className="min-w-0 truncate">
					<ThreadLink id={event.childId}>
						{started?.title ?? event.title}
					</ThreadLink>
				</span>
				<span className="flex-1" />
				{started && (
					<span className="shrink-0 text-meta" data-testid="child-state">
						<Status
							kind={started.status ?? linkStates.get(started.state).status}
							fact={null}
						/>
					</span>
				)}
			</p>
		</Surface>
	);
}

const CLAMP_CHARS = 280;

/**
 * The notice this thread's agent was given that threads it started had stopped: one past
 * line for the whole notice, and why the agent may have started working again.
 */
export function ThreadsStoppedCard({
	event,
}: {
	event: Ev<"threads_stopped">;
}) {
	const mark = markLook("startedBy");
	return (
		<p
			className="flex min-h-7 min-w-0 items-start gap-1.5 py-1 text-meta text-text-3"
			data-testid="threads-stopped"
		>
			<mark.icon
				aria-hidden
				className={cn("mt-px size-3.5 shrink-0 stroke-[1.75]", mark.className)}
			/>
			<span className="min-w-0 [overflow-wrap:anywhere]">
				{event.stops.map((s, i) => (
					<span key={`${s.threadId}-${s.reason}`} data-reason={s.reason}>
						{i > 0 && " · "}
						<ThreadLink id={s.threadId}>
							{s.title?.trim() || "A thread"}
						</ThreadLink>
						{s.stoppedBy ? (
							<>
								{" stopped: stopped by "}
								<Stopper by={s.stoppedBy} />
							</>
						) : (
							` stopped: ${stopReasons.get(s.reason).how}`
						)}
					</span>
				))}
			</span>
			<span className="ml-auto shrink-0 tabular-nums">
				{formatClock(event.ts)}
			</span>
		</p>
	);
}

/**
 * A message between threads. Received, it stands in its sender's frame; sent, it reads quieter,
 * a line naming the peer over its text. Past the pair cap it is held, with its mark.
 */
export function ThreadMessageCard({
	event,
	nowBy,
	steered,
	changed,
}: {
	event: Ev<"thread_message">;
	/** Who else sent it before the others: "you" or a name. */
	nowBy?: string;
	/** The agent got it while it worked: `wentOn` when it can't say it read it. */
	steered?: "read" | "wentOn";
	/** What you did to it while it waited. */
	changed?: "edited" | "removed";
}) {
	const [open, setOpen] = useState(false);
	const sent = event.direction === "sent";
	const peerId = idOf(event.peerLink, event.peerId);
	const peerName = event.peerTitle ?? event.peerRole ?? "a thread";
	const body = withoutReadWholeLine(event.text);
	const long = body.length > CLAMP_CHARS || body.includes("\n");
	const held = event.held === true;
	const id = /^[0-9a-f-]{36}$/i.test(peerId) ? peerId : undefined;
	const how = `${
		nowBy && !steered
			? ` · sent now by ${nowBy}`
			: event.mode === "steer" && !event.outcome && !steered
				? " · sent now"
				: ""
	}${changed ? ` · you ${changed} it` : ""}`;
	if (!sent)
		return (
			<div
				className="flex min-w-0 flex-col gap-0.5 py-0.5"
				data-testid="tree-message"
				data-direction="received"
				data-held={held || undefined}
			>
				<SenderFrame
					source="thread"
					name={peerName}
					threadId={id}
					at={event.ts}
					note={how}
					text={body}
					testId="tree-message-clamp"
				>
					{body && <p className="whitespace-pre-wrap">{body}</p>}
				</SenderFrame>
				{steered && (
					<SteeredLine framed by={nowBy} wentOn={steered === "wentOn"} />
				)}
				{held && <PairCapNotice direction="received" />}
			</div>
		);
	return (
		<div
			className="flex min-w-0 flex-col gap-1"
			data-testid="tree-message"
			data-direction="sent"
			data-held={held || undefined}
		>
			<p className="flex min-h-7 min-w-0 items-center gap-1.5 text-meta text-text-3">
				<ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
				<span className="min-w-0 truncate">
					Messaged {id ? <ThreadLink id={id}>{peerName}</ThreadLink> : peerName}
					{how}
				</span>
				{event.outcome && !held && changed !== "removed" && (
					<MessageOutcome outcome={event.outcome} />
				)}
				<span className="ml-auto shrink-0 tabular-nums">
					{formatClock(event.ts)}
				</span>
			</p>
			{body && (
				<div className="relative ml-1.5 flex min-w-0 flex-col gap-1 pl-3.5 before:absolute before:inset-y-0.5 before:left-0 before:w-0.5 before:rounded-full before:bg-surface-3">
					<p
						className={cn(
							"text-body whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]",
							!open && "line-clamp-3",
						)}
					>
						{body}
					</p>
					{long && (
						<button
							type="button"
							onClick={() => setOpen((o) => !o)}
							aria-expanded={open}
							className="min-h-6 self-start text-meta text-text-2 hover:text-text-1"
							data-testid="tree-message-expand"
						>
							{open ? "Show less" : "Show all"}
						</button>
					)}
				</div>
			)}
			{held && <PairCapNotice direction="sent" />}
		</div>
	);
}

/** What the message did when sent, as a mark and its words (#1101 cat 10.4). */
function MessageOutcome({
	outcome,
}: {
	outcome: ThreadMessageOutcome;
}): ReactNode {
	const look = markLook("messageOutcome", outcome);
	return (
		<span
			className="inline-flex shrink-0 items-center gap-1 text-text-3"
			data-testid="tree-message-outcome"
			data-outcome={outcome}
		>
			<look.icon
				aria-hidden
				className={cn("size-3.5 stroke-[1.75]", look.className)}
			/>
			{look.word}
		</span>
	);
}

/** The pair cap stopped a message loop: its notice, under the first message it held (#1101 cat 10). */
function PairCapNotice({
	direction,
}: {
	direction: "sent" | "received";
}): ReactNode {
	const look = markLook("pairCap", direction);
	return (
		<p
			role="status"
			className="flex min-w-0 items-start gap-1.5 py-1 text-meta text-text-2"
			data-testid="message-held"
		>
			<look.icon
				aria-hidden
				className={cn("mt-px size-3.5 shrink-0 stroke-[1.75]", look.className)}
			/>
			<span className="min-w-0">
				<span className="font-medium text-text-1">{look.label}.</span>{" "}
				{look.word}
			</span>
		</p>
	);
}
