// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, Proposal } from "@prismalens/wire";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useThreadContext } from "@/lib/api/hooks/use-thread-context-orpc";
import { useResolveProposal } from "@/lib/api/hooks/use-thread-tree-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import {
	ThreadLink,
	ThreadMessageCard,
	ThreadStartedCard,
	ThreadsStoppedCard,
} from "./ThreadCards";
import type { TranscriptNodeProps } from "./types";

type Ev<K extends CanonicalEvent["kind"]> = Extract<
	CanonicalEvent,
	{ kind: K }
>;

const LINE = "text-meta text-text-2";

export function ThreadStartedNode({ event }: TranscriptNodeProps) {
	return <ThreadStartedCard event={event as Ev<"thread_started">} />;
}

/** One card per message; the operator message that carried it is folded in (thread-events). */
export function ThreadMessageNode({
	event,
	nowBy,
	steered,
	changed,
}: TranscriptNodeProps) {
	return (
		<ThreadMessageCard
			event={event as Ev<"thread_message">}
			nowBy={nowBy}
			steered={steered}
			changed={changed}
		/>
	);
}

const CHANGED = {
	edited: "You edited",
	removed: "You removed",
	restored: "You put back",
} as const;

/** What the user did to another thread's message before the agent got it. */
export function ThreadMessageChangedNode({ event }: TranscriptNodeProps) {
	const e = event as Ev<"thread_message_changed">;
	return (
		<p className={LINE} data-testid="tree-message-changed">
			{CHANGED[e.change]} a waiting message between this thread and{" "}
			<ThreadLink id={e.peerId}>{e.peerTitle}</ThreadLink>
		</p>
	);
}

export function ThreadsStoppedNode({ event }: TranscriptNodeProps) {
	return <ThreadsStoppedCard event={event as Ev<"threads_stopped">} />;
}

/** What one proposal would change, in a line. */
export function proposalLine(p: Proposal): string {
	const c = p.change;
	switch (c.kind) {
		case "setting":
			return `Set ${c.key} to ${c.value}`;
		case "schedule":
			return `Schedule "${c.name}" (${c.cron}, ${c.timezone})`;
		case "project_add":
			return `Add the project ${c.source}`;
	}
}

/** The agent's proposal: nothing changes until the host applies it. */
export function ProposalNode({ event }: TranscriptNodeProps) {
	const { proposal } = event as Ev<"action_proposed">;
	const context = useThreadContext(proposal.threadId);
	const { apply, dismiss } = useResolveProposal();
	const [state, setState] = useState(proposal.state);
	const [error, setError] = useState<string | null>(null);
	const isHost = !!context.data?.machine.isHost;
	const resolve = (how: "apply" | "dismiss") => {
		setError(null);
		(how === "apply" ? apply : dismiss).mutate(
			{ id: proposal.threadId, pid: proposal.id },
			{
				onSuccess: (p) => setState(p.state),
				onError: (e) => setError(getErrorMessage(e)),
			},
		);
	};
	const busy = apply.isPending || dismiss.isPending;
	return (
		<div
			className="flex flex-col gap-1.5 rounded-surface bg-surface-1 px-3 py-2"
			data-testid="tree-proposal"
			data-state={state}
		>
			<p className="text-body text-text-1">{proposalLine(proposal)}</p>
			{proposal.why && <p className="text-meta text-text-2">{proposal.why}</p>}
			{state === "open" ? (
				isHost ? (
					<div className="flex gap-2">
						<Button size="sm" disabled={busy} onClick={() => resolve("apply")}>
							Apply
						</Button>
						<Button
							size="sm"
							variant="text"
							disabled={busy}
							onClick={() => resolve("dismiss")}
						>
							Dismiss
						</Button>
					</div>
				) : (
					<p className="text-meta text-text-3">
						Apply it on the computer PrismaLens runs on.
					</p>
				)
			) : (
				<p className="text-meta text-text-3">
					{state === "applied"
						? "Applied"
						: state === "dismissed"
							? "Dismissed"
							: "Applying"}
				</p>
			)}
			{error && (
				<p className="text-meta text-danger" role="alert">
					{error}
				</p>
			)}
		</div>
	);
}

export function ProposalResolvedNode({ event }: TranscriptNodeProps) {
	const e = event as Ev<"action_resolved">;
	return (
		<p className={LINE} data-testid="tree-proposal-resolved">
			{e.state === "applied"
				? "You applied the proposal"
				: e.state === "dismissed"
					? "You dismissed the proposal"
					: "Applying the proposal"}
		</p>
	);
}
