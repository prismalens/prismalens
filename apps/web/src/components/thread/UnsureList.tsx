// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FileText } from "lucide-react";
import { useState } from "react";
import { Mark } from "@/components/kit/Mark";
import { surfaceEntries } from "@/components/kit/registry";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import {
	useDismissMessage,
	useSendMessageAgain,
} from "@/lib/api/hooks/use-thread-runs-orpc";
import { formatDayClock } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";
import { SENDER } from "@/lib/line-words";
import type { UnsureRow } from "@/lib/thread-events";
import { cn } from "@/lib/utils";
import { unsureCtx } from "./message-ctx";

/**
 * The messages the agent may not have read (#1334), before the ones that wait: what each says, why
 * nobody can tell, and Send again or Dismiss. One the agent kept goes by itself: it offers Send now.
 */
export function UnsureList({
	rows,
	runId,
	viewOnly = false,
	resends,
}: {
	rows: readonly UnsureRow[];
	/** The one the failure's own button sends again: its row says what that is and offers no second one. */
	resends?: UnsureRow;
	runId: string;
	/** This device may watch, not send: the rows carry no buttons. */
	viewOnly?: boolean;
}) {
	const [error, setError] = useState<string | null>(null);
	const again = useSendMessageAgain();
	const dismiss = useDismissMessage();
	const now = useNow(30_000);
	const press = (act: typeof again | typeof dismiss, messageId: string) => {
		setError(null);
		act.mutate(
			{ id: runId, messageId },
			{ onError: (e: unknown) => setError(getErrorMessage(e)) },
		);
	};
	// Its turn never recorded an end, so nothing can dismiss it yet.
	const alone = resends && !rows.some((m) => m.messageId === resends.messageId);
	return (
		<div className="flex min-w-0 flex-col" data-testid="unsure-list">
			<ul className="flex max-h-[30vh] flex-col overflow-x-hidden overflow-y-auto overscroll-contain">
				{(alone ? [resends, ...rows] : rows).map((m) => (
					<Row
						key={m.messageId}
						m={m}
						now={now}
						viewOnly={viewOnly || (alone && m === resends)}
						resent={m.messageId === resends?.messageId}
						ctx={unsureCtx(
							{ pending: again.isPending || dismiss.isPending, kept: !!m.kept },
							{
								sendAgain: () => press(again, m.messageId),
								dismiss: () => press(dismiss, m.messageId),
							},
						)}
					/>
				))}
			</ul>
			{error && (
				<p className="text-meta text-danger" role="alert">
					{error}
				</p>
			)}
		</div>
	);
}

function Row({
	m,
	now,
	viewOnly = false,
	resent,
	ctx,
}: {
	m: UnsureRow;
	now: number | null;
	viewOnly?: boolean;
	/** The failure's own button sends this one. */
	resent: boolean;
	ctx: ReturnType<typeof unsureCtx>;
}) {
	const [open, setOpen] = useState(false);
	const row = (
		<li
			className="flex min-w-0 flex-wrap items-start gap-x-2 py-0.5 text-meta"
			data-testid="unsure-row"
		>
			<span className="flex h-6 shrink-0 items-center touch:h-11">
				<Mark id="delivery" state={m.kept ? "queued" : "unsure"} word={m.why} />
			</span>
			<div className="min-w-0 flex-1 basis-48">
				<div className="flex min-h-6 min-w-0 items-center gap-2">
					<button
						type="button"
						aria-expanded={open}
						onClick={() => setOpen((o) => !o)}
						className={cn(
							"min-w-0 rounded-[4px] text-left text-text-1 outline-none focus-visible:ring-2 focus-visible:ring-accent",
							open
								? "max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
								: "flex items-center gap-1",
						)}
						data-testid="unsure-text"
					>
						{m.from && (
							<Text
								overflow={open ? "wrap" : "truncate"}
								className={cn("text-text-3", !open && SENDER)}
							>
								{`${m.from}: `}
							</Text>
						)}
						<span dir="auto" className={cn(!open && "flex min-w-0")}>
							<Text overflow={open ? "wrap" : "truncate"}>{m.text}</Text>
						</span>
					</button>
					{m.attachments.length > 0 && (
						<Hint label={m.attachments.map((a) => a.name).join(", ")}>
							<span className="inline-flex shrink-0 items-center gap-1 text-text-3 tabular-nums">
								<FileText className="size-3" aria-hidden />
								<span className="sr-only">Files: </span>
								{m.attachments.length}
							</span>
						</Hint>
					)}
				</div>
				<Hint
					label={
						now === null ? m.why : `Sent ${formatDayClock(m.handedAt, now)}`
					}
				>
					<p dir="auto" className="text-text-3" data-testid="unsure-why">
						{m.why}
					</p>
				</Hint>
			</div>
			{!viewOnly && (
				<span className="ml-auto flex shrink-0 items-center gap-1">
					{surfaceEntries("message.unsure", "more", ctx).map((e) =>
						"separator" in e ||
						(resent && e.id === "unsure.sendAgain") ? null : (
							<Button
								key={e.id}
								size="sm"
								variant={e.id === "unsure.dismiss" ? "ghost" : "secondary"}
								className="touch:h-11"
								// Never `disabled`: that would drop the focus of whoever just pressed it.
								aria-disabled={!!e.disabled || undefined}
								onClick={e.onSelect}
								data-testid={e.id.replace(".", "-")}
							>
								{e.label}
							</Button>
						),
					)}
				</span>
			)}
		</li>
	);
	// Without a button to offer, its right-click menu would open empty.
	return viewOnly ? (
		row
	) : (
		<Surface id="message.unsure" ctx={ctx}>
			{row}
		</Surface>
	);
}
