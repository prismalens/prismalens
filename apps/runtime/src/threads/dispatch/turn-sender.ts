// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	OutgoingMessage,
	QueuePort,
	SteerPort,
} from "../../agents/engine/index.js";

type Sent = Pick<OutgoingMessage, "origin"> &
	Partial<Pick<OutgoingMessage, "parts">>;
const fromPerson = (m: Sent) =>
	m.origin.kind === "person" ||
	!!m.parts?.some((p) => p.origin.kind === "person");

/**
 * Whether a person's message is in the turn that runs now. `steer` is the port to give the engine:
 * it takes one waiting message a turn, or, for a Send now, every waiting one with it. `queue`
 * likewise: each message it hands out is a turn of its own.
 */
export function turnSender(
	opening: Sent,
	port: SteerPort | undefined,
	queue?: QueuePort,
): {
	person: () => boolean;
	steer: SteerPort | undefined;
	queue: QueuePort | undefined;
} {
	let person = fromPerson(opening);
	const sentNow: boolean[] = [];
	let joined = false;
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
		steer: port && {
			...port,
			next: () => {
				const line = port.next();
				if (!sentNow.length) {
					if (line) person = fromPerson(line);
				} else if (line) joined ||= fromPerson(line);
				else {
					person = sentNow.shift() === true || joined;
					joined = false;
				}
				return line;
			},
			onNow: (deliver) =>
				port.onNow((line) => {
					sentNow.push(fromPerson(line));
					deliver(line);
				}),
		},
	};
}
