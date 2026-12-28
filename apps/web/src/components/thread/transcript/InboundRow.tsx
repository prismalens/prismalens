// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useNavigate } from "@tanstack/react-router";
import { useContext, useState } from "react";
import { BlockThread } from "@/components/kit/blocks";
import { markLook } from "@/components/kit/marks";
import { surfaceEntries } from "@/components/kit/registry";
import { Status, type StatusKind } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { SendTurn } from "@/components/thread/send-turn";
import { Button } from "@/components/ui/button";
import { compose } from "@/lib/compose";
import { getErrorMessage } from "@/lib/get-error-message";
import { useHost } from "@/lib/host/session";
import {
	type InboundRow,
	type InboundTone,
	inboundText,
	inboundWords,
	retryWords,
} from "@/lib/inbound-rows";
import { lazyPart } from "@/lib/lazy";
import type { InboundCtx } from "./inbound.actions";
import { SenderFrame } from "./SenderFrame";
import { SteeredLine } from "./SteerLine";

// The provenance list loads with the first PR bundle, off the thread page's first paint.
const PrEventsList = lazyPart(() =>
	import("./InboundPrEvents").then((m) => m.InboundPrEvents),
);

const STATUS: Record<InboundTone, StatusKind> = {
	waiting: "waiting",
	delivered: "done",
	failed: "failed",
};

/** An incoming message in its sender's frame, with its state, its retries and what can be done. */
export function InboundRowView({
	row,
	nowBy,
	steered,
}: {
	row: InboundRow;
	/** The agent got it while it worked: `wentOn` when it can't say it read it. */
	steered?: "read" | "wentOn";
	/** Who sent it before the others: "you" or a name. */
	nowBy?: string;
}) {
	const { orpc } = useHost();
	const locale =
		typeof navigator === "undefined" ? undefined : navigator.language;
	const { tone, text } = inboundWords(row, locale);
	const source = markLook("inbound", row.source).word ?? row.source;
	const who = row.from?.name ?? source;
	// A PR bundle quotes host text; its row lists provenance instead (#1179).
	const quoted = row.prEvents?.length ? "" : inboundText(row);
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
					panel: "pull-requests" as const,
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
				<SenderFrame
					source={row.source}
					name={who}
					link={row.from?.link}
					at={row.arrivedAt}
					text={quoted}
					testId="inbound-clamp"
					{...(tone === "delivered"
						? {}
						: { mark: <Status kind={STATUS[tone]} showWord={false} /> })}
					note={
						<>
							{(tone !== "delivered" || row.mergedAt) && (
								<>
									{" · "}
									<span data-testid="inbound-words">{text}</span>
								</>
							)}
							{nowBy && !steered && ` · sent now by ${nowBy}`}
						</>
					}
				>
					{quoted}
				</SenderFrame>
				{row.prEvents?.length ? <PrEventsList prs={row.prEvents} /> : null}
				{steered && (
					<SteeredLine framed by={nowBy} wentOn={steered === "wentOn"} />
				)}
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
