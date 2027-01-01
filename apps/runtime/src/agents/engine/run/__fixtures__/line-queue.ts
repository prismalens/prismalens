// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { QueuePort, QueueTurnEnd, SteerLine } from "../run-thread.js";

/** A thread's queue held in memory; `sendNow` puts a message first and ends the turn that runs. */
export function lineQueue(lines: SteerLine[] = []) {
	let interrupt: (turnId: number) => boolean = () => false;
	let turn: number | null = null;
	const ends: [id: string, outcome: QueueTurnEnd["outcome"], sent: boolean][] =
		[];
	const port: QueuePort = {
		claim: async () => lines.shift() ?? null,
		started: async (_ids, turnId) => {
			turn = turnId;
		},
		ended: async (ids, end) => {
			for (const id of ids) ends.push([id, end.outcome, end.sent]);
		},
		onInterrupt: (stop) => {
			interrupt = stop;
			return () => {};
		},
	};
	return {
		port,
		ends,
		add: (line: SteerLine) => void lines.push(line),
		sendNow: (line: SteerLine) => {
			lines.unshift({ ...line, now: true });
			return turn !== null && interrupt(turn);
		},
	};
}
