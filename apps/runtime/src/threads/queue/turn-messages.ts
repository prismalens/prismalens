// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { isBlockedMode, isRetryMode, type RunFailure } from "@prismalens/wire";

/** An attempt with this end is still open: the limit's resume sends its message again. */
export const LIMIT_CUT = "usage_limit";

/** The provider stops a limit wake resumes: only their message goes again by itself. */
const resumesLater = (failure: RunFailure | undefined): boolean =>
	!!failure &&
	(failure.mode === "usage_limit" ||
		isRetryMode(failure.mode) ||
		isBlockedMode(failure.mode));

export type TurnMessages =
	/** Nothing is written: the next start finds the attempt open and decides, or no turn carried them. */
	| { to: "leave" }
	/** The prompt never went: these wait in line again. */
	| { to: "give_back"; ids: string[] }
	/** The turn's attempts close with this cause. */
	| { to: "close"; cause: "done" | "stopped" | "failed" | typeof LIMIT_CUT };

/** What becomes of the messages a turn carried once it has ended. */
export function turnMessages(t: {
	ids: string[];
	/** This run began to write the prompt. */
	sent: boolean;
	outcome: "done" | "stopped" | "failed";
	failure?: RunFailure;
	/** PrismaLens is closing. */
	shuttingDown: boolean;
	/** A cut message this run sends again: the agent may have read it, so it stays cut. */
	again: string | null;
	/** A turn of this run has started. */
	inTurn: boolean;
}): TurnMessages {
	if (t.shuttingDown) return { to: "leave" };
	if (!t.sent)
		return { to: "give_back", ids: t.ids.filter((id) => id !== t.again) };
	if (!t.inTurn) return { to: "leave" };
	return {
		to: "close",
		cause: resumesLater(t.failure) ? LIMIT_CUT : t.outcome,
	};
}
