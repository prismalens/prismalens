// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	agentName,
	type PendingAsk,
} from "@prismalens/contracts";
import { useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { CommandText } from "@/components/kit/CommandText";
import { fact } from "@/components/kit/fact";
import { OptionMark } from "@/components/kit/OptionMark";
import { Status } from "@/components/kit/Status";
import { AskActionCard } from "@/components/shared/AskActionCard";
import { AskFold } from "@/components/shared/AskFold";
import { AskLeftOut } from "@/components/shared/AskLeftOut";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import {
	alwaysLine,
	askSubject,
	exactInput,
	reasonHint,
	titleIsCommand,
	waitedFor,
	whyAsked,
} from "@/lib/ask-lines";
import { askRefusal } from "@/lib/ask-refusal";
import { cn } from "@/lib/utils";
import { Kbd, type RowAskState } from "./RowAsk";

const focusOnMount = (el: HTMLInputElement | null) => el?.focus();

/** The rule that made it ask, with the thread's mode: inside the sentence when it names it, else after it. */
function AskRule({
	ask,
	level,
}: {
	ask: PendingAsk;
	level: AccessLevel | null;
}) {
	const rule = whyAsked(ask, level);
	const mode = level && ACCESS_LEVEL_LABEL[level];
	const at = mode ? rule.indexOf(mode) : -1;
	const word = mode && (
		<span className="text-text-2" data-testid="row-ask-mode">
			{mode}
		</span>
	);
	return (
		<p className="text-meta text-text-3" data-testid="row-ask-why">
			{mode && at >= 0 ? (
				<>
					{rule.slice(0, at)}
					{word}
					{rule.slice(at + mode.length)}
				</>
			) : (
				<>
					{word ? rule.replace(/\.$/, "") : rule}
					{word && <> · {word}</>}
				</>
			)}
		</p>
	);
}

/**
 * A waiting ask in the card beside its row (sheet §1; #1101 category 8 item 2): the
 * exact command or path, Approve and Decline, Always and Deny with reason under ⋯.
 * Its keys live in the row (Y, N, 1 to 9) and in the hints, never on the buttons.
 */
export function RowAsk({
	state,
	ended,
	accessLevel,
	now,
	count,
	openHref,
	said,
}: {
	state: RowAskState;
	ended: boolean;
	accessLevel: AccessLevel | null;
	now: number;
	/** Asks this thread holds; the card shows the oldest. */
	count: number;
	openHref: () => void;
	/** The agent's latest message, shown under its own name so it never reads as our reason. */
	said?: { agent: string; text: string } | null;
}) {
	const { ask } = state;
	const [reason, setReason] = useState<string | null>(null);
	const [typed, setTyped] = useState("");
	if (!ask) return null;
	const subject = askSubject(ask);
	const action =
		!ended && !(ask.requiresHost && !state.onHost)
			? ask.permission?.action
			: undefined;
	const always = alwaysLine(ask);
	const who =
		ask.source.kind === "subagent" ? `${ask.source.title} asks` : "Asks";
	return (
		<div
			className="flex flex-col gap-2"
			data-testid="row-ask"
			data-kind={ask.kind}
		>
			{/* The card's own header names the thread; this line stays for who asks and how many wait. */}
			<p
				className={cn(
					"flex items-center gap-2 text-meta text-text-3",
					ask.source.kind !== "subagent" && count <= 1 && "sr-only",
				)}
			>
				<Status
					kind={ask.kind === "question" ? "question" : "approval"}
					showWord={false}
				/>
				<span className="min-w-0 flex-1 truncate">{who}</span>
				{count > 1 && <span data-testid="row-ask-count">1 of {count}</span>}
				<time className="tabular-nums">{waitedFor(ask.openedAt, now)}</time>
			</p>
			{action ? (
				<AskActionCard
					action={action}
					threadId={ask.threadId}
					why={whyAsked(ask, accessLevel)}
					input={exactInput(ask)}
					busy={state.busy}
					keys={{ approve: "Y", decline: "N" }}
					onApprove={state.approve}
					onDecline={() => state.decline()}
					testIds={{ approve: "row-ask-approve", decline: "row-ask-decline" }}
				/>
			) : titleIsCommand(ask) ? null : (
				<AskFold
					text={ask.title}
					// The question starts where its answers start.
					className={state.question && "pl-5.5"}
				>
					<p
						data-testid="row-ask-title"
						className="text-body font-medium text-pretty text-text-1 [overflow-wrap:anywhere] md:max-h-24 md:overflow-y-auto"
					>
						{ask.title}
					</p>
				</AskFold>
			)}
			{!action && subject && (
				<AskFold text={subject}>
					<code
						className="block whitespace-pre-wrap [overflow-wrap:anywhere] rounded-control bg-surface-3 px-2 py-1 font-mono text-meta text-text-1 md:max-h-24 md:overflow-y-auto"
						data-testid="row-ask-subject"
						{...fact("cause")}
					>
						<CommandText text={subject} />
					</code>
				</AskFold>
			)}
			{!ended && !action && ask.kind === "permission" && (
				// Why it asked, on the card itself (#1101 cat 8 item 6).
				<>
					{said && (
						<p
							dir="auto"
							className="flex items-start gap-1.5 text-meta text-text-2"
							data-testid="row-ask-said"
						>
							<span className="flex h-lh shrink-0 items-center">
								<AgentMark id={said.agent} className="size-3.5" />
							</span>
							<span className="line-clamp-3 min-w-0 [overflow-wrap:anywhere]">
								<span className="font-medium">{agentName(said.agent)}:</span>{" "}
								{said.text}
							</span>
						</p>
					)}
					<AskRule ask={ask} level={accessLevel} />
				</>
			)}
			{!ended && <AskLeftOut leftOut={ask.leftOut} />}
			{action ? null : ended ? (
				<p className="text-meta text-text-2" data-testid="row-ask-ended">
					Ended
				</p>
			) : ask.requiresHost && !state.onHost ? (
				<p className="text-meta text-text-2">{askRefusal(ask, false)?.text}</p>
			) : ask.kind === "permission" ? (
				reason !== null ? (
					<form
						className="flex items-center gap-1.5"
						onSubmit={(e) => {
							e.preventDefault();
							state.decline(reason);
						}}
					>
						<input
							// The reason is the one thing to type once Deny with reason opens it.
							ref={focusOnMount}
							aria-label="Reason"
							placeholder={reasonHint(ask)}
							value={reason}
							onChange={(e) => setReason(e.target.value)}
							onKeyDown={(e) => e.stopPropagation()}
							className="h-7 min-w-0 flex-1 rounded-control bg-surface-3 px-2 text-meta text-text-1 outline-none placeholder:text-text-3 focus-visible:ring-2 focus-visible:ring-accent"
							data-testid="row-ask-reason"
						/>
						<Button
							type="submit"
							size="sm"
							variant="secondary"
							disabled={state.busy}
						>
							Decline
						</Button>
					</form>
				) : (
					<div className="flex flex-wrap items-center gap-1.5">
						<Hint label="Approve" keys={["Y"]}>
							<Button
								size="sm"
								variant="primary"
								disabled={state.busy}
								onClick={state.approve}
								aria-keyshortcuts="Y"
								data-testid="row-ask-approve"
							>
								Approve
								<Kbd>Y</Kbd>
							</Button>
						</Hint>
						<Hint label="Decline" keys={["N"]}>
							<Button
								size="sm"
								variant="secondary"
								disabled={state.busy}
								onClick={() => state.decline()}
								aria-keyshortcuts="N"
								data-testid="row-ask-decline"
							>
								Decline
								<Kbd>N</Kbd>
							</Button>
						</Hint>
						<span aria-hidden className="basis-full" />
						{/* Always and a reason are one step away, never in a menu (#1101 cat 8 item 2). */}
						<Button
							size="sm"
							variant="text"
							className="-ml-2"
							disabled={state.busy}
							onClick={() => setReason("")}
							data-testid="row-ask-deny-reason"
						>
							Decline with a reason
						</Button>
						{always && (
							<>
								<Button
									size="sm"
									variant="text"
									disabled={state.busy}
									aria-describedby="row-ask-scope"
									onClick={state.always}
									data-testid="row-ask-always"
								>
									Always allow
								</Button>
								<p
									id="row-ask-scope"
									className="m-0 basis-full text-meta text-text-3"
								>
									{always}
								</p>
							</>
						)}
					</div>
				)
			) : state.question ? (
				<div className="flex flex-col gap-1.5">
					<fieldset
						aria-label={ask.title}
						className="-mx-1.5 flex min-w-0 flex-col"
					>
						{state.question.options.map((o, n) => {
							const on = state.picked.includes(o.id);
							return (
								<button
									key={o.id}
									type="button"
									disabled={state.busy}
									aria-pressed={on}
									aria-keyshortcuts={n < 9 ? String(n + 1) : undefined}
									onClick={() => state.pick(n + 1)}
									className="flex min-h-7 items-start gap-2 rounded-control px-1.5 py-1 touch:min-h-11 touch:items-center text-left text-body text-text-1 outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent"
									data-testid="row-ask-option"
								>
									<span className="flex h-5 items-center">
										<OptionMark on={on} many={!state.single} />
									</span>
									<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
										{o.label}
									</span>
									{n < 9 && <Kbd className="mt-0.5">{String(n + 1)}</Kbd>}
								</button>
							);
						})}
					</fieldset>
					{(!state.single || state.question.allowOther) && (
						<form
							className="flex items-center justify-end gap-1.5 pt-0.5"
							onSubmit={(e) => {
								e.preventDefault();
								if (typed.trim()) state.write(typed);
								else state.submit();
							}}
						>
							{state.question.allowOther && (
								<input
									aria-label="Your own answer"
									placeholder={
										state.question.options.length
											? "Or type your own answer"
											: "Type your answer"
									}
									disabled={state.busy}
									value={typed}
									onChange={(e) => setTyped(e.target.value)}
									onKeyDown={(e) => {
										if (e.key !== "Escape") e.stopPropagation();
									}}
									className="h-7 min-w-0 flex-1 rounded-control bg-surface-3 px-2 text-body text-text-1 outline-none placeholder:text-text-3 focus-visible:ring-2 focus-visible:ring-accent touch:h-11"
									data-testid="row-ask-other"
								/>
							)}
							<Button
								type="submit"
								variant="primary"
								className="touch:h-11"
								disabled={
									state.busy ||
									!(typed.trim() || (!state.single && state.picked.length > 0))
								}
								data-testid="row-ask-submit"
							>
								Send
							</Button>
						</form>
					)}
				</div>
			) : (
				<Button
					size="sm"
					variant="secondary"
					className="self-start"
					onClick={openHref}
				>
					Open to answer
				</Button>
			)}
			{state.error && (
				<p className="text-meta text-danger" role="alert">
					{state.error}
				</p>
			)}
		</div>
	);
}
