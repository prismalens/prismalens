// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { MessageCtx, QueuedDoes, UnsureDoes } from "./message.actions";

type States = NonNullable<MessageCtx["facts"]["is"]>;

/** A waiting message's context: `claimable` once it has a server id, `pending` while a change is in flight. */
export const queuedCtx = (is: States, does: QueuedDoes): MessageCtx => ({
	text: "",
	queued: does,
	facts: { is },
});

/** The context of a message the agent may not have read. */
export const unsureCtx = (
	is: Pick<States, "pending" | "kept">,
	does: UnsureDoes,
): MessageCtx => ({ text: "", unsure: does, facts: { is } });
