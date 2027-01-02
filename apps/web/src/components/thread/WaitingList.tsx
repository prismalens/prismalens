// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Action state is read from outside React: compiled, a running control can stay idle or disabled.

import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Mark } from "@/components/kit/Mark";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import { MutationError } from "@/components/shared/MutationError";
import { Press } from "@/components/shared/Press";
import { Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { surfaceEntries } from "@/lib/actions/registry";
import { useQueuedChanges } from "@/lib/api/hooks/use-thread-line";
import { getErrorMessage } from "@/lib/get-error-message";
import type { WaitingMessage } from "@/lib/thread-events";
import { toast } from "@/lib/toast";
import { queuedCtx } from "./queued-ctx";

// On touch the tap areas would overlap, so the row's ⋯ has these instead.
const ROW_BTN =
	"flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 hover:bg-surface-3 hover:text-text-1 max-md:hidden pointer-coarse:hidden aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-text-3";

/** Edit opens the field to type in. */
const takesFocus = (field: HTMLTextAreaElement | null) => field?.focus();

/** The messages waiting for the agent, in the order they go, above the message box. */
export function WaitingList({
	threadId,
	messages,
	held = false,
	stranded = false,
	onRetry,
	onWithdrawn,
}: {
	threadId: string;
	messages: readonly WaitingMessage[];
	/** None of them goes by itself until the person sends one. */
	held?: boolean;
	/** The thread can't run again, so none of them can go. */
	stranded?: boolean;
	/** Reads them again, set while they couldn't be read. */
	onRetry?: (() => void) | null;
	/** Told as a message is withdrawn here. */
	onWithdrawn?: (messageId: string) => void;
}) {
	const change = useQueuedChanges(threadId);
	const [busy, setBusy] = useState(false);
	const [editing, setEditing] = useState<{
		messageId: string;
		editId: string;
		text: string;
	} | null>(null);
	const [error, setError] = useState<string | null>(null);
	const leave = useRef<(() => void) | null>(null);
	leave.current = editing
		? () =>
				void change
					.cancelEdit(editing.messageId, editing.editId)
					.catch(() => {})
		: null;
	const here = useRef(false);
	// An edit left open here would hold its message for good.
	useEffect(() => {
		here.current = true;
		return () => {
			here.current = false;
			leave.current?.();
		};
	}, []);
	const section = useRef<HTMLElement>(null);
	// The form or the row that held the focus goes: the focus stays in the list, unless the person moved it.
	const rows = useRef(new Map<string, HTMLLIElement>());
	const focusOn = useRef<string | null>(null);
	useEffect(() => {
		const row = focusOn.current && rows.current.get(focusOn.current);
		if (!row) return;
		focusOn.current = null;
		const at = document.activeElement;
		if (!at || at === document.body || section.current?.contains(at))
			row.focus();
	});
	if (!messages.length && !onRetry && !error) return null;
	const run = async (act: () => Promise<unknown>) => {
		setBusy(true);
		setError(null);
		try {
			await act();
			return true;
		} catch (e) {
			setError(getErrorMessage(e));
			return false;
		} finally {
			setBusy(false);
		}
	};
	const movable = messages.filter((m) => m.movable && m.messageId);
	const save = async () => {
		const text = editing?.text.trim();
		if (!editing || !text || busy) return;
		const { messageId, editId } = editing;
		if (!(await run(() => change.edit(messageId, editId, text)))) return;
		focusOn.current = messageId;
		setEditing(null);
	};
	const withdraw = async (messageId: string) => {
		onWithdrawn?.(messageId);
		const at = messages.findIndex((m) => m.messageId === messageId);
		const asked = Date.now();
		const { undoMs } = await change.withdraw(messageId);
		focusOn.current = (messages[at + 1] ?? messages[at - 1])?.messageId ?? null;
		if (undoMs) offerUndo(messageId, asked + undoMs);
	};
	/** Undo, for as long as the server still takes it. */
	const offerUndo = (messageId: string, until: number) => {
		const duration = until - Date.now();
		if (duration <= 0) return;
		const said = toast({
			title: "Message withdrawn",
			duration,
			action: {
				label: "Undo",
				onClick: async () => {
					said.dismiss();
					if (!(await run(() => change.restore(messageId))))
						offerUndo(messageId, until);
				},
			},
		});
	};
	const cancel = async () => {
		if (!editing || busy) return;
		const { messageId, editId } = editing;
		if (!(await run(() => change.cancelEdit(messageId, editId)))) return;
		focusOn.current = messageId;
		setEditing(null);
	};
	return (
		<section
			aria-label="Waiting messages"
			className="mb-1"
			data-testid="waiting-list"
			ref={section}
		>
			{(held || stranded) && messages.length > 0 && (
				<p className="px-3 pb-1 text-meta text-text-2">
					{stranded
						? "These can't go: this thread ended before its folder was ready. Your next message starts a new thread."
						: "On hold until you press Send now or send a message"}
				</p>
			)}
			{messages.length > 0 && (
				<ul className="raised flex max-h-44 flex-col gap-0.5 overflow-y-auto rounded-pool px-3 py-2">
					{messages.map((m, n) => {
						const { messageId } = m;
						if (editing && editing.messageId === messageId)
							return (
								<li key={m.key}>
									<form
										className="flex items-end justify-end gap-2 py-1 max-md:flex-wrap md:pl-5.5"
										onSubmit={(e) => {
											e.preventDefault();
											void save();
										}}
									>
										<Textarea
											ref={takesFocus}
											aria-label="Waiting message"
											className="field-sizing-content max-h-28 min-h-8 min-w-0 flex-1 resize-none max-md:basis-full py-1.5 text-body"
											value={editing.text}
											onChange={(e) =>
												setEditing({ ...editing, text: e.target.value })
											}
											onKeyDown={(e) => {
												if (e.key === "Escape") void cancel();
												if (e.key === "Enter" && !e.shiftKey) {
													e.preventDefault();
													void save();
												}
											}}
										/>
										<Button
											type="submit"
											variant="secondary"
											size="sm"
											disabled={busy || !editing.text.trim()}
										>
											Save
										</Button>
										<Button
											type="button"
											variant="text"
											size="sm"
											disabled={busy}
											onClick={() => void cancel()}
										>
											Cancel
										</Button>
									</form>
								</li>
							);
						const at = movable.indexOf(m);
						const moveTo = (before: string | null) => () =>
							messageId && void run(() => change.place(messageId, before));
						const ctx = queuedCtx({
							claimable: !!messageId,
							pending: busy,
							sendable: !!m.sendable,
							stranded,
							beingEdited: !!m.editId,
							onItsWay: !!m.onItsWay,
							up:
								at > 0 ? moveTo(movable[at - 1]?.messageId ?? null) : undefined,
							down:
								at >= 0 && at < movable.length - 1
									? moveTo(movable[at + 2]?.messageId ?? null)
									: undefined,
							movable: at >= 0 && movable.length > 1,
							sendNow: () =>
								messageId && void run(() => change.sendNow(messageId)),
							edit: () =>
								messageId &&
								void run(async () => {
									const { editId, text } = await change.openEdit(
										messageId,
										m.editId ?? null,
									);
									if (!here.current)
										return change.cancelEdit(messageId, editId);
									// One message at a time: another left open here waits on as it was.
									leave.current?.();
									setEditing({ messageId, editId, text });
								}),
							withdraw: () => messageId && void run(() => withdraw(messageId)),
						});
						return (
							<Surface key={m.key} id="message.queued" ctx={ctx}>
								<li
									className="flex min-h-7 max-md:min-h-12 pointer-coarse:min-h-12 min-w-0 items-center gap-2 text-meta"
									data-testid="composer-queued"
									ref={(li) => {
										if (!messageId || !li) return;
										rows.current.set(messageId, li);
										return () => void rows.current.delete(messageId);
									}}
								>
									<Mark
										id="delivery"
										state="queued"
										word={`Waiting ${n + 1} of ${messages.length}`}
									/>
									<span
										dir="auto"
										className="min-w-0 flex-1 truncate text-text-2"
									>
										{m.from && <span className="text-text-3">{m.from}: </span>}
										{m.text}
									</span>
									{m.editId && (
										<span className="shrink-0 text-text-3">Being edited</span>
									)}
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
									{surfaceEntries("message.queued", "more", ctx).map((e) =>
										"separator" in e ? null : (
											// Still hoverable and focusable when off, so it can say why.
											<Hint
												key={e.id}
												label={e.why ? `${e.label}: ${e.why}` : e.label}
											>
												<Press
													aria-label={e.label}
													aria-disabled={!!e.disabled || undefined}
													className={ROW_BTN}
													data-testid={`queued-${e.id}`}
													onClick={e.onSelect}
												>
													{e.icon && (
														<e.icon className="size-3.5" aria-hidden />
													)}
												</Press>
											</Hint>
										),
									)}
									<SurfaceMore
										id="message.queued"
										ctx={ctx}
										align="end"
										className="hidden max-md:flex pointer-coarse:flex"
									/>
								</li>
							</Surface>
						);
					})}
				</ul>
			)}
			<MutationError error={error} className="px-3 py-1" />
			{onRetry && (
				<Problem text="Couldn't load the waiting messages." onRetry={onRetry} />
			)}
		</section>
	);
}
