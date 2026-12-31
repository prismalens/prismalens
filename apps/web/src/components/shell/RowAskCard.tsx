// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useState } from "react";
import { fact } from "@/components/kit/fact";
import { OptionMark } from "@/components/kit/OptionMark";
import { Status } from "@/components/kit/Status";
import { AskAnswers } from "@/components/shared/AskAnswers";
import { AskCommand, AskHeading, AskWho } from "@/components/shared/AskCommand";
import { Button } from "@/components/ui/button";
import {
	alwaysCovers,
	askSubject,
	reasonHint,
	waitedFor,
} from "@/lib/ask-lines";
import { askRefusal } from "@/lib/ask-refusal";
import { cn } from "@/lib/utils";
import { Kbd, type RowAskState } from "./RowAsk";

const KEYS = { approve: "Y", decline: "N" };

const focusOnMount = (el: HTMLInputElement | null) => el?.focus();

/**
 * A waiting ask in the card beside its row (sheet §1; #1101 category 8 item 2): the
 * agent's reason, the exact command or path, and the answers.
 * Its keys (Y, N, 1 to 9) live in the row; an answer's hint names its own.
 */
export function RowAsk({
	state,
	ended,
	now,
	count,
	openHref,
	project = null,
}: {
	state: RowAskState;
	ended: boolean;
	now: number;
	/** Asks this thread holds; the card shows the oldest. */
	count: number;
	openHref: () => void;
	/** The thread's project by name, where an always counts. */
	project?: string | null;
}) {
	const { ask } = state;
	const [reason, setReason] = useState<string | null>(null);
	const [typed, setTyped] = useState("");
	if (!ask) return null;
	const subject = askSubject(ask);
	const covers = alwaysCovers(ask, !!project);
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
				<span className="min-w-0 flex-1">
					{ask.source.kind === "subagent" ? (
						<span className="flex min-w-0 gap-1">
							<AskWho ask={ask} />
							{" asks"}
						</span>
					) : (
						"Asks"
					)}
				</span>
				{count > 1 && <span data-testid="row-ask-count">1 of {count}</span>}
				<time className="tabular-nums">{waitedFor(ask.openedAt, now)}</time>
			</p>
			<AskHeading
				ask={ask}
				wide={38}
				// The question starts where its answers start.
				className={state.question && "pl-5.5"}
				testId="row-ask-title"
			/>
			{subject && (
				<div className="min-w-0" {...fact("cause")}>
					<AskCommand ask={ask} wide={34} testId="row-ask-subject" />
				</div>
			)}
			{ended ? (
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
						<AskAnswers
							busy={state.busy}
							keys={KEYS}
							decline={{
								label: "Decline",
								run: () => state.decline(),
								testId: "row-ask-decline",
							}}
							approve={{ run: state.approve, testId: "row-ask-approve" }}
							always={
								covers
									? { covers, run: state.always, testId: "row-ask-always" }
									: undefined
							}
						/>
						<span aria-hidden className="basis-full" />
						{/* A reason is one step away, never in a menu (#1101 cat 8 item 2). */}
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
