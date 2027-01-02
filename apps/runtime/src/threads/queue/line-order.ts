// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { MessageOrigin, MessageOriginKind } from "@prismalens/wire";
import type { QueueItem } from "../../store/index.js";

type Place = Pick<QueueItem, "nowOrder" | "nowBy" | "ordinal" | "place">;

export const placeOf = (i: Pick<Place, "ordinal" | "place">) =>
	i.place ?? i.ordinal;

/** Sent now by an agent, a connected app or PrismaLens, not by a person. */
export const cutInByAgent = (
	item: Pick<QueueItem, "nowOrder" | "nowBy">,
): boolean =>
	item.nowOrder !== null &&
	!!item.nowBy &&
	(JSON.parse(item.nowBy) as MessageOrigin).kind !== "person";

/** A person's Send now that no Stop or failed run has held since. */
export const sentNowByPerson = (
	item: Pick<QueueItem, "nowOrder" | "nowBy" | "passesHold">,
): boolean => item.passesHold && item.nowOrder !== null && !cutInByAgent(item);

const rank = (i: Place): number =>
	i.nowOrder === null ? 2 : cutInByAgent(i) ? 1 : 0;

/** One line for every sender, in the order stored or the one a person put them in. Sent now goes before it, a person's first, each in the order asked. */
export const queueOrder = (a: Place, b: Place): number =>
	rank(a) - rank(b) ||
	(a.nowOrder ?? 0) - (b.nowOrder ?? 0) ||
	placeOf(a) - placeOf(b);

/** The order the line goes in: an ordinary message goes between two agents' cut-ins, `lastCut` when one went last. */
export function turnsOf<T extends Place>(line: T[], lastCut: boolean): T[] {
	const sorted = [...line].sort(queueOrder);
	const cuts = sorted.filter(cutInByAgent);
	const persons = sorted.filter((i) => i.nowOrder !== null && !cutInByAgent(i));
	const ordinary = sorted.filter((i) => i.nowOrder === null);
	const turns = [...persons];
	let cutLast = lastCut && !persons.length;
	while (cuts.length && ordinary.length) {
		turns.push((cutLast ? ordinary : cuts).shift() as T);
		cutLast = !cutLast;
	}
	return [...turns, ...cuts, ...ordinary];
}

/** A pull request update set to "next pause" never starts a run by itself. */
const waitsForRun = (item: Pick<QueueItem, "extras">): boolean =>
	!!item.extras &&
	(JSON.parse(item.extras) as { waitForRun?: unknown }).waitForRun === true;

/**
 * The waiting messages that may go now, first to last; the first its sender's check lets through goes.
 * One being edited, stopped by the line's hold, not due, or waiting for a run while there is none is
 * passed over; the rest keep their order.
 */
export function mayGo<
	T extends Place &
		Pick<QueueItem, "editId" | "passesHold" | "dueAt" | "extras">,
>(
	/** What waits, in {@link queueOrder}. */
	line: T[],
	at: {
		/** The line is held. */
		held: boolean;
		/** This pass goes past the hold. */
		pastHold: boolean;
		/** The message that went last was an agent's cut-in. */
		lastCut: boolean;
		/** A run is under way on the thread. */
		running: boolean;
		now: Date;
	},
): T[] {
	const free = line.filter(
		(i) => i.editId === null && (!at.held || i.passesHold || at.pastHold),
	);
	// After an agent's cut-in the oldest ordinary message that can go is before the next one, so no stream of them holds it back.
	const inTurn = at.lastCut
		? [...free.filter((i) => !cutInByAgent(i)), ...free.filter(cutInByAgent)]
		: free;
	return inTurn.filter(
		(i) => !(i.dueAt && i.dueAt > at.now) && (at.running || !waitsForRun(i)),
	);
}

/**
 * Whether a message sent to a thread now waits in its line: one that works, or whose line holds
 * something, takes it. A hold on an empty line stops everyone but the person, whose message ends it.
 */
export const joinsLine = (t: {
	/** Something waits in the line. */
	waits: boolean;
	/** The thread's run is live. */
	live: boolean;
	held: boolean;
	sender: MessageOriginKind;
	/** The last run said it ended while its job still closes: nothing can start yet. */
	closing: boolean;
}): boolean =>
	t.waits || t.live || (t.held && t.sender !== "person") || t.closing;
