// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { QueuedCtx } from "./message.actions";

/** A waiting message's context: `claimable` once it has a server id, `pending` while a change is in flight; `up` and `down` absent where it can't go further. */
export function queuedCtx(q: {
	claimable: boolean;
	pending: boolean;
	sendable: boolean;
	stranded: boolean;
	beingEdited: boolean;
	movable: boolean;
	up?: () => void;
	down?: () => void;
	sendNow: () => void;
	edit: () => void;
	withdraw: () => void;
}): QueuedCtx {
	const {
		claimable,
		pending,
		sendable,
		stranded,
		beingEdited,
		movable,
		up,
		down,
		...act
	} = q;
	return {
		...act,
		up: () => up?.(),
		down: () => down?.(),
		facts: {
			is: {
				claimable,
				pending,
				sendable,
				stranded,
				beingEdited,
				movable,
				first: !up,
				last: !down,
			},
		},
	};
}
