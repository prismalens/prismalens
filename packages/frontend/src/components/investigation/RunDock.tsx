// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import { ACCESS_LEVEL_LABEL } from "@prismalens/contracts";
import { FileText, Pause } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Mark } from "@/components/kit/Mark";
import { surfaceEntries } from "@/components/kit/registry";
import { Surface } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import { Kbd } from "@/components/shell/RowAsk";
import { Button } from "@/components/ui/button";
import { useAskKeys } from "@/hooks/use-ask-keys";
import {
	useAnswerAsk,
	useEditQueuedMessage,
	useRestoreQueuedMessage,
	useSendQueuedNow,
	useWithdrawQueuedMessage,
} from "@/lib/api/hooks/use-investigations-orpc";
import { confirmed, failed } from "@/lib/feedback";
import { formatClock } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";
import type { WaitingMessage } from "@/lib/investigation-events";
import { type LinePause, pausedWords } from "@/lib/paused-line";
import { mcpTool, shortPath } from "@/lib/report-view";
import { type AskRecord, askTitle, askWho } from "@/lib/run-asks";
import { cn } from "@/lib/utils";
import { queuedCtx } from "./message.actions";
import { isConflict } from "./useInvestigationRun";

const QUEUED_BTN =
	"flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-text-3";

/** After the next ask takes the slot, a click or key this soon was meant for the last one (#820). */
const SWAP_GUARD_MS = 600;

/** The pause that holds the waiting messages, and what lifts it. */
export interface HeldLine {
	paused: LinePause;
	/** Scheduled jobs, wakes and pull request updates the same Stop paused. */
	jobs?: number;
	/** The run's failure has its own box on screen. */
	failureShown?: boolean;
	/** Absent when this device may not resume, or another button on screen already does. */
	onResume?: () => void;
	pending?: boolean;
	error?: string | null;
	/** The heading went while Resume had focus. */
	onFocusLost?: () => void;
}

/**
 * What waits on you, docked on the box (#820, #673 w5-43): the agent's ask
 * with Approve and Deny, then your messages waiting for its next pause. The
 * box adds the files going with your next message under them.
 */
export function RunDock({
	asks,
	queued,
	held = null,
	runId,
	agent,
	cwd,
	onStep,
	always = false,
	accessLevel,
	viewOnly = false,
}: {
	/** This device may watch and answer, not send: the waiting messages carry no buttons. */
	viewOnly?: boolean;
	/** Set while nothing in `queued` may go. */
	held?: HeldLine | null;
	/** A schedule's run: its asks offer Always allow (#1020). */
	always?: boolean;
	/** The thread's mode, shown on the card with why it asked (#1101 category 8 items 6, 7). */
	accessLevel?: AccessLevel | null;
	/** Asks still waiting, oldest first. */
	asks: readonly AskRecord[];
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
			{queued.length > 0 && (
				<QueuedList
					queued={queued}
					held={held}
					runId={runId}
					viewOnly={viewOnly}
				/>
			)}
		</>
	);
}

/** Heads the waiting messages while they are held: why, and Resume. */
function PausedHeading({ held }: { held: HeldLine }) {
	const { paused, onResume, pending = false } = held;
	const button = useRef<HTMLButtonElement>(null);
	const lost = useRef(held.onFocusLost);
	lost.current = held.onFocusLost;
	const offered = !!onResume;
	// Cleanup of a layout effect runs while the button is still in the page, so its focus can be read.
	useLayoutEffect(() => {
		if (!offered) return;
		const el = button.current;
		return () => {
			if (el && document.activeElement === el) lost.current?.();
		};
	}, [offered]);
	return (
		<div
			className="flex min-h-7 min-w-0 items-center gap-2 text-meta"
			data-testid="dock-paused"
		>
			<Pause
				aria-hidden
				className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
			/>
			<Hint label={`Since ${formatClock(paused.since)}`}>
				<span
					role="status"
					dir="auto"
					className="line-clamp-2 min-w-0 text-text-2"
					data-testid="dock-paused-why"
				>
					{pausedWords(paused, held)}
				</span>
			</Hint>
			{onResume && (
				<Button
					ref={button}
					variant="secondary"
					size="sm"
					className="ml-auto shrink-0 touch:h-11"
					// Never `disabled`: that would drop the focus of whoever just pressed it.
					aria-disabled={pending || undefined}
					onClick={() => !pending && onResume()}
					data-testid="dock-paused-resume"
				>
					<span className={cn(pending && "text-text-3")}>Resume</span>
				</Button>
			)}
		</div>
	);
}

/** Messages waiting for the agent, muted, each with Send now, Edit and Withdraw (#1024). */
function QueuedList({
	queued,
	held,
	runId,
	viewOnly,
}: {
	held: HeldLine | null;
	viewOnly: boolean;
	queued: readonly WaitingMessage[];
	runId?: string;
}) {
	const edit = useEditQueuedMessage();
	const restore = useRestoreQueuedMessage();
	const putBack = (id: string, messageId: string) =>
		restore.mutateAsync({ id, messageId }).then(
			() => setGone((g) => new Set([...g].filter((k) => k !== messageId))),
			(e: unknown) =>
				failed({
					key: `withdraw:${messageId}`,
					what: "Not undone",
					why: getErrorMessage(e),
				}),
		);
	// On the hook, not the click: withdrawing the last message takes this list off the page.
	const withdraw = useWithdrawQueuedMessage(({ undoMs }, { id, messageId }) => {
		if (!undoMs) return;
		confirmed({
			key: `withdraw:${messageId}`,
			what: "Message withdrawn",
			duration: undoMs,
			action: {
				label: "Undo",
				onClick: () => void putBack(id, messageId),
				testId: "queued-undo",
			},
		});
	});
	const sendNow = useSendQueuedNow();
	const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
	const [edited, setEdited] = useState<Record<string, string>>({});
	const [editing, setEditing] = useState<{ key: string; text: string } | null>(
		null,
	);
	const [error, setError] = useState<string | null>(null);
	const shown = queued.filter((m) => !gone.has(m.key));
	if (!shown.length) return null;
	const fail = (e: unknown) => setError(getErrorMessage(e));
	const wrong = held?.error ?? error;
	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			{held && <PausedHeading held={held} />}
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
										onKeyDown={(e) => e.key === "Escape" && setEditing(null)}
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
						{
							claimable: !!runId && !!messageId,
							pending:
								withdraw.isPending || edit.isPending || sendNow.isPending,
							notYours: !!m.app,
							waitsTurn: !!m.canSendNow,
							viewOnly,
						},
						{
							edit: () => setEditing({ key: m.key, text }),
							withdraw: () =>
								runId &&
								messageId &&
								withdraw.mutate(
									{ id: runId, messageId },
									{
										onSuccess: () => setGone((g) => new Set(g).add(m.key)),
										onError: fail,
									},
								),
							sendNow: () =>
								runId &&
								messageId &&
								sendNow.mutate({ id: runId, messageId }, { onError: fail }),
						},
					);
					const row = (
						<li
							key={m.key}
							className="flex min-h-7 min-w-0 items-center gap-2 text-meta"
							data-testid="composer-queued"
						>
							<Mark
								id="delivery"
								state={m.nowBy ? "steered" : "queued"}
								word={[
									`Queued ${n + 1} of ${shown.length}`,
									...(m.nowBy ? [`sent now by ${m.nowBy}`] : []),
									m.why ?? "waits for the agent's next pause",
								].join(": ")}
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
					);
					// Without a button to offer, its right-click menu would open empty.
					return viewOnly ? (
						row
					) : (
						<Surface key={m.key} id="message.queued" ctx={ctx}>
							{row}
						</Surface>
					);
				})}
				{wrong && (
					<li className="text-meta text-danger" role="alert">
						{wrong}
					</li>
				)}
			</ul>
		</div>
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
				<pre
					className="m-0 max-h-36 overflow-auto rounded-control bg-surface-2 px-2.5 py-1.5 font-mono text-mono whitespace-pre-wrap text-text-1 [overflow-wrap:anywhere]"
					data-testid={inline ? "inline-ask-detail" : "dock-ask-detail"}
				>
					{shortPath(body, cwd)}
				</pre>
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
