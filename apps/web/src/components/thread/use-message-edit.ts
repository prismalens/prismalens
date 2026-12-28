// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { MessageEdit } from "@prismalens/wire";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	useCancelMessageEdit,
	useEditQueuedMessage,
	useKeepMessageEdit,
	useOpenMessageEdit,
} from "@/lib/api/hooks/use-thread-runs-orpc";
import { uploadThreadAttachment } from "@/lib/attachments";
import { type SendEnvelope, uploadEach } from "@/lib/composer-send";
import { failed } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import { useHost } from "@/lib/host/session";
import { type MessageDoc, messageDoc } from "@/lib/message-doc";
import type { AttachmentView, WaitingMessage } from "@/lib/thread-events";

/** Unfinished words are stored this long after the last change. */
const KEEP_AFTER_MS = 500;

const TOO_LATE = "Too late, the agent has it";
const ELSEWHERE = "Edited on another device. Your words are still here.";

/** Whose edit a waiting message is under: this box's, this device's from before, or another device's. */
export type EditPlace = "here" | "left" | "elsewhere";

interface Open extends MessageDoc {
	messageId: string;
	/** Null for a message only the run holds: its text alone can change. */
	editId: string | null;
}

export interface MessageEditing {
	/** The message open in the box, with what it held when it was opened. */
	open: Open | null;
	placeOf: (m: WaitingMessage) => EditPlace | null;
	start: (m: WaitingMessage) => void;
	/** Ends an edit without saving: the open one, or one this device left. */
	cancel: (m?: WaitingMessage) => void;
	/** The box's words changed. */
	changed: (env: SendEnvelope) => void;
	/** Rejects when the box should keep the words and say why. */
	save: (env: SendEnvelope, now: boolean) => Promise<void>;
	/** The message was taken out of the line, and its edit with it. */
	removed: (messageId: string) => void;
	pending: boolean;
}

const storeKey = (threadId: string) => `pl.edits.${threadId}`;

/** The edits this device has open on a thread, by message: they outlive the page. */
function readEdits(threadId: string): Record<string, string> {
	try {
		return JSON.parse(localStorage.getItem(storeKey(threadId)) ?? "{}");
	} catch {
		return {};
	}
}

function writeEdit(threadId: string, messageId: string, editId: string | null) {
	const { [messageId]: _was, ...rest } = readEdits(threadId);
	const next = editId ? { ...rest, [messageId]: editId } : rest;
	try {
		if (Object.keys(next).length)
			localStorage.setItem(storeKey(threadId), JSON.stringify(next));
		else localStorage.removeItem(storeKey(threadId));
	} catch {
		// Without storage a left edit reads as another device's, which can be taken over.
	}
}

const codeOf = (e: unknown) => (e as { code?: unknown } | null)?.code;

/**
 * Editing a waiting message in the message box. The server holds the message and its unfinished
 * words; `onLost` gets the words back when the edit ended somewhere else.
 */
export function useMessageEdit(
	threadId: string,
	onLost: (text: string, why: string) => void,
	onClosed: () => void,
): MessageEditing {
	const host = useHost();
	const opening = useOpenMessageEdit();
	const keeping = useKeepMessageEdit();
	const cancelling = useCancelMessageEdit();
	const saving = useEditQueuedMessage();
	const [open, setOpen] = useState<Open | null>(null);
	const now = useRef(open);
	now.current = open;
	const told = useRef({ onLost, onClosed });
	told.current = { onLost, onClosed };

	const uploads = useRef(new WeakMap<File, Promise<AttachmentView>>());
	const wordsOf = useCallback(
		async (env: SendEnvelope) => {
			const files = await uploadEach(env.attachments, (file) => {
				const had = uploads.current.get(file);
				if (had) return had;
				const sent = uploadThreadAttachment(host, { runId: threadId }, file);
				uploads.current.set(file, sent);
				sent.catch(() => uploads.current.delete(file));
				return sent;
			});
			return {
				text: env.text,
				attachments: files.map((f) => f.id),
				...(files.length && env.attachmentsAt?.length === files.length
					? { attachmentsAt: env.attachmentsAt }
					: {}),
				quotes: env.quotes,
				references: env.references,
			};
		},
		[host, threadId],
	);

	const unkept = useRef<{ env: SendEnvelope; edit: Open } | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const close = useCallback(
		(edit: Pick<Open, "messageId">) => {
			clearTimeout(timer.current);
			unkept.current = null;
			writeEdit(threadId, edit.messageId, null);
			if (now.current?.messageId !== edit.messageId) return;
			setOpen(null);
			told.current.onClosed();
		},
		[threadId],
	);
	/** True when the edit ended somewhere else: the box closes and its words become the draft. */
	const lost = useCallback(
		(e: unknown, edit: Open, text: string): boolean => {
			const code = codeOf(e);
			if (code !== "ALREADY_DELIVERED" && code !== "EDIT_MOVED") return false;
			if (now.current?.messageId === edit.messageId)
				told.current.onLost(text, code === "EDIT_MOVED" ? ELSEWHERE : TOO_LATE);
			close(edit);
			return true;
		},
		[close],
	);

	const { mutateAsync: keep } = keeping;
	const flush = useCallback(async () => {
		clearTimeout(timer.current);
		const due = unkept.current;
		unkept.current = null;
		if (!due?.edit.editId) return;
		const { messageId, editId } = due.edit;
		try {
			await keep({
				id: threadId,
				messageId,
				editId,
				...(await wordsOf(due.env)),
			});
		} catch (e) {
			lost(e, due.edit, due.env.text);
		}
	}, [keep, lost, threadId, wordsOf]);
	useEffect(
		() => () => {
			void flush();
		},
		[flush],
	);

	const { mutateAsync: openEdit } = opening;
	const start = useCallback(
		async (m: WaitingMessage) => {
			const { messageId } = m;
			if (!messageId) return;
			if (!m.at) {
				const { attachments, text } = m;
				return setOpen({
					messageId,
					editId: null,
					...messageDoc({ text, attachments, quotes: [], references: [] }),
				});
			}
			await flush();
			let got: MessageEdit;
			try {
				got = await openEdit({
					id: threadId,
					messageId,
					replaces: m.editId ?? null,
				});
			} catch (e) {
				const code = codeOf(e);
				failed({
					key: `edit:${messageId}`,
					what: code === "ALREADY_DELIVERED" ? TOO_LATE : "Not opened",
					...(code === "ALREADY_DELIVERED"
						? {}
						: {
								why:
									code === "EDIT_MOVED"
										? "It was just opened on another device."
										: getErrorMessage(e),
							}),
				});
				return;
			}
			writeEdit(threadId, messageId, got.editId);
			setOpen({ messageId, editId: got.editId, ...messageDoc(got) });
		},
		[flush, openEdit, threadId],
	);

	const { mutateAsync: cancelEdit } = cancelling;
	const cancel = useCallback(
		(m?: WaitingMessage) => {
			const edit = m
				? { messageId: m.messageId, editId: m.editId }
				: now.current;
			if (!edit?.messageId) return;
			const { messageId, editId } = edit;
			close({ messageId });
			if (editId)
				void cancelEdit({ id: threadId, messageId, editId }).catch((e) => {
					if (codeOf(e) === undefined || codeOf(e) === "INTERNAL_SERVER_ERROR")
						failed({
							key: `edit:${messageId}`,
							what: "The edit is still open",
							why: getErrorMessage(e),
						});
				});
		},
		[cancelEdit, close, threadId],
	);

	const { mutateAsync: saveEdit } = saving;
	const save = useCallback(
		async (env: SendEnvelope, sendNow: boolean) => {
			const edit = now.current;
			if (!edit) return;
			clearTimeout(timer.current);
			unkept.current = null;
			try {
				await saveEdit({
					id: threadId,
					messageId: edit.messageId,
					...(edit.editId
						? { editId: edit.editId, ...(await wordsOf(env)) }
						: { text: env.text }),
					// One only the run holds can't jump the line: its words are saved, no more.
					...(sendNow && edit.editId ? { now: true } : {}),
				});
			} catch (e) {
				if (lost(e, edit, env.text)) return;
				throw e;
			}
			close(edit);
		},
		[close, lost, saveEdit, threadId, wordsOf],
	);

	const changed = useCallback(
		(env: SendEnvelope) => {
			const edit = now.current;
			if (!edit?.editId) return;
			unkept.current = { env, edit };
			clearTimeout(timer.current);
			timer.current = setTimeout(() => void flush(), KEEP_AFTER_MS);
		},
		[flush],
	);
	const removed = useCallback(
		(messageId: string) => close({ messageId }),
		[close],
	);

	const pending = opening.isPending || cancelling.isPending;
	return useMemo(
		() => ({
			open,
			placeOf: (m) =>
				open && open.messageId === m.messageId
					? "here"
					: !m.editId
						? null
						: m.messageId && readEdits(threadId)[m.messageId] === m.editId
							? "left"
							: "elsewhere",
			start: (m) => void start(m),
			cancel,
			changed,
			save,
			removed,
			pending,
		}),
		[open, threadId, start, cancel, changed, save, removed, pending],
	);
}
