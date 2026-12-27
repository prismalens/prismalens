// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { desktopBridge } from "@/lib/desktop";
import { DEVICE_KEY_ITEM } from "./device-key-item";

/** The part of a host session its requests need (`session.ts`). */
export interface KeyedHost {
	base: string;
	key(name: string): string;
}

/** The server this page was loaded from. */
export const HOME_API: KeyedHost = { base: "/api", key: (name) => name };

/** Holds a key for this page's life where the browser refuses storage. */
const kept = new Map<string, string>();

export function deviceKey(host: KeyedHost): string | undefined {
	const item = host.key(DEVICE_KEY_ITEM);
	const fromDesktop =
		item === DEVICE_KEY_ITEM ? desktopBridge()?.deviceKey?.() : undefined;
	if (fromDesktop) return fromDesktop;
	try {
		return localStorage.getItem(item) ?? kept.get(item);
	} catch {
		return kept.get(item);
	}
}

export function storeDeviceKey(host: KeyedHost, key: string): void {
	const item = host.key(DEVICE_KEY_ITEM);
	kept.set(item, key);
	try {
		localStorage.setItem(item, key);
	} catch {
		// Storage off: the key lasts as long as this page.
	}
}

/**
 * Every request this page sends its host by hand or through the API client, with this device's
 * key. The `fetch` starts before this returns, so a page that is leaving can call it.
 */
export function hostFetch(
	host: KeyedHost,
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const headers = new Headers(
		init?.headers ?? (input instanceof Request ? input.headers : undefined),
	);
	const key = deviceKey(host);
	if (key) headers.set(DEVICE_KEY_HEADER, key);
	return fetch(input, { ...init, headers, credentials: "include" });
}
