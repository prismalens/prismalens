// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { OutgoingMessage, SteerPort } from "@prismalens/engine";

type Sent = Pick<OutgoingMessage, "origin"> &
	Partial<Pick<OutgoingMessage, "parts">>;
const fromPerson = (m: Sent) =>
	m.origin.kind === "person" ||
	!!m.parts?.some((p) => p.origin.kind === "person");

/**
 * Whether a person's message is in the turn that runs now. `steer` is the port to give the engine:
 * it takes one waiting message a turn, or, for a Send now, every waiting one with it.
 */
export function turnSender(
	opening: Sent,
	port: SteerPort | undefined,
): { person: () => boolean; steer: SteerPort | undefined } {
	let person = fromPerson(opening);
	const sentNow: boolean[] = [];
	let joined = false;
	return {
		person: () => person,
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
