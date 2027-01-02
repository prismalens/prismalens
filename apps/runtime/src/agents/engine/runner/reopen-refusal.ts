// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReopenRefusalKind, RunFailure } from "@prismalens/wire";
import { classifyFailure, errorFacts } from "../run/provider-failure.js";
import { AcpRpcError } from "./acp-client.js";

/**
 * Why an agent did not reopen a stored session. Only `missing` may start a new
 * session; every other kind fails with its reason, so Resume or a follow-up asks
 * again rather than losing the conversation without a word (#1334 L3-04).
 */
export type ReopenRefusal = {
	kind: ReopenRefusalKind;
	/** The agent's own words, at most 200 characters. */
	said: string;
	failure?: RunFailure;
};

/** A request the agent never answered within its window. */
export class AcpTimeoutError extends Error {
	get _tag() {
		return "AcpTimeoutError" as const;
	}
}

/** A load or resume the agent refused for any reason but a missing session. */
/** A Stop while the session was still reopening: a cancellation, never a refusal. */
export class OpenStopped extends Error {
	get _tag() {
		return "OpenStopped" as const;
	}
}

export class ReopenRefused extends Error {
	constructor(readonly refusal: ReopenRefusal) {
		super(refusal.said);
	}
}

/** JSON-RPC codes the ACP adapters answer a reopen with. */
const RESOURCE_NOT_FOUND = -32002;
const INVALID_REQUEST = -32600;
const INVALID_PARAMS = -32602;
const AUTH_REQUIRED = -32000;
// OpenCode answers a missing session with invalid params, so only its words tell it apart.
const OPENCODE_MISSING = /session not found|does not belong to cwd/i;

/** The one classifier both Resume and a follow-up reach, through `AcpSession.open`. */
export function classifyReopenFailure(err: unknown): ReopenRefusal {
	const message = err instanceof Error ? err.message : String(err);
	// Whole: a cut here would split a secret before the conductor redacts the event (#1334).
	const said = message;
	if (err instanceof AcpTimeoutError) return { kind: "timeout", said };
	if (!(err instanceof AcpRpcError)) return { kind: "exit", said };
	const { code } = err;
	if (
		code === RESOURCE_NOT_FOUND ||
		(code === INVALID_PARAMS && OPENCODE_MISSING.test(message)) ||
		(code === INVALID_REQUEST && /archived/i.test(err.data ?? ""))
	)
		return { kind: "missing", said };
	const failure = classifyFailure(message, errorFacts(message, err.raw, code));
	if (failure?.mode === "key_rejected") return { kind: "auth", said, failure };
	if (code === AUTH_REQUIRED) return { kind: "auth", said };
	if (failure) return { kind: "provider", said, failure };
	return { kind: "unclassified", said };
}
