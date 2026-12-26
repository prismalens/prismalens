// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ASK_REFUSAL,
	type AskRefusalReason,
	type PendingAsk,
} from "@prismalens/contracts";

export interface AskRefusal {
	reason: AskRefusalReason;
	/** Who can answer, then why this device cannot: the API's own refusal sentence. */
	text: string;
}

/**
 * Why this device may not answer an ask, and who can; null when it may. Mirrors the
 * API's refusals: a secret and a tool's ask take the host only.
 */
export function askRefusal(
	ask: Pick<PendingAsk, "kind" | "requiresHost">,
	onHost: boolean,
): AskRefusal | null {
	if (onHost || !(ask.requiresHost || ask.kind === "secret"))
		return null;
	const reason: AskRefusalReason =
		ask.kind === "secret" ? "secret" : "toolAsk";
	return { reason, text: ASK_REFUSAL[reason] };
}
