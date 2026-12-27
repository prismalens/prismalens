// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AccountStop,
	HARNESS_REGISTRY,
	type HarnessId,
	hostAccountKey,
} from "@prismalens/wire/config/harness";
import type { KeptStop } from "./harness-models.service.js";

/** Which of a harness's variables have a value of their own saved in Settings. */
type SavedNames = Partial<Record<HarnessId, readonly string[]>>;

/** The host env key `id`'s own login bills for `provider`, unless Settings holds its own value for it. */
export function hostKeyOf(
	id: HarnessId,
	provider: string | null,
	saved: SavedNames,
): string | null {
	const name = hostAccountKey(id, provider, process.env);
	return name && !saved[id]?.includes(name) ? name : null;
}

/** `stop`, kept for `owner`, as `id`'s own login meets it on a host key both bill; null when it does not. */
export function sharedStop(
	id: HarnessId,
	owner: string,
	stop: KeptStop,
	saved: SavedNames,
): AccountStop | null {
	if (!stop.hostKey) return null;
	const provider =
		stop.provider ?? HARNESS_REGISTRY[owner as HarnessId]?.vendor ?? null;
	if (hostKeyOf(id, provider, saved) !== stop.hostKey) return null;
	// Named as this agent names the same account.
	return {
		provider: HARNESS_REGISTRY[id].providerAuth ? provider : null,
		mode: stop.mode,
	};
}

/** The accounts that stopped login `key` of `id`: its own, and on the external login those it shares. */
export function accountStopsOf(
	kept: Iterable<readonly [string, readonly KeptStop[]]>,
	id: HarnessId,
	key: string,
	saved: SavedNames,
): AccountStop[] {
	const found = new Map<string | null, AccountStop>();
	for (const [owner, stops] of kept)
		for (const s of stops) {
			const stop =
				owner === key
					? { provider: s.provider, mode: s.mode }
					: key === id
						? sharedStop(id, owner, s, saved)
						: null;
			if (stop) found.set(stop.provider, stop);
		}
	return [...found.values()];
}
