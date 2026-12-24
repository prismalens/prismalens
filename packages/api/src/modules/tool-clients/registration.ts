// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cleanName } from "./tool-clients.service.js";

/** The name PrismaLens has in an app's own settings. */
export const ENTRY = "prismalens-threads";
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
		client_name: cleanName(
			(typeof name === "string" ? name : "").replace(OWN_ENTRY, ""),
		),
		redirect_uris: [...new Set(kept)].slice(0, RETURN_ADDRESSES_MAX),
		token_endpoint_auth_method: "none",
	};
}

/** Which app it says it is: for its picture and setup text, never for a right. */
export function kindOf(name: string): "claude-code" | "codex" | "other" {
	if (/^claude code\b/i.test(name)) return "claude-code";
	if (/^codex\b/i.test(name)) return "codex";
	return "other";
}
