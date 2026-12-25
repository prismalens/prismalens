// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Injectable, Optional } from "@nestjs/common";
import { type CanonicalEvent, isWorkflowTerminal } from "@prismalens/contracts";
import { Prisma } from "@prismalens/database";
import type { OutgoingMessage } from "@prismalens/engine";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	DispatchService,
	FollowUpRefused,
} from "../../infrastructure/dispatch/dispatch.service.js";
import { InvestigationsService } from "../investigations/investigations.service.js";
import { StreamRelayService } from "../investigations/stream-relay.service.js";
import { isSettled } from "../threads/settled.js";
import { InboxService } from "../wakes/inbox.service.js";
import { TREE_BRANCH } from "./tree-text.js";

export { TREE_BRANCH };

/** A tree event before the stream fields are added. */
export type TreeEvent = Extract<
	CanonicalEvent,
	{
		kind:
			| "thread_started"
			| "thread_message"
			| "thread_message_changed"
			| "threads_stopped"
			| "action_proposed"
			| "action_resolved";
	}
>;
type TreeEventBody = TreeEvent extends infer E
	? E extends TreeEvent
		? Omit<E, "runId" | "branchId" | "path" | "ts" | "seq">
		: never
	: never;

/**
 * Where a delivery stands: taken by the agent, to retry later, or kept for the thread's next run.
 * `refused`: the thread will not be reopened now, whatever is sent, unlike a busy or racing one.
 */
export type Delivery =
	| { state: "delivered"; messageId: string }
	| { state: "later"; refused?: true }
	| { state: "parked" };

const logger = new Logger({ context: "ThreadTree" });

/**
 * How the tree reaches threads (#1024 spec F): text to an agent at its next pause, and
 * transcript nodes on the `tree` branch, so they never take a seq the live run will use.
 */
@Injectable()
export class TreeIo {
	constructor(
		private readonly prisma: PrismaService,
		private readonly dispatch: DispatchService,
		private readonly investigations: InvestigationsService,
		private readonly relay: StreamRelayService,
		@Optional() private readonly inbox?: InboxService,
	) {}

	/** Records a transcript node on `threadId`; never throws. */
	async record(threadId: string, body: TreeEventBody): Promise<void> {
		for (let attempt = 0; attempt < 5; attempt++) {
			try {
				const seq = (await this.investigations.lastEventSeq(threadId)) + 1;
				const event = {
					...body,
					runId: threadId,
					branchId: TREE_BRANCH,
					path: [],
					ts: clock.date().toISOString(),
					seq,
				} as CanonicalEvent;
				const { inserted } = await this.investigations.appendEvents(threadId, [
					event,
				]);
				if (!inserted) continue;
				// Only onto a stream that exists: a new buffer would mark an ended run live.
				if (this.relay.isActive(threadId)) this.relay.emit(threadId, event);
				return;
			} catch (e) {
				logger.warn(
					`Could not record a tree event on ${threadId}: ${(e as Error).message}`,
				);
				return;
			}
		}
	}

	/**
	 * Hands `said` to the thread's agent. A live run takes it at its next pause (`steer`:
	 * now); an ended one reopens only when `reopen` says so, else it is kept.
	 */
	async deliver(
		threadId: string,
		said: OutgoingMessage,
		opts: {
			steer?: boolean;
			reopen: boolean;
			messageId?: string;
			/** Every stored message this one carries, when it is more than `messageId`. */
			delivers?: string[];
		},
	): Promise<Delivery> {
		// A tree message keeps its own id, so the run's record of it names the message (#1101).
		const messageId = opts.messageId ?? randomUUID();
		let state: Awaited<ReturnType<DispatchService["sendMessage"]>>;
		try {
			state = await this.dispatch.sendMessage(
				threadId,
				said,
				opts.steer ? "now" : "queue",
				[],
				undefined,
				messageId,
			);
		} catch (e) {
			// Its line is full: tried again once some of it has gone.
			if (e instanceof FollowUpRefused) return { state: "later" };
			throw e;
		}
		if (state === "queued" || state === "sent")
			return { state: "delivered", messageId };
		if (state === "conflict") return { state: "later" };
		const row = await this.prisma.investigation.findUnique({
			where: { id: threadId },
			select: {
				status: true,
				settledAt: true,
				lastActivityAt: true,
				updatedAt: true,
			},
		});
		if (!row) return { state: "parked" };
		// A settled thread keeps the result in its record and is never reopened for it (#1024 surface F).
		if (isSettled(row)) return { state: "parked" };
		if (!isWorkflowTerminal(row.status)) return { state: "later" };
		if (!opts.reopen) return { state: "parked" };
		// A thread a provider stopped is not reopened: what reached it waits for the stop's resume (#1101).
		if (await this.inbox?.providerStop(threadId)) return { state: "parked" };
		try {
			const resumed = await this.dispatch.resumeInvestigation(
				threadId,
				said,
				"queue",
				"chat",
				[],
				{},
				undefined,
				opts.messageId ? { delivers: opts.delivers ?? [opts.messageId] } : {},
			);
			return resumed ? { state: "delivered", messageId } : { state: "later" };
		} catch (e) {
			if (e instanceof FollowUpRefused) {
				logger.info(`Could not reopen ${threadId} for the tree: ${e.message}`);
				return { state: "later", refused: true };
			}
			throw e;
		}
	}
}

/** True for Prisma's unique-constraint violation. */
export const isDuplicate = (e: unknown): boolean =>
	e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
