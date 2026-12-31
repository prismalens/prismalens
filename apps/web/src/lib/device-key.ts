// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { desktopBridge } from "@/lib/desktop";
import { DEVICE_KEY_HEADER, DEVICE_KEY_ITEM } from "./device-key-item";

/** Holds the key for this page's life where the browser refuses storage. */
let kept: string | undefined;

export function deviceKey(): string | undefined {
	const fromDesktop = desktopBridge()?.deviceKey?.();
	if (fromDesktop) return fromDesktop;
	try {
		return localStorage.getItem(DEVICE_KEY_ITEM) ?? kept;
	} catch {
		return kept;
	}
}

export function storeDeviceKey(key: string): void {
	kept = key;
	try {
		localStorage.setItem(DEVICE_KEY_ITEM, key);
	} catch {
		// Storage off: the key lasts as long as this page.
	}
}

/**
 * Every request this page sends its server by hand or through the API client, with this device's
 * key. The `fetch` starts before this returns, so a page that is leaving can call it.
 */
export function hostFetch(
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const headers = new Headers(
		init?.headers ?? (input instanceof Request ? input.headers : undefined),
	);
	const key = deviceKey();
	if (key) headers.set(DEVICE_KEY_HEADER, key);
	return fetch(input, { ...init, headers, credentials: "include" });
}
