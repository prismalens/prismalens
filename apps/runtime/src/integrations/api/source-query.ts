// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { gitErrorSentence } from "../../agents/harness/git-failure.js";
import { OffOriginError } from "./source-request.js";

/** Why a request failed, without upstream text that may echo a credential. */
export function failureReason(e: unknown): string {
	if (e instanceof OffOriginError)
		return "the request would leave the source's origin; PrismaLens does not send your credential there";
	if (
		e instanceof Error &&
		(e.name === "TimeoutError" || e.name === "AbortError")
	)
		return "the source did not answer in time";
	return "could not connect to the source";
}

const UNSHOWN_ADDRESS = "an address PrismaLens cannot show";

const parseUrl = (text: string): URL | null => {
	try {
		const u = new URL(text);
		return u.host ? u : null;
	} catch {
		return null;
	}
};

/** Fail closed: an address that does not parse is never echoed (#848). */
export function redactAddress(text: string): string {
	const trimmed = text.trim();
	const u = parseUrl(trimmed);
	if (!u) return UNSHOWN_ADDRESS;
	const bare = u.pathname === "/" && !/\/[?#]|\/$/.test(trimmed);
	u.username = u.password = u.search = u.hash = "";
	return bare ? u.href.replace(/\/$/, "") : u.href;
}

/** A stored error is a code, never text: only this shape is rendered, so older rows cannot carry a credential through (#848). */
export interface ErrorMarker {
	kind: string;
	status?: number;
}

export const errorMarker = (kind: string, status?: number): string =>
	JSON.stringify({ pl: 1, kind, ...(status === undefined ? {} : { status }) });

export function parseMarker(
	stored: string | null | undefined,
): ErrorMarker | null {
	if (!stored) return null;
	try {
		const v = JSON.parse(stored) as Record<string, unknown> | null;
		if (!v || typeof v !== "object" || v.pl !== 1) return null;
		if (typeof v.kind !== "string" || !/^[a-z-]{1,24}$/.test(v.kind))
			return null;
		if (v.status === undefined) return { kind: v.kind };
		const s = v.status;
		return typeof s === "number" && Number.isInteger(s) && s >= 100 && s <= 599
			? { kind: v.kind, status: s }
			: null;
	} catch {
		return null;
	}
}

/** A stored git failure as shown: the sentence for its code, or a fixed one for anything that is not a code (#848). */
export function shownError(
	stored: string | null | undefined,
	git: { host: string | null; label: string },
): string | null {
	if (!stored) return null;
	return gitErrorSentence(parseMarker(stored)?.kind, git) ?? "the check failed";
}
