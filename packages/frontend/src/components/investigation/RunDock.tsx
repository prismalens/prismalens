// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import { ACCESS_LEVEL_LABEL } from "@prismalens/contracts";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { AskFold } from "@/components/shared/AskFold";
import { Kbd } from "@/components/shell/RowAsk";
import { Button } from "@/components/ui/button";
import { useAskKeys } from "@/hooks/use-ask-keys";
import { useAnswerAsk } from "@/lib/api/hooks/use-investigations-orpc";
import { formatClock } from "@/lib/format-time";
import type { UnsureRow, WaitingMessage } from "@/lib/investigation-events";
import { mcpTool, shortPath } from "@/lib/report-view";
import { type AskRecord, askTitle, askWho } from "@/lib/run-asks";
import { cn } from "@/lib/utils";
import { UnsureList } from "./UnsureList";
import { isConflict } from "./useInvestigationRun";
import { WaitingList } from "./WaitingList";

/** After the next ask takes the slot, a click or key this soon was meant for the last one (#820). */
const SWAP_GUARD_MS = 600;

/**
 * What waits on you, docked on the box (#820, #673 w5-43): the agent's ask
 * with Approve and Deny, then the messages that wait.
 */
export function RunDock({
	asks,
	unsure = [],
	resends,
	onItsWay,
	queued,
	runId,
	agent,
	cwd,
	onStep,
	always = false,
	accessLevel,
	...line
}: Omit<ComponentProps<typeof WaitingList>, "queued" | "runId"> & {
	/** A schedule's run: its asks offer Always allow (#1020). */
	always?: boolean;
	/** The thread's mode, shown on the card with why it asked (#1101 category 8 items 6, 7). */
	accessLevel?: AccessLevel | null;
	/** Asks still waiting, oldest first. */
	asks: readonly AskRecord[];
	/** What the agent may not have read. */
	unsure?: readonly UnsureRow[];
	/** The message the failure's own button sends again. */
	resends?: UnsureRow;
	queued: readonly WaitingMessage[];
	runId?: string;
	agent: string;
	cwd?: string | null;
	/** Rings the ask's step in the transcript. */
	onStep?: (n: number) => void;
}) {
	const ask = asks[0];
	// An answer moves focus to the next ask's text, never onto its Approve.
	const [answered, setAnswered] = useState(false);
	return (
		<>
			{ask && (
				<AskCard
					key={ask.askId}
					ask={ask}
					count={asks.length}
					runId={runId}
					agent={agent}
					cwd={cwd}
					onStep={onStep}
					focus={answered}
					onAnswer={() => setAnswered(true)}
					always={always}
					accessLevel={accessLevel ?? null}
				/>
			)}
			{runId && (unsure.length > 0 || resends) && (
				<UnsureList
					rows={unsure}
					resends={resends}
					runId={runId}
					viewOnly={line.viewOnly}
				/>
			)}
			<WaitingList
				queued={queued}
				onItsWay={onItsWay}
				runId={runId}
				{...line}
			/>
		</>
	);
}

/**
 * One ask at a time, keyed by its id: when the next takes the slot, focus
 * moves to what it asks, never onto Approve, and a press in the first moment
 * is ignored, so one Enter never answers two asks. `inline` is the transcript's
 * copy at the ask's place (#1020): it never takes focus or announces itself.
 */
export function AskCard({
	ask,
	count = 1,
	runId,
	agent,
	cwd,
	onStep,
	focus = false,
	onAnswer,
	inline = false,
	always = false,
	accessLevel = null,
}: {
	accessLevel?: AccessLevel | null;
	/** Offer Always allow: the schedule's next runs allow this exact ask (#1020). */
	always?: boolean;
	ask: AskRecord;
	count?: number;
	runId?: string;
	agent: string;
	cwd?: string | null;
	onStep?: (n: number) => void;
	focus?: boolean;
	onAnswer?: () => void;
	inline?: boolean;
}) {
	const id = (name: string) => (inline ? `inline-${name}` : name);
	const answer = useAnswerAsk();
	const what = useRef<HTMLParagraphElement>(null);
	const [armed, setArmed] = useState(false);
	const focused = useRef(focus);
	useEffect(() => {
		if (focused.current) what.current?.focus();
		const t = window.setTimeout(() => setArmed(true), SWAP_GUARD_MS);
		return () => window.clearTimeout(t);
	}, []);
	const send = (decision: "approve" | "deny", forever = false) => {
		if (!runId || !armed) return;
		onAnswer?.();
		answer.mutate({
			id: runId,
			askId: ask.askId,
			decision,
			...(forever ? { always: true } : {}),
		});
	};
	const done = !runId || !armed || answer.isPending || answer.isSuccess;
	useAskKeys(!inline && !done, {
		approve: () => send("approve"),
		decline: () => send("deny"),
	});
	const mcp = mcpTool(ask.title);
	// `Write /tmp/x` keeps its verb; a title that is not the command gives way to the command.
	const body = mcp
		? (ask.input ?? ask.detail)
		: ask.detail && !ask.title.includes(ask.detail)
			? ask.detail
			: ask.title;
	const title = askTitle(ask);
	return (
		<section
			aria-label={inline ? undefined : "The agent asks before a tool call"}
			className="flex min-w-0 flex-col gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200"
			data-testid={inline ? "inline-ask" : "dock-ask"}
			data-ask-id={inline ? undefined : ask.askId}
		>
			<p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-meta">
				<span
					aria-hidden
					className={cn(
						"size-[7px] shrink-0 self-center rounded-full bg-warn",
						!inline && "breathe",
					)}
				/>
				<span className="font-medium text-text-1">
					{askWho(ask, agent)} asks to run
				</span>
				{count > 1 && (
					<span
						className="text-text-3 tabular-nums"
						data-testid="dock-ask-count"
					>
						1 of {count}
					</span>
				)}
				{ask.step !== undefined && onStep && (
					<button
						type="button"
						onClick={() => ask.step !== undefined && onStep(ask.step)}
						className="text-accent underline-offset-[3px] hover:underline"
						data-testid="dock-ask-step"
					>
						Step {ask.step}
					</button>
				)}
				{ask.expiresAt && (
					<span className="ml-auto text-text-3 tabular-nums">
						{ask.clamped
							? `The run's time limit is near, so this ask expires at ${formatClock(ask.expiresAt)}`
							: `Denied at ${formatClock(ask.expiresAt)} if no one answers`}
					</span>
				)}
			</p>
			<p
				ref={what}
				tabIndex={-1}
				aria-live={inline ? undefined : "polite"}
				className="outline-none [overflow-wrap:anywhere]"
				data-testid={inline ? "inline-ask-title" : "dock-ask-title"}
			>
				{mcp || !body ? title : <span className="sr-only">{title}</span>}
			</p>
			{body && (
				<AskFold text={body} wide={84}>
					<pre
						className="m-0 rounded-control bg-surface-2 px-2.5 py-1.5 font-mono text-mono whitespace-pre-wrap text-text-1 [overflow-wrap:anywhere]"
						data-testid={inline ? "inline-ask-detail" : "dock-ask-detail"}
					>
						{shortPath(body, cwd)}
					</pre>
				</AskFold>
			)}
			{!inline && (
				<p className="text-meta text-text-3" data-testid="dock-ask-why">
					{accessLevel
						? `Asked because this thread runs in ${ACCESS_LEVEL_LABEL[accessLevel]}.`
						: "Asked because the agent's own mode asks first."}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<Button
					variant="primary"
					disabled={!runId || !armed || answer.isPending || answer.isSuccess}
					onClick={() => send("approve")}
					aria-keyshortcuts="Alt+Y"
					data-testid={id("ask-approve")}
				>
					Approve
					{!inline && <Kbd>Alt Y</Kbd>}
				</Button>
				{always && ask.identity && (
					<Button
						variant="secondary"
						disabled={!runId || !armed || answer.isPending || answer.isSuccess}
						onClick={() => send("approve", true)}
						data-testid={id("ask-always")}
					>
						Always allow
					</Button>
				)}
				<Button
					variant="secondary"
					disabled={!runId || !armed || answer.isPending || answer.isSuccess}
					onClick={() => send("deny")}
					aria-keyshortcuts="Alt+N"
					data-testid={id("ask-deny")}
				>
					Deny
					{!inline && <Kbd>Alt N</Kbd>}
				</Button>
				{answer.isError && (
					<span className="text-meta text-danger" data-testid="dock-ask-error">
						{isConflict(answer.error)
							? "That ask is no longer waiting."
							: "Your answer did not reach the run. Try again."}
					</span>
				)}
			</div>
		</section>
	);
}
