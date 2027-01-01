// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { OutgoingMessage, QueuePort } from "../../agents/engine/index.js";

type Sent = Pick<OutgoingMessage, "origin"> &
	Partial<Pick<OutgoingMessage, "parts">>;
const fromPerson = (m: Sent) =>
	m.origin.kind === "person" ||
	!!m.parts?.some((p) => p.origin.kind === "person");

/**
 * Whether a person's message is in the turn that runs now. `queue` is the port to give the engine:
 * each message it hands out is a turn of its own.
 */
export function turnSender(
	opening: Sent,
	queue?: QueuePort,
): {
	person: () => boolean;
	queue: QueuePort | undefined;
} {
	let person = fromPerson(opening);
	return {
		person: () => person,
		queue: queue && {
			...queue,
			claim: async () => {
				const line = await queue.claim();
				if (line) person = fromPerson(line);
				return line;
			},
		},
	};
}
