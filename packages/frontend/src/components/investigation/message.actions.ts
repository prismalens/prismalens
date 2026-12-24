// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { REWIND_BLOCK_WORDS, type RewindBlock } from "@prismalens/contracts";
import {
	Copy,
	CornerDownRight,
	GitFork,
	Info,
	MessageSquarePlus,
	MessagesSquare,
	Pencil,
	Quote,
	Type,
	Undo2,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyPending } from "@/lib/clipboard";

/** The markdown pipeline loads on the first copy, not at startup (#1125, kernel plan §5). */
const markdown = () => import("@/lib/markdown");

/** What the message menu can tell about Edit before the server's preview (#1193). */
type EditState = "editable" | "editRunning" | "editQueued" | "editViewOnly";
type MessageState = "forkable" | "quotable" | "received" | EditState;

/** A user's sent message: Edit opens it in place, or why it can't now. */
export interface MessageEdit {
	block: RewindBlock | null;
	run: () => void;
}

/** A transcript message: its text, and Fork where the response row offers it. */
export interface MessageCtx {
	text: string;
	onFork?: () => void;
	onCopied?: () => void;
	/** Quotes the whole message into the open thread's box or a new thread. */
	quote?: MessageQuote;
	/** Set on the user's own sent messages only (#1193). */
	edit?: MessageEdit;
	/** Opens or closes what the agent got for it, once it got something (#1166). */
	onReceived?: () => void;
	facts: Facts<MessageState>;
}

export interface MessageQuote {
	can: () => boolean;
	run: (to: "box" | "new" | "in") => void;
}

/** The message object: the context its actions run with and the states they test. */
export const messageObject = defineObject<MessageCtx, MessageState>("message");

/** The markdown as `text/plain` and the rendered message as `text/html` (#1101). */
export const messageCopy = defineAction({
	id: "message.copy",
	keys: { combo: "Y", label: "Copy the focused message", group: "Thread" },
	label: "Copy",
	icon: Copy,
	run: (c) =>
		void copyPending(
			Promise.resolve(c.text),
			markdown().then((m) => m.markdownToHtml(c.text)),
		).then((ok) => ok && c.onCopied?.()),
});

/** The rendered words alone, with no markdown marks. */
export const messageCopyText = defineAction({
	id: "message.copyText",
	keys: {
		combo: "Shift+Y",
		label: "Copy the focused message as text",
		group: "Thread",
	},
	label: "Copy as text",
	icon: Type,
	run: (c) =>
		void copyPending(markdown().then((m) => m.markdownToText(c.text))).then(
			(ok) => ok && c.onCopied?.(),
		),
});

/** Into this thread's box as a quote chip, as Quote does on a selection. */
export const messageQuote = defineAction({
	id: "message.quote",
	label: "Quote in reply",
	icon: Quote,
	when: (f) => !!f.is?.quotable,
	run: (c) => c.quote?.run("box"),
});

export const messageAskNew = defineAction({
	id: "message.askNew",
	label: "Ask in a new thread",
	icon: MessageSquarePlus,
	when: (f) => !!f.is?.quotable,
	run: (c) => c.quote?.run("new"),
});

/** Into any thread's box, picked from a list (#1195). */
export const messageQuoteIn = defineAction({
	id: "message.quoteIn",
	label: "Quote in another thread",
	icon: MessagesSquare,
	when: (f) => !!f.is?.quotable,
	run: (c) => c.quote?.run("in"),
});

/** Edit a sent message and run it again (#1193): the turns after it fold, the agent's files go back. */
export const messageEdit = defineAction({
	id: "message.edit",
	label: "Edit",
	icon: Pencil,
	when: (f) => !!f.is?.editable,
	disabled: (f) =>
		f.is?.editViewOnly
			? REWIND_BLOCK_WORDS["view-only"]
			: f.is?.editRunning
				? REWIND_BLOCK_WORDS.running
				: f.is?.editQueued
					? REWIND_BLOCK_WORDS.queued
					: false,
	run: (c) => c.edit?.run(),
});

export const messageFork = defineAction({
	id: "message.fork",
	label: "Fork from here",
	icon: GitFork,
	when: (f) => !!f.is?.forkable,
	run: (c) => c.onFork?.(),
});

/** What PrismaLens sent the agent for this message (#1166), opened under it. */
export const messageReceived = defineAction({
	id: "message.received",
	label: "What the agent got",
	icon: Info,
	when: (f) => !!f.is?.received,
	run: (c) => c.onReceived?.(),
});

/** A message's context, with `forkable` set exactly when a fork handler is given. */
export function messageCtx(
	text: string,
	onFork?: () => void,
	onCopied?: () => void,
	quote?: MessageQuote,
	edit?: MessageEdit,
	onReceived?: () => void,
): MessageCtx {
	return {
		text,
		onFork,
		onCopied,
		quote,
		...(edit ? { edit } : {}),
		...(onReceived ? { onReceived } : {}),
		// Read when a menu opens: the thread's box registers after the first render.
		facts: {
			get is() {
				const b = edit?.block;
				return {
					forkable: !!onFork,
					quotable: !!text && !!quote?.can(),
					received: !!onReceived,
					editable: !!edit,
					editRunning: b === "running",
					editQueued: b === "queued",
					editViewOnly: b === "view-only",
				};
			},
		},
	};
}

type QueuedState =
	"claimable" | "pending" | "notYours" | "waitsTurn" | "viewOnly";

/** A queued message: editable and withdrawable once the API has given it an id. */
export interface QueuedCtx {
	edit: () => void;
	withdraw: () => void;
	sendNow: () => void;
	facts: Facts<QueuedState>;
}

/** The queued object: the context its actions run with and the states they test. */
export const queuedObject = defineObject<QueuedCtx, QueuedState>("queued");

const queuedWait = (f: Facts<"claimable" | "pending">) =>
	!f.is?.claimable ? "Not saved yet" : f.is?.pending ? "Working on it" : false;

export const queuedEdit = defineAction({
	id: "queued.edit",
	label: "Edit",
	icon: Pencil,
	when: (f) => !f.is?.viewOnly,
	// An edit would keep the sender's name over the person's words.
	disabled: (f) => (f.is?.notYours ? "You didn't write this" : queuedWait(f)),
	run: (c) => c.edit(),
});

export const queuedWithdraw = defineAction({
	id: "queued.withdraw",
	label: "Withdraw",
	icon: Undo2,
	destructive: true,
	when: (f) => !f.is?.viewOnly,
	disabled: queuedWait,
	run: (c) => c.withdraw(),
});

/** Goes before the others, and stops the turn that runs. */
export const queuedSendNow = defineAction({
	id: "queued.sendNow",
	label: "Send now",
	icon: CornerDownRight,
	when: (f) => !!f.is?.waitsTurn && !f.is.viewOnly,
	disabled: queuedWait,
	run: (c) => c.sendNow(),
});

/** A queued message's context: `claimable` once it has a server id, `pending` while a change is in flight. */
export function queuedCtx(
	is: Record<QueuedState, boolean>,
	does: Omit<QueuedCtx, "facts">,
): QueuedCtx {
	return { ...does, facts: { is } };
}
