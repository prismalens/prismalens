// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * First run's small window (#1239 (e)): the app's /welcome screen alone, before the main window.
 * Leaving /welcome hands its destination to the main window; closing it is Skip.
 */
export const WELCOME_PATH = "/welcome";
export const WELCOME_SIZE = { width: 560, height: 640 } as const;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The main window's path once the small window navigates off /welcome; null while it stays. */
export function leftWelcome(url: string, base: string): string | null {
	let at: URL;
	try {
		at = new URL(url);
	} catch {
		return null;
	}
	if (at.origin !== new URL(base).origin) return null;
	if (at.pathname === WELCOME_PATH || at.pathname.startsWith("/pair"))
		return null;
	return `${at.pathname}${at.search}`;
}

/** The host-only routes check the page's origin; a native request names it itself. */
const post = (fetch: Fetch, url: string, body: unknown) =>
	fetch(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: new URL(url).origin,
		},
		body: JSON.stringify(body),
		credentials: "include",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
const TIMEOUT_MS = 5_000;

/** Whether this workspace still owes its first run; any failure opens the app instead. */
export async function firstRunPending(
	fetch: Fetch,
	base: string,
): Promise<boolean> {
	try {
		const res = await post(fetch, `${base}/api/projects/import/available`, {});
		if (!res.ok) return false;
		const got = (await res.json()) as {
			available?: unknown;
			dismissed?: unknown;
		};
		return got.available === true && got.dismissed === false;
	} catch {
		return false;
	}
}

/** Closing the small window counts as Skip, so it never opens again; false when not saved. */
export async function skipFirstRun(
	fetch: Fetch,
	base: string,
): Promise<boolean> {
	try {
		const res = await post(fetch, `${base}/api/projects/import/dismiss`, {
			dismissed: true,
		});
		return res.ok;
	} catch {
		return false;
	}
}
