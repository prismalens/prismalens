// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AuthenticatedRequestFn } from "@prismalens/integrations";

/** A request or redirect would carry the credential off the origin it was saved for (#848). */
export class OffOriginError extends Error {
	constructor(origin: string, redirect = true) {
		super(
			redirect
				? `the source redirected away from ${origin}; not followed`
				: `the request leaves ${origin}; not sent`,
		);
	}
}

/** The source answered with one redirect more than the caller follows. */
export class TooManyRedirects extends Error {
	constructor() {
		super("too many redirects");
	}
}

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:/i;

/** How a request signs in. */
export type SourceCredential =
	| { kind: "none" }
	| { kind: "bearer"; token: string }
	| { kind: "header"; name: string; value: string };

export interface SourceRequestOptions {
	timeoutMs?: number;
	/** Stop reading the body past this many bytes; the response then carries `x-prismalens-truncated`. */
	maxBytes?: number;
	maxRedirects?: number;
	fetchImpl?: typeof fetch;
}

export const TRUNCATED_HEADER = "x-prismalens-truncated";

function credentialHeaders(c: SourceCredential): Record<string, string> {
	switch (c.kind) {
		case "bearer":
			return { Authorization: `Bearer ${c.token}` };
		case "header":
			return { [c.name]: c.value };
		default:
			return {};
	}
}

/** Each secret, and its JSON-escaped form, so a secret with a quote or newline is caught in JSON too (#848). */
export function scrubSecrets(text: string, secrets: string[]): string {
	const forms = new Set<string>();
	for (const s of secrets) {
		if (s.length < 4) continue;
		forms.add(s);
		forms.add(JSON.stringify(s).slice(1, -1));
	}
	let out = text;
	for (const form of [...forms].sort((a, b) => b.length - a.length))
		out = out.split(form).join("[redacted]");
	return out;
}

/**
 * The request function for a host with a credential: the credential goes only to
 * `baseUrl`'s origin, and a redirect is followed only within it.
 */
export function sourceRequestFn(
	baseUrl: string,
	credential: SourceCredential,
	opts: SourceRequestOptions = {},
): AuthenticatedRequestFn {
	const origin = new URL(baseUrl).origin;
	const maxRedirects = opts.maxRedirects ?? 3;
	return async (method, path, options) => {
		const timeout = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
		const signal = options?.signal
			? AbortSignal.any([timeout, options.signal])
			: timeout;
		if (ABSOLUTE_URL.test(path) || path.startsWith("//"))
			throw new OffOriginError(origin, false);
		const headers = { ...options?.headers, ...credentialHeaders(credential) };
		// Relative to the base path, so a reverse-proxy prefix (http://host/prometheus) survives.
		let url = new URL(path.replace(/^\/+/, ""), baseUrl.replace(/\/?$/, "/"));
		if (url.origin !== origin) throw new OffOriginError(origin, false);
		for (let hop = 0; ; hop++) {
			const res = await (opts.fetchImpl ?? fetch)(url.href, {
				method,
				headers,
				body: options?.body,
				signal,
				redirect: "manual",
			});
			const location =
				res.status >= 300 && res.status < 400 && res.headers.get("location");
			if (!location) return opts.maxBytes ? capped(res, opts.maxBytes) : res;
			await res.body?.cancel();
			const next = new URL(location, url);
			if (next.origin !== origin) throw new OffOriginError(origin);
			if (hop >= maxRedirects) throw new TooManyRedirects();
			url = next;
		}
	};
}

async function capped(res: Response, maxBytes: number): Promise<Response> {
	if (!res.body) return res;
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	let truncated = false;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (size + value.length > maxBytes) {
			chunks.push(value.subarray(0, maxBytes - size));
			truncated = true;
			await reader.cancel();
			break;
		}
		chunks.push(value);
		size += value.length;
	}
	const headers = new Headers(res.headers);
	if (truncated) headers.set(TRUNCATED_HEADER, "1");
	return new Response(Buffer.concat(chunks), {
		status: res.status,
		statusText: res.statusText,
		headers,
	});
}
