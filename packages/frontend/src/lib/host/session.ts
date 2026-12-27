// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	QueryClient,
	type QueryClientConfig,
	useQueryClient,
} from "@tanstack/react-query";
import { client, homeReads, orpc } from "@/lib/api/orpc-client";
import type { ReadCursor } from "@/lib/api/read-cursor";
import { createHostApi, type HostApi } from "./host-api";

/** The server this page was loaded from. */
export const HOME = "home";

export interface HostAddress {
	/** The host's own stable id, or `HOME`. */
	id: string;
	/** Changes when the host is paired again: nothing read under the old pairing carries over. */
	epoch: string;
	/** Its API root on this origin. */
	base: string;
}

/**
 * Everything the page holds about one host. The query client is its identity: ids repeat
 * across hosts, so state keyed by a thread or project id lives in `perHost`, never beside it.
 */
export interface HostSession extends HostAddress {
	readonly queryClient: QueryClient;
	readonly client: HostApi["client"];
	readonly orpc: HostApi["orpc"];
	readonly reads: ReadCursor;
	/** Aborts when the host is revoked, removed or paired again. */
	readonly signal: AbortSignal;
	/** A browser storage key for this host; home keeps the plain name installed browsers hold. */
	key(name: string): string;
}

const sessions = new WeakMap<QueryClient, HostSession>();
const open = new Map<string, { session: HostSession; end: AbortController }>();

/** Home's API is the page's own, read on use so a test may stand in for either half. */
function homeSession(queryClient: QueryClient): HostSession {
	return {
		id: HOME,
		epoch: "",
		base: "/api",
		queryClient,
		get client() {
			return client;
		},
		get orpc() {
			return orpc;
		},
		reads: homeReads,
		signal: new AbortController().signal,
		key: (name) => name,
	};
}

/** The host a query client belongs to. A client no other host claimed is the page's own server. */
export function hostOf(queryClient: QueryClient): HostSession {
	let session = sessions.get(queryClient);
	if (!session) {
		session = homeSession(queryClient);
		sessions.set(queryClient, session);
	}
	return session;
}

/** The host the surrounding `QueryClientProvider` shows. */
export const useHost = (): HostSession => hostOf(useQueryClient());

/** Opens a host other than home, or returns its open session; a new pairing replaces the old one. */
export function openHost(
	at: HostAddress,
	config: QueryClientConfig,
	createReads: () => ReadCursor,
): HostSession {
	if (at.id === HOME) throw new Error("home is not opened as a paired host");
	const was = open.get(at.id)?.session;
	if (was && was.epoch === at.epoch && was.base === at.base) return was;
	closeHost(at.id);
	const end = new AbortController();
	const reads = createReads();
	const queryClient = new QueryClient(config);
	const session: HostSession = {
		...at,
		...createHostApi({ base: at.base, reads, signal: end.signal }),
		queryClient,
		reads,
		signal: end.signal,
		key: (name) => `${name}@${at.id}`,
	};
	sessions.set(queryClient, session);
	open.set(at.id, { session, end });
	return session;
}

/** Revoked, removed or paired again: its calls and stream end, and nothing it said stays in memory. */
export function closeHost(id: string): void {
	const was = open.get(id);
	if (!was) return;
	open.delete(id);
	was.end.abort();
	was.session.queryClient.clear();
}

/** State one host owns, made on first use and gone with the host's session. */
export function perHost<T>(
	make: (host: HostSession) => T,
): (host: HostSession | QueryClient) => T {
	const held = new WeakMap<HostSession, T>();
	return (at) => {
		const host = at instanceof QueryClient ? hostOf(at) : at;
		if (!held.has(host)) held.set(host, make(host));
		return held.get(host) as T;
	};
}
