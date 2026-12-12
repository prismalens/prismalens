// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Whether a staged update may install as the app quits (FAST060 §2.1, the pre-L9 guard): only when
 * the owned backend says no turn is running. Asked once per quit; the answer outlives the backend.
 */

export type QuitDecision = "idle" | "busy";

export const QUIT_CHECK_TIMEOUT_MS = 2_000;

export interface QuitGuard {
	/** The stored answer, or null before the first ask has settled. */
	readonly decision: QuitDecision | null;
	/** Asks on the first call and reuses that answer after; a timeout or an error is `busy`. */
	ask(): Promise<QuitDecision>;
}

export function createQuitGuard(
	check: () => Promise<QuitDecision>,
	timeoutMs = QUIT_CHECK_TIMEOUT_MS,
): QuitGuard {
	let decision: QuitDecision | null = null;
	let asking: Promise<QuitDecision> | null = null;
	return {
		get decision() {
			return decision;
		},
		ask() {
			asking ??= new Promise<QuitDecision>((resolve) => {
				const timer = setTimeout(() => resolve("busy"), timeoutMs);
				check().then(
					(answer) => {
						clearTimeout(timer);
						resolve(answer === "idle" ? "idle" : "busy");
					},
					() => {
						clearTimeout(timer);
						resolve("busy");
					},
				);
			}).then((answer) => {
				decision = answer;
				return answer;
			});
			return asking;
		},
	};
}

/** The decision for a `before-quit` with no live owned backend: the stored one, else `idle` only when nothing is owned. */
export function settledDecision(
	guard: QuitGuard,
	owned: boolean,
): QuitDecision {
	return guard.decision ?? (owned ? "busy" : "idle");
}

/** `POST /api/settings/update/quit-check` with the owner's token. */
export async function askBackend(
	baseUrl: string,
	token: string,
	fetchImpl: typeof fetch = fetch,
): Promise<QuitDecision> {
	const res = await fetchImpl(`${baseUrl}/api/settings/update/quit-check`, {
		method: "POST",
		headers: { authorization: `Bearer ${token}` },
	});
	if (!res.ok) throw new Error(`quit-check answered ${res.status}`);
	const body = (await res.json()) as { decision?: unknown };
	return body.decision === "idle" ? "idle" : "busy";
}
