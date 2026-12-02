// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * This device's record that it left first run, one per workspace (#1239 (e)). The server's flag
 * is the truth; this keeps a save that failed from asking again, across the desktop's windows.
 */
const LEFT = "prismalens.firstRun.left.";
const DEADLINE_MS = 3_000;

/** Settles within the deadline: a stalled backend never holds first run's way out. */
export const withDeadline = <T>(p: Promise<T>, fallback: T): Promise<T> =>
	Promise.race([
		p.catch(() => fallback),
		new Promise<T>((r) => setTimeout(() => r(fallback), DEADLINE_MS)),
	]);

/** The workspace's instance id, so each workspace on the same address keeps its own record. */
async function instanceId(): Promise<string | null> {
	const read = async () => {
		const res = await fetch("/api/instance");
		const body = res.ok ? ((await res.json()) as { instanceId?: unknown }) : {};
		return typeof body.instanceId === "string" ? body.instanceId : null;
	};
	return withDeadline(read(), null);
}

export async function markLeftFirstRun(): Promise<void> {
	const id = await instanceId();
	try {
		if (id) localStorage.setItem(LEFT + id, "1");
	} catch {}
}

export async function leftFirstRun(): Promise<boolean> {
	const id = await instanceId();
	try {
		return !!id && localStorage.getItem(LEFT + id) === "1";
	} catch {
		return false;
	}
}

/** Where first run returns to: an in-app path, never back to itself or to pairing. */
export function firstRunNext(next: unknown): string | null {
	if (
		typeof next !== "string" ||
		!next.startsWith("/") ||
		next.startsWith("//")
	)
		return null;
	return /^\/(welcome|pair)(?:[/?#]|$)/.test(next) ? null : next;
}
