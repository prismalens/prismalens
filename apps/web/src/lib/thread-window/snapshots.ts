// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createStore, del, delMany, get, keys, set } from "idb-keyval";
import { HOME, type HostSession } from "@/lib/host/session";
import type { WindowSnapshot } from "./window-store";

let snapshots: ReturnType<typeof createStore> | null = null;
function snapshotStore() {
	if (typeof indexedDB === "undefined") return null;
	snapshots ??= createStore("prismalens-thread-window", "snapshots");
	return snapshots;
}

const pairing = (host: HostSession) => `@${host.id}#${host.epoch}`;
/** A paired host's copy also names its pairing: one read under an old pairing is never shown. */
const keyOf = (host: HostSession, id: string) =>
	host.id === HOME ? id : `${id}${pairing(host)}`;

export async function readSnapshot(
	host: HostSession,
	id: string,
): Promise<WindowSnapshot | null> {
	try {
		const store = snapshotStore();
		return store
			? ((await get<WindowSnapshot>(keyOf(host, id), store)) ?? null)
			: null;
	} catch {
		return null;
	}
}

export function writeSnapshot(
	host: HostSession,
	id: string,
	s: WindowSnapshot | null,
): void {
	if (host.signal.aborted) return;
	try {
		const store = snapshotStore();
		if (!store) return;
		const key = keyOf(host, id);
		void (s ? set(key, s, store) : del(key, store)).catch(() => {});
	} catch {
		// Private mode or blocked storage: the window simply opens from the server.
	}
}

/** Forgets every thread copy a closed pairing left in this browser. */
export async function dropHostSnapshots(host: HostSession): Promise<void> {
	try {
		const store = snapshotStore();
		if (!store) return;
		const part = pairing(host);
		const all = await keys<string>(store);
		await delMany(
			all.filter((k) => k.endsWith(part)),
			store,
		);
	} catch {
		// Storage refused: nothing was kept.
	}
}
