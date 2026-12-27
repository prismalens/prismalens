// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ToolClientKind } from "@prismalens/contracts";
import { cleanName } from "./tool-clients.service.js";

/** The name PrismaLens has in an app's own settings. */
export const ENTRY = "prismalens-threads";
const TAKEN = new Set(["you", "prismalens"]);
/** An app may add that name to its own, where it tells the person nothing. */
const OWN_ENTRY = new RegExp(` \\(${ENTRY}\\)$`);

/** What an app may tell about itself when it registers; every other field is ours to set. */
export interface Registration {
	client_name: string;
	redirect_uris: string[];
	/** Said outright: left to its default, the library makes up a secret for the app and stores it. */
	token_endpoint_auth_method: "none";
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const RETURN_ADDRESSES_MAX = 10;

/** Plain `http` to this computer, with nothing that could make it read as another place. */
export function isReturnAddress(raw: unknown): raw is string {
	if (typeof raw !== "string" || raw.length > 500) return false;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return false;
	}
	return (
		url.protocol === "http:" &&
		LOOPBACK.has(url.hostname) &&
		!url.username &&
		!url.password &&
		!raw.includes("#") &&
		!raw.includes("\\")
	);
}

/** What an app may call itself: not the words PrismaLens uses for the person and for itself. */
function claimedName(raw: string): string {
	const name = cleanName(raw.replace(OWN_ENTRY, ""));
	return TAKEN.has(name.normalize("NFKC").toLowerCase()) ? cleanName("") : name;
}

/** Null: it named no address on this computer to return to. The others it named are left out. */
export function registrationOf(body: unknown): Registration | null {
	if (typeof body !== "object" || body === null) return null;
	const { client_name: name, redirect_uris: uris } = body as Record<
		string,
		unknown
	>;
	const kept = Array.isArray(uris) ? uris.filter(isReturnAddress) : [];
	if (kept.length === 0) return null;
	return {
		client_name: claimedName(typeof name === "string" ? name : ""),
		redirect_uris: [...new Set(kept)].slice(0, RETURN_ADDRESSES_MAX),
		token_endpoint_auth_method: "none",
	};
}

/** Which app it says it is: for its picture and setup text, never for a right. */
export function kindOf(name: string): ToolClientKind {
	if (/^claude code\b/i.test(name)) return "claude-code";
	if (/^codex\b/i.test(name)) return "codex";
	return "other";
}
