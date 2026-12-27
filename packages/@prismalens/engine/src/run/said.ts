// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PermissionRequest } from "./permission.js";
import { scrub } from "./redact.js";

/** The agent's own account of the call, when it gave one beside the command. */
export function saidOfCall(
	call: PermissionRequest["toolCall"],
	secrets: readonly string[] = [],
): string | null {
	const raw =
		call?.rawInput && typeof call.rawInput === "object"
			? (call.rawInput as Record<string, unknown>)
			: {};
	const command = raw.command ?? raw.cmd;
	const line = typeof command === "string" ? command.trim() : null;
	for (const v of [raw.description, raw.justification, raw.reason]) {
		const text = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
		// Scrubbed before the cut, which would leave part of a secret unrecognised.
		if (text && text !== line) return scrub(text, secrets).slice(0, 500);
	}
	return null;
}
