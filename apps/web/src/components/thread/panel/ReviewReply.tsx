// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { perHost } from "@/lib/host/session";
import type { PrReplyFailure, PrReviewThread } from "@prismalens/wire";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { forwardRef, useState, useSyncExternalStore } from "react";
import { Ring } from "@/components/shared/Ring";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { orpc } from "@/lib/api/orpc-client";
import { randomId } from "@/lib/random-id";
import { ownError } from "@/lib/save-errors";
import { pullThread } from "@/lib/thread-pull";
import { cn } from "@/lib/utils";

/** Each refusal in words; `scope` also links where a connection is re-granted. */
const FAILURE_WORD: Record<PrReplyFailure, string> = {
	scope: "The host refused: this connection can't write comments.",
	locked: "The conversation is locked on the host.",
	rejected: "The host refused the reply.",
	unreachable: "The host didn't answer. Try again; it won't post twice.",
};

interface Draft {
	sending?: boolean;
	failed?: { failure: PrReplyFailure; message: string };
	text: string;
	/** One per draft: a second press or a retry reuses it, so the host gets one post. */
	key: string;
}

/** Drafts outlive closing the row and switching tabs, until posted. */
const replies = perHost(() => {
	const listeners = new Set<() => void>();
	return {
		drafts: new Map<string, Draft>(),
		listeners,
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
});
const newKey = randomId;

/**
 * A person's reply to one review thread, posted on the code host as them (#1101 category 15).
 * The button holds while the post is in flight; a refusal keeps the draft and says why.
 */
interface ReplyProps {
	account?: string;
	prUrl?: string;
	threadId: string;
	prId: string;
	thread: PrReviewThread;
	onPosted: (thread: PrReviewThread) => void;
}
export const ReviewReply = forwardRef<HTMLTextAreaElement, ReplyProps>(
	function ReviewReply(props, ref) {
		const slot = JSON.stringify([
			props.account,
			props.prUrl ?? props.prId,
			props.thread.id,
		]);
		return <ReplyForm key={slot} slot={slot} {...props} ref={ref} />;
	},
);
const ReplyForm = forwardRef<
	HTMLTextAreaElement,
	ReplyProps & { slot: string }
>(function ReplyForm({ threadId, prId, thread, onPosted, slot, account }, ref) {
	const queryClient = useQueryClient();
	const { drafts, listeners, subscribe } = replies(queryClient);
	const [empty] = useState<Draft>(() => ({ text: "", key: newKey() }));
	const draft =
		useSyncExternalStore(
			subscribe,
			() => drafts.get(slot),
			() => undefined,
		) ?? empty;
	const { sending = false, failed } = draft;
	const keep = (d?: Draft) => {
		if (d?.text) drafts.set(slot, d);
		else drafts.delete(slot);
		for (const notify of listeners) notify();
	};
	const send = async () => {
		const body = draft.text.trim();
		if (!body || sending || drafts.get(slot) !== draft) return;
		keep({ ...draft, sending: true, failed: undefined });
		try {
			const r = await ownError(
				"The line under the reply",
				orpc.threads.prReviewReply.call({
					id: threadId,
					prId,
					threadId: thread.id,
					body,
					clientKey: draft.key,
					...(account ? { account } : {}),
				}),
			);
			if (r.ok) {
				keep();
				onPosted(r.thread);
				pullThread(threadId);
				void queryClient.invalidateQueries({
					predicate: (q) => JSON.stringify(q.queryKey).includes(threadId),
				});
			} else
				keep({ ...draft, failed: { failure: r.failure, message: r.message } });
		} catch {
			keep({
				...draft,
				failed: {
					failure: "unreachable",
					message: "PrismaLens did not answer.",
				},
			});
		}
	};
	return (
		<div className="flex flex-col gap-1.5" data-testid="pr-review-reply">
			<Textarea
				ref={ref}
				value={draft.text}
				onChange={(e) => {
					if (!drafts.get(slot)?.sending)
						keep({
							key: drafts.has(slot) ? draft.key : newKey(),
							text: e.target.value,
						});
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
						e.preventDefault();
						void send();
					}
				}}
				readOnly={sending}
				rows={2}
				maxLength={20000}
				aria-label={`Reply to ${thread.author}, posted as you on the code host`}
				placeholder="Reply as you, on the code host"
				data-testid="pr-review-reply-input"
			/>
			{failed && (
				<p
					role="alert"
					className="m-0 flex items-start gap-1.5 text-meta text-text-2"
					data-testid="pr-review-reply-notice"
					data-failure={failed.failure}
				>
					<TriangleAlert
						aria-hidden
						className="mt-0.5 size-3.5 shrink-0 text-warn"
					/>
					<span className="min-w-0">
						{FAILURE_WORD[failed.failure]}{" "}
						{failed.failure === "scope" && (
							<Link
								to="/settings"
								search={{ tab: "gitHosts" }}
								className="text-accent hover:underline"
								data-testid="pr-review-reply-regrant"
							>
								Re-grant in Settings, under Git hosts
							</Link>
						)}
						<span className="block text-text-3">{failed.message}</span>
					</span>
				</p>
			)}
			<span className="flex items-center gap-2">
				<Button
					size="sm"
					onClick={() => void send()}
					disabled={sending || !draft.text.trim()}
					aria-busy={sending}
					data-testid="pr-review-reply-send"
				>
					{sending && <Ring className="size-3" />}
					{sending ? "Posting" : "Reply"}
				</Button>
				<span className={cn("text-meta text-text-3", sending && "sr-only")}>
					Ctrl Enter
				</span>
			</span>
		</div>
	);
});
