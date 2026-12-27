// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createReadCursor } from "@/lib/api/read-cursor";
import { createHostApi } from "./host-api";
import { createHostQueryClient } from "./query-client";
import {
	claimClient,
	HOME,
	type HostAddress,
	type HostSession,
} from "./session";

const open = new Map<string, { session: HostSession; end: AbortController }>();

/** Opens a host other than home, or returns its open session; a new pairing replaces the old one. */
export function openHost(at: HostAddress): HostSession {
	if (at.id === HOME) throw new Error("home is not a paired host");
	const was = open.get(at.id)?.session;
	if (was && was.epoch === at.epoch && was.base === at.base) return was;
	closeHost(at.id);
	const end = new AbortController();
	const reads = createReadCursor();
	const key = (name: string) => `${name}@${at.id}`;
	const session: HostSession = {
		...at,
		...createHostApi({ base: at.base, key, reads, signal: end.signal }),
		queryClient: createHostQueryClient(),
		reads,
		signal: end.signal,
		key,
	};
	claimClient(session);
	open.set(at.id, { session, end });
	return session;
}

/**
 * Revoked, removed or paired again: its calls and stream end, and what it said leaves this
 * browser. Drafts stay, since they are the person's own words and may be sent once it is back.
 */
export function closeHost(id: string): void {
	const was = open.get(id);
	if (!was) return;
	open.delete(id);
	was.end.abort();
	was.session.queryClient.clear();
	void import("@/lib/thread-window/snapshots").then((m) =>
		m.dropHostSnapshots(was.session),
	);
}
