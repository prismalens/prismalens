// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { shortTime } from "@prismalens/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useContext, useState } from "react";
import { BlockThread } from "@/components/kit/blocks";
import { Clamp } from "@/components/kit/Clamp";
import { Mark } from "@/components/kit/Mark";
import { markLook } from "@/components/kit/marks";
import { surfaceEntries } from "@/components/kit/registry";
import { Status, type StatusKind } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { SendTurn } from "@/components/thread/send-turn";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api/orpc-client";
import { compose } from "@/lib/compose";
import { estimateLines } from "@/lib/estimate-lines";
import { THREAD_LINES } from "@/lib/fold";
import { getErrorMessage } from "@/lib/get-error-message";
import {
	type InboundRow,
	type InboundTone,
	inboundText,
	inboundWords,
	retryWords,
} from "@/lib/inbound-rows";
import { lazyPart } from "@/lib/lazy";
import { cn } from "@/lib/utils";
import type { InboundCtx } from "./inbound.actions";

// The provenance list loads with the first PR bundle, off the thread page's first paint.
const PrEventsList = lazyPart(() =>
	import("./InboundPrEvents").then((m) => m.InboundPrEvents),
);

const STATUS: Record<InboundTone, StatusKind> = {
	waiting: "waiting",
	delivered: "done",
	failed: "failed",
};

/**
 * An incoming message as one quiet line (sheet §10): its state's icon and words,
 * who sent it, its time; the text quoted under it, retries under that. No box.
 */
export function InboundRowView({
	row,
	nowBy,
}: {
	row: InboundRow;
	/** Who sent it before the others: "you" or a name. */
	nowBy?: string;
}) {
	const locale =
		typeof navigator === "undefined" ? undefined : navigator.language;
	const { tone, text } = inboundWords(row, locale);
	const source = markLook("inbound", row.source).word ?? row.source;
	const who = row.from?.name ?? source;
	// A PR bundle quotes host text; its row lists provenance instead (#1179).
	const quoted = row.prEvents?.length ? "" : inboundText(row);
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();
	const send = useContext(SendTurn);
	const id = useContext(BlockThread);
	const [missing, setMissing] = useState(false);
	async function resend() {
		let text = row.text;
		if (text.length >= 500 || !text) {
			const original = id
				? await orpc.threads.inboundOriginal
						.call({
							id,
							messageId: row.messageId,
						})
						.catch(() => null)
				: null;
			if (!original?.text || !original.text.startsWith(text)) {
				setMissing(true);
				throw new Error(
					"The original message is unavailable. Review the excerpt before sending.",
				);
			}
			text = original.text;
		}
		setMissing(false);
		await send?.(text);
	}
	const [sending, setSending] = useState(false);
	const [error, setError] = useState("");
	const ctx: InboundCtx = {
		sendAgain: () => {
			if (!send || sending) return;
			setSending(true);
			setError("");
			void resend()
				.catch((e) => setError(getErrorMessage(e)))
				.finally(() => setSending(false));
		},
		openPr: () =>
			void navigate({
				to: ".",
				search: (s: Record<string, unknown>) => ({
					...s,
					panel: "thread" as const,
					section: `pull-requests:${row.prId}`,
				}),
			}),
		facts: {
			is: { sending, failed: tone === "failed" && !!send, pr: !!row.prId },
		},
	};
	// A failed row offers its steps; a waiting or delivered one keeps them in its menu.
	const next =
		tone === "failed" ? surfaceEntries("inbound.row", "more", ctx) : [];
	return (
		<Surface id="inbound.row" ctx={ctx}>
			<li
				className="group/msg flex min-w-0 flex-col gap-0.5 py-0.5"
				data-testid="transcript-inbound"
				data-state={row.state}
			>
				{error && <p role="alert">{error}</p>}
				{missing && (
					<Button variant="text" size="sm" onClick={() => compose(row.text)}>
						Edit excerpt
					</Button>
				)}
				<div className="flex min-w-0 items-center gap-2 text-meta">
					{tone === "delivered" ? (
						<Mark id="inbound" state={row.source} word={source} />
					) : (
						<Status kind={STATUS[tone]} showWord={false} />
					)}
					{/* A failure's cause wraps, never cut off; only its icon is red (sheet §9.1, #1101 cat 23). */}
					<span
						className={cn(
							"min-w-0 text-text-2",
							tone === "failed" ? "[overflow-wrap:anywhere]" : "truncate",
						)}
					>
						{row.from?.link ? (
							<a
								href={row.from.link}
								className="font-medium text-text-1 hover:underline"
							>
								{who}
							</a>
						) : (
							<span className="font-medium text-text-1">{who}</span>
						)}
						{(tone !== "delivered" || row.mergedAt) && (
							<>
								{" · "}
								<span data-testid="inbound-words">{text}</span>
							</>
						)}
						{nowBy && ` · sent now by ${nowBy}`}
					</span>
					{/* Its sender is never the obvious one, so it stays (`META_SENDER`); the time shows on hover. */}
					<span
						className={cn(
							"ml-auto shrink-0 text-text-3 tabular-nums transition-opacity",
							"md:opacity-0 md:group-focus-within/msg:opacity-100 md:group-hover/msg:opacity-100",
						)}
					>
						{shortTime(new Date(row.arrivedAt), locale)}
					</span>
				</div>
				{/* Its sender and 3 lines (`FOLD.inbound`); a page carries only their head (#1101 cat 12). */}
				{quoted && (
					<div className="ml-[22px]">
						<Clamp
							lines={THREAD_LINES}
							over={estimateLines(quoted, 70) > THREAD_LINES}
							open={open}
							onToggle={() => setOpen((o) => !o)}
							testId="inbound-clamp"
						>
							<p
								dir="auto"
								className={cn(
									"relative pl-3 text-body text-text-1 [overflow-wrap:anywhere]",
									"before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:rounded-full before:bg-surface-4",
								)}
							>
								{quoted}
							</p>
						</Clamp>
					</div>
				)}
				{row.prEvents?.length ? <PrEventsList prs={row.prEvents} /> : null}
				{row.retries.map((r) => (
					<span
						key={r.attempt}
						className="ml-[22px] text-meta text-text-3"
						data-testid="inbound-retry"
					>
						{retryWords(r, locale)}
					</span>
				))}
				{next.length > 0 && (
					<span className="ml-[16px] flex items-center gap-1">
						{next.map((e) =>
							"separator" in e ? null : (
								<Button
									key={e.id}
									variant="text"
									size="sm"
									disabled={e.disabled}
									onClick={e.onSelect}
									data-testid={`inbound-${e.id}`}
								>
									{e.icon && <e.icon className="size-3" aria-hidden />}
									{sending && e.id === "sendAgain" ? "Sending..." : e.label}
								</Button>
							),
						)}
					</span>
				)}
			</li>
		</Surface>
	);
}
