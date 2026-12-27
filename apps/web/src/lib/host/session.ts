// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, QueryClientContext } from "@tanstack/react-query";
import { useContext } from "react";
import { client, homeReads, orpc } from "@/lib/api/orpc-client";
import type { ReadCursor } from "@/lib/api/read-cursor";
import { saveErrors } from "@/lib/save-errors";
import { HOME_API } from "./device-key";
import type { HostApi } from "./host-api";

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

/** Either half names the host, so a caller passes the one it holds. */
export type AnyHost = HostSession | QueryClient;

const sessions = new WeakMap<QueryClient, HostSession>();

/** Home's API is the page's own, read on use so a test may stand in for either half. */
function homeSession(queryClient: QueryClient): HostSession {
	return {
		id: HOME,
		epoch: "",
		...HOME_API,
		queryClient,
		get client() {
			return client;
		},
		get orpc() {
			return orpc;
		},
		get reads() {
			return homeReads;
		},
		signal: new AbortController().signal,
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

/** Ties a paired host to its query client (`paired-hosts.ts`). */
export function claimClient(session: HostSession): void {
	sessions.set(session.queryClient, session);
}

export const hostSession = (at: AnyHost): HostSession =>
	at instanceof QueryClient ? hostOf(at) : at;

let alone: QueryClient | null = null;
/**
 * The host the surrounding `QueryClientProvider` shows. The app always has one; a part drawn
 * by itself, as in a test, is home's.
 */
export function useHost(): HostSession {
	const queryClient = useContext(QueryClientContext);
	if (queryClient) return hostOf(queryClient);
	alone ??= new QueryClient({ mutationCache: saveErrors() });
	return hostOf(alone);
}

/** State one host owns, made on first use and gone with the host's session. */
export function perHost<T>(
	make: (host: HostSession) => T,
): (host: AnyHost) => T {
	const held = new WeakMap<HostSession, T>();
	return (at) => {
		const host = hostSession(at);
		if (!held.has(host)) held.set(host, make(host));
		return held.get(host) as T;
	};
}
