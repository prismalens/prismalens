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
	PencilOff,
	Quote,
	RotateCw,
	Type,
	X,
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
type MessageState =
	"forkable" | "quotable" | "received" | "unproven" | EditState;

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
	/** Sends a copy of a message its agent can't say it read. */
	onAgain?: () => void;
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
		void copyPending(
			markdown().then((m) => m.markdownToText(c.text)),
			undefined,
			{ source: `message:${c.text}` },
		).then((ok) => ok && c.onCopied?.()),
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

/** A copy goes first; this one stays in the conversation. */
export const messageSendAgain = defineAction({
	id: "message.sendAgain",
	label: "Send again",
	icon: RotateCw,
	when: (f) => !!f.is?.unproven,
	run: (c) => c.onAgain?.(),
});

/** A message's context, with `forkable` set exactly when a fork handler is given. */
export function messageCtx(
	text: string,
	onFork?: () => void,
	onCopied?: () => void,
	quote?: MessageQuote,
	edit?: MessageEdit,
	onReceived?: () => void,
	onAgain?: () => void,
): MessageCtx {
	return {
		text,
		onFork,
		onCopied,
		quote,
		...(edit ? { edit } : {}),
		...(onReceived ? { onReceived } : {}),
		...(onAgain ? { onAgain } : {}),
		// Read when a menu opens: the thread's box registers after the first render.
		facts: {
			get is() {
				const b = edit?.block;
				return {
					forkable: !!onFork,
					quotable: !!text && !!quote?.can(),
					received: !!onReceived,
					unproven: !!onAgain,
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
	| "claimable"
	| "pending"
	| "noEdit"
	/** An app sent it straight to the run, which can't say a person changed it. */
	| "notYours"
	| "waitsTurn"
	| "viewOnly"
	/** Its edit is open: in the message box here, left by this device, or on another one. */
	| "editingHere"
	| "editLeft"
	| "editElsewhere";

/** A waiting message: it can be changed once the API has given it an id. */
export interface QueuedCtx {
	edit: () => void;
	cancelEdit: () => void;
	remove: () => void;
	sendNow: () => void;
	/** Names what Send now does to the work, such as "Stops the current work, then sends". */
	nowLabel: string;
	facts: Facts<QueuedState>;
}

/** The queued object: the context its actions run with and the states they test. */
export const queuedObject = defineObject<QueuedCtx, QueuedState>("queued");

const queuedWait = (f: Facts<"claimable" | "pending">) =>
	!f.is?.claimable ? "Not saved yet" : f.is?.pending ? "Working on it" : false;

export const queuedEdit = defineAction({
	id: "queued.edit",
	label: (c) =>
		c.facts.is?.editLeft
			? "Go on editing"
			: c.facts.is?.editElsewhere
				? "Edit here"
				: "Edit",
	icon: Pencil,
	when: (f) => !f.is?.viewOnly && !f.is?.noEdit && !f.is?.editingHere,
	disabled: (f) => (f.is?.notYours ? "You didn't write this" : queuedWait(f)),
	run: (c) => c.edit(),
});

/** The message goes on waiting as it was before the edit. */
export const queuedCancelEdit = defineAction({
	id: "queued.cancelEdit",
	label: "Cancel edit",
	icon: PencilOff,
	when: (f) => !f.is?.viewOnly && !!(f.is?.editLeft || f.is?.editingHere),
	disabled: queuedWait,
	run: (c) => c.cancelEdit(),
});

export const queuedRemove = defineAction({
	id: "queued.remove",
	label: "Remove",
	icon: X,
	destructive: true,
	when: (f) => !f.is?.viewOnly,
	disabled: queuedWait,
	run: (c) => c.remove(),
});

/** Goes before the others. */
export const queuedSendNow = defineAction({
	id: "queued.sendNow",
	label: (c) => c.nowLabel,
	icon: CornerDownRight,
	when: (f) =>
		!!f.is?.waitsTurn &&
		!f.is.viewOnly &&
		!f.is.editingHere &&
		!f.is.editLeft &&
		!f.is.editElsewhere,
	disabled: queuedWait,
	run: (c) => c.sendNow(),
});

/** A waiting message's context: `claimable` once it has a server id, `pending` while a change is in flight. */
export function queuedCtx(
	is: Partial<Record<QueuedState, boolean>>,
	does: Omit<QueuedCtx, "facts">,
): QueuedCtx {
	return { ...does, facts: { is } };
}

type UnsureState =
	| "pending"
	/** Its agent kept it: it goes with the next message, and only sooner is left to ask. */
	| "kept";

/** A message the agent may not have read. */
export interface UnsureCtx {
	sendAgain: () => void;
	dismiss: () => void;
	facts: Facts<UnsureState>;
}

export const unsureObject = defineObject<UnsureCtx, UnsureState>("unsure");

const unsureWait = (f: Facts<UnsureState>) =>
	f.is?.pending ? "Working on it" : false;

/** A copy goes first; the one the agent may not have read stays in the conversation. */
export const unsureSendAgain = defineAction({
	id: "unsure.sendAgain",
	label: "Send again",
	icon: RotateCw,
	when: (f) => !f.is?.kept,
	disabled: unsureWait,
	run: (c) => c.sendAgain(),
});

export const unsureSendNow = defineAction({
	id: "unsure.sendNow",
	label: "Send now",
	icon: CornerDownRight,
	when: (f) => !!f.is?.kept,
	disabled: unsureWait,
	run: (c) => c.sendAgain(),
});

export const unsureDismiss = defineAction({
	id: "unsure.dismiss",
	label: "Dismiss",
	icon: X,
	when: (f) => !f.is?.kept,
	disabled: unsureWait,
	run: (c) => c.dismiss(),
});

export const unsureCtx = (
	is: Record<UnsureState, boolean>,
	does: Omit<UnsureCtx, "facts">,
): UnsureCtx => ({ ...does, facts: { is } });
