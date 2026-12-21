// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The runs this process holds until each one's terminal write; DispatchService provides it (#1372). */
export const RUNS_IN_FLIGHT = Symbol("RUNS_IN_FLIGHT");

export interface RunsInFlight {
	runsInFlight(): number;
	/** Resolves when this thread's running turn ends, a question to the person included; null with none running. */
	turn(threadId: string): Promise<void> | null;
	/** Called with the thread each time a turn starts. */
	onTurn(listener: (threadId: string) => void): void;
}
