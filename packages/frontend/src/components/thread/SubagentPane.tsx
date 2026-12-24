// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, SubagentSummary } from "@prismalens/contracts";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { MessageSquarePlus, MessageSquareQuote } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
	Transcript,
	type TranscriptLinks,
} from "@/components/investigation/Transcript";
import {
	type TranscriptWindow,
	wholeWindow,
} from "@/components/investigation/WindowedTranscript";
import { ActionButton } from "@/components/kit/ActionButton";
import { Surface } from "@/components/kit/Surface";
import { deriveSteps } from "@/components/run/run-steps";
import { MutationError } from "@/components/shared/MutationError";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useSubagentEvents } from "@/lib/api/hooks/use-subagent-events";
import { useContinueSubagent } from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { deriveTranscript } from "@/lib/investigation-events";
import {
	SUBAGENT_WORD,
	type SubagentView,
	subagentEvents,
} from "@/lib/subagents";
import { quoteOf, sendQuote } from "./composer/quote";
import { SubagentMark } from "./SubagentNode";

const QUOTE_TASK = 240;

export function askMainQuote(agent: Pick<SubagentView, "title" | "task">) {
	const task = (agent.task ?? "").replace(/\s+/g, " ").trim();
	const cut =
		task.length > QUOTE_TASK ? `${task.slice(0, QUOTE_TASK - 1)}…` : task;
	return `> Sub-agent "${agent.title}"${cut ? `: ${cut}` : ""}\n\n`;
}

/**
 * One sub-agent, read-only (#1025): its task, state, words and tool steps. It has
 * no composer, so Continue as thread is how a person goes on with it.
 */
export function SubagentPane({
	runId,
	agent: given,
	events,
	live,
	onAskMain,
	cwd,
	links,
	onOpenSubagent,
	fullFor,
}: {
	runId: string;
	/** The window's view, or the stored summary when the window never reached it. */
	agent: SubagentView | SubagentSummary;
	events: readonly CanonicalEvent[];
	live: boolean;
	/** Fills the page's main composer; absent where the page has none. */
	onAskMain?: (quote: string) => void;
	/** What the page gives its own transcript, so both read and open the same. */
	cwd?: string | null;
	links?: TranscriptLinks;
	onOpenSubagent?: (sessionId: string) => void;
	fullFor?: TranscriptWindow["fullFor"];
}) {
	const agent = "parent" in given ? given : summaryView(given);
	const cancel = useMutation(
		orpc.investigations.cancelSubagent.mutationOptions(),
	);
	const windowed = useMemo(
		() => subagentEvents(events, agent.sessionId),
		[events, agent.sessionId],
	);
	// The window stays the live source while it holds any of its steps; else they are read stored (#1176 D16).
	const stored = useSubagentEvents(
		runId,
		agent.sessionId,
		windowed.length === 0,
	);
	// Its steps read as a run of their own, so the transcript draws them as the main agent's would.
	const own = useMemo(
		() =>
			windowed.length
				? windowed
				: subagentEvents(stored.data?.events ?? [], agent.sessionId),
		[windowed, stored.data, agent.sessionId],
	);
	const ended = agent.state !== "running";
	const items = useMemo(() => (own.length ? deriveTranscript(own) : []), [own]);
	const all = useMemo(
		() => deriveSteps(own, { ended, cwd }),
		[own, ended, cwd],
	);
	const messages = items.filter((i) => i.kind === "prose").length;
	const window = useMemo(
		() => wholeWindow(messages, fullFor),
		[messages, fullFor],
	);
	const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
	const onToggle = useCallback(
		(n: number) =>
			setOpen((o) => {
				const next = new Set(o);
				if (!next.delete(n)) next.add(n);
				return next;
			}),
		[],
	);
	const steps = useMemo(
		() => ({
			all,
			open,
			onToggle,
			highlight: null,
			flagged: new Set<number>(),
		}),
		[all, open, onToggle],
	);
	const continued = useContinueSubagent();
	const navigate = useNavigate();
	const ctx = {
		title: agent.title,
		target: `${runId}:${agent.sessionId}`,
		onContinue: async () => {
			if (cancel.isError) cancel.reset();
			const { investigationId } = await continued.mutateAsync({
				id: runId,
				sessionId: agent.sessionId,
			});
			await navigate({ to: "/threads/$id", params: { id: investigationId } });
		},
		facts: {},
	};
	const cancellable = live && agent.state === "running" && agent.canCancel;
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="subagent-pane">
			<Surface id="subagent.pane" ctx={ctx}>
				<div className="flex shrink-0 flex-col gap-1.5 px-3 py-2.5 text-body shadow-[0_1px_0_var(--hairline)]">
					<div className="flex min-w-0 items-center gap-2">
						<SubagentMark state={agent.state} />
						<h2
							className="min-w-0 flex-1 truncate font-medium text-text-1"
							data-testid="subagent-title"
						>
							{agent.title}
						</h2>
						<span className="shrink-0 text-meta text-text-3">
							{SUBAGENT_WORD[agent.state]}
						</span>
					</div>
					{agent.task && (
						<p
							dir="auto"
							className="m-0 max-h-32 overflow-y-auto whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]"
							data-testid="subagent-task"
						>
							{agent.task}
						</p>
					)}
					{agent.textCapped && (
						<p
							className="m-0 text-meta text-text-3"
							data-testid="subagent-capped"
						>
							Text over 200 KB not kept
						</p>
					)}
					<div className="flex flex-wrap items-center gap-2">
						{onAskMain && (
							<Button
								size="sm"
								variant="secondary"
								onClick={() => {
									// The main box takes it as a quote chip; a page without one gets the text.
									const chip = quoteOf(
										askMainQuote(agent).replace(/^> /, "").trim(),
										{
											threadId: runId,
											kind: "transcript",
										},
									);
									if (!chip || !sendQuote(runId, chip))
										onAskMain(askMainQuote(agent));
								}}
								data-testid="subagent-ask-main"
							>
								<MessageSquareQuote className="size-3.5" aria-hidden />
								Ask main agent about this
							</Button>
						)}
						<ActionButton
							action="subagent.continue"
							ctx={ctx}
							size="sm"
							variant="secondary"
							data-testid="subagent-continue"
						>
							<MessageSquarePlus className="size-3.5" aria-hidden />
							Continue as thread
						</ActionButton>
						{cancellable && (
							<Button
								size="sm"
								variant="secondary"
								disabled={cancel.isPending || cancel.isSuccess}
								onClick={() => {
									if (continued.isError) continued.reset();
									cancel.mutate({ id: runId, sessionId: agent.sessionId });
								}}
								data-testid="subagent-cancel"
							>
								{cancel.isSuccess ? "Cancelling" : "Cancel"}
							</Button>
						)}
					</div>
					<MutationError error={continued.error ?? cancel.error} />
				</div>
			</Surface>
			<div className="min-h-0 flex-1">
				{!windowed.length && stored.isError ? (
					<div className="px-3" data-testid="subagent-steps-failed">
						<Problem
							text="Steps didn't load"
							onRetry={() => void stored.refetch()}
						/>
					</div>
				) : !windowed.length && stored.isPending ? (
					<div className="px-3">
						<Loading rows={4} />
					</div>
				) : items.length ? (
					<Transcript
						items={items}
						agent={agent.title}
						cwd={cwd}
						steps={steps}
						runId={runId}
						foldTurns={{ live: live && !ended }}
						onOpenSubagent={onOpenSubagent}
						links={links}
						window={window}
					/>
				) : (
					<div className="px-3">
						<Empty text="No steps yet" testId="subagent-empty" />
					</div>
				)}
			</div>
		</div>
	);
}

/** A stored summary as a view, for a sub-agent the loaded window never reached (#1176 D16). */
function summaryView(s: SubagentSummary): SubagentView {
	return {
		sessionId: s.sessionId,
		parent: s.parentSessionId ? [s.parentSessionId] : [],
		title: s.title,
		task: null,
		state: s.state,
		canCancel: false,
		step: null,
		startedAt: s.startedAt,
		textCapped: false,
	};
}
