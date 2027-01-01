// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVEL_LABEL } from "@prismalens/wire";
import type { AccessLevel } from "@prismalens/wire/config/harness";
import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CommandText } from "@/components/kit/CommandText";
import { composing } from "@/components/kit/edges";
import { Mark } from "@/components/kit/Mark";
import { surfaceEntries } from "@/components/kit/registry";
import { Surface } from "@/components/kit/Surface";
import { AskAnswers } from "@/components/shared/AskAnswers";
import { AskFold } from "@/components/shared/AskFold";
import { Hint } from "@/components/shared/Hint";
import { Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useAskKeys } from "@/hooks/use-ask-keys";
import {
	useAnswerAsk,
	useEditQueuedMessage,
	useWithdrawQueuedMessage,
} from "@/lib/api/hooks/use-thread-runs-orpc";
import { mcpTool, shortPath } from "@/lib/command-text";
import { formatClock } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";
import { type AskRecord, askTitle, askWho } from "@/lib/run-asks";
import type { WaitingMessage } from "@/lib/thread-events";
import { cn } from "@/lib/utils";
import { queuedCtx } from "./message.actions";
import { isConflict } from "./useThreadRun";

const QUEUED_BTN =
	"flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-text-3";

/** After the next ask takes the slot, a click or key this soon was meant for the last one (#820). */
const SWAP_GUARD_MS = 600;

const KEYS = { approve: "Alt+Y", decline: "Alt+N" };

/**
 * What waits on you, docked on the box (#820, #673 w5-43): the agent's ask
 * with Approve and Deny, then your messages waiting for its next pause. The
 * box adds the files going with your next message under them.
 */
export function RunDock({
	asks,
	queued,
	onRetryQueued,
	onWithdrawn,
	runId,
	agent,
	cwd,
	onStep,
	always = false,
	accessLevel,
}: {
	/** A schedule's run: its asks offer Always allow (#1020). */
	always?: boolean;
	/** The thread's mode, shown on the card with why it asked (#1101 category 8 items 6, 7). */
	accessLevel?: AccessLevel | null;
	/** Asks still waiting, oldest first. */
	asks: readonly AskRecord[];
	queued: readonly WaitingMessage[];
	/** Reads the waiting messages again, set while they couldn't be read. */
	onRetryQueued?: (() => void) | null;
	/** Told once a message was withdrawn here. */
	onWithdrawn?: (messageId: string) => void;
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
			{queued.length > 0 && (
				<QueuedList queued={queued} onWithdrawn={onWithdrawn} runId={runId} />
			)}
			{onRetryQueued && (
				<Problem
					text="Couldn't load the waiting messages."
					onRetry={onRetryQueued}
				/>
			)}
		</>
	);
}

/** Messages waiting for the agent's next pause, muted, each with Edit and Withdraw (#1024). */
function QueuedList({
	queued,
	onWithdrawn,
	runId,
}: {
	queued: readonly WaitingMessage[];
	onWithdrawn?: (messageId: string) => void;
	runId?: string;
}) {
	const edit = useEditQueuedMessage();
	const withdraw = useWithdrawQueuedMessage();
	const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
	const [edited, setEdited] = useState<Record<string, string>>({});
	const [editing, setEditing] = useState<{ key: string; text: string } | null>(
		null,
	);
	const [error, setError] = useState<string | null>(null);
	const shown = queued.filter((m) => !gone.has(m.key));
	if (!shown.length) return null;
	const fail = (e: unknown) => setError(getErrorMessage(e));
	return (
		<ul className="flex flex-col gap-0.5" data-testid="dock-queued">
			{shown.map((m, n) => {
				const text = edited[m.key] ?? m.text;
				const messageId = m.messageId;
				if (editing?.key === m.key && runId && messageId)
					return (
						<li key={m.key}>
							<form
								className="flex items-center gap-2"
								onSubmit={(e) => {
									e.preventDefault();
									const next = editing.text.trim();
									if (!next) return;
									edit.mutate(
										{ id: runId, messageId, text: next },
										{
											onSuccess: () => {
												setEdited((all) => ({ ...all, [m.key]: next }));
												setEditing(null);
											},
											onError: fail,
										},
									);
								}}
							>
								<input
									// biome-ignore lint/a11y/noAutofocus: Edit opens the field to type in.
									autoFocus
									aria-label="Queued message"
									className="h-8 min-w-0 flex-1 rounded-control bg-surface-4 px-2.5 text-body text-text-1 outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
									value={editing.text}
									onChange={(e) =>
										setEditing({ key: m.key, text: e.target.value })
									}
									onKeyDown={(e) =>
										e.key === "Escape" && !composing(e) && setEditing(null)
									}
								/>
								<Button
									type="submit"
									variant="secondary"
									size="sm"
									disabled={edit.isPending}
								>
									Save
								</Button>
							</form>
						</li>
					);
				const ctx = queuedCtx(
					!!runId && !!messageId,
					withdraw.isPending || edit.isPending,
					() => setEditing({ key: m.key, text }),
					() =>
						runId &&
						messageId &&
						withdraw.mutate(
							{ id: runId, messageId },
							{
								onSuccess: () => {
									setGone((g) => new Set(g).add(m.key));
									onWithdrawn?.(messageId);
								},
								onError: fail,
							},
						),
					m.fixed,
				);
				return (
					<Surface key={m.key} id="message.queued" ctx={ctx}>
						<li
							className="flex min-h-7 min-w-0 items-center gap-2 text-meta"
							data-testid="composer-queued"
						>
							<Mark
								id="delivery"
								state="queued"
								word={`Queued ${n + 1} of ${shown.length}: waits for the agent's next pause`}
							/>
							<span dir="auto" className="min-w-0 flex-1 truncate text-text-2">
								{m.from && <span className="text-text-3">{m.from}: </span>}
								{text}
							</span>
							{m.attachments.length > 0 && (
								<Hint
									label={
										m.attachments.length === 1
											? "1 file"
											: `${m.attachments.length} files`
									}
								>
									<span className="inline-flex shrink-0 items-center gap-1 text-text-3 tabular-nums">
										<FileText className="size-3" aria-hidden />
										{m.attachments.length}
									</span>
								</Hint>
							)}
							{runId &&
								surfaceEntries("message.queued", "more", ctx).map((e) =>
									"separator" in e ? null : (
										// Still hoverable and focusable when off, so it can say why.
										<Hint
											key={e.id}
											label={e.why ? `${e.label}: ${e.why}` : e.label}
										>
											<button
												type="button"
												aria-label={e.label}
												aria-disabled={!!e.disabled || undefined}
												className={QUEUED_BTN}
												data-testid={`queued-${e.id}`}
												onClick={e.onSelect}
											>
												{e.icon && <e.icon className="size-3.5" aria-hidden />}
											</button>
										</Hint>
									),
								)}
						</li>
					</Surface>
				);
			})}
			{error && (
				<li className="text-meta text-danger" role="alert">
					{error}
				</li>
			)}
		</ul>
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
						<CommandText
							text={shortPath(body, cwd)}
							lang={mcp ? "json" : undefined}
						/>
					</pre>
				</AskFold>
			)}
			{!inline && accessLevel && accessLevel !== "supervised" && (
				<p className="text-meta text-text-3" data-testid="dock-ask-why">
					{`Asked because this thread runs in ${ACCESS_LEVEL_LABEL[accessLevel]}.`}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<AskAnswers
					busy={done}
					keys={inline ? undefined : KEYS}
					decline={{
						label: "Decline",
						run: () => send("deny"),
						testId: id("ask-deny"),
					}}
					always={
						always && ask.identity
							? {
									covers: "This exact action in this schedule",
									run: () => send("approve", true),
									testId: id("ask-always"),
								}
							: undefined
					}
					approve={{ run: () => send("approve"), testId: id("ask-approve") }}
				/>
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
