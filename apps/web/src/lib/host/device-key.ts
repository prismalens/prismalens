// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { DEVICE_KEY_HEADER, DEVICE_KEY_REASON } from "@prismalens/wire";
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

const asking = new Map<string, Promise<string | undefined>>();

/** A device paired by an older version gets its key here, once; undefined when the host gives none. */
function askDeviceKey(host: KeyedHost): Promise<string | undefined> {
	const url = `${host.base}/pairing/key`;
	const ask = async () => {
		const res = await fetch(url, { method: "POST", credentials: "include" });
		if (!res.ok) return undefined;
		const { deviceKey: key } = (await res.json()) as { deviceKey: string };
		storeDeviceKey(host, key);
		return key;
	};
	const running =
		asking.get(url) ??
		ask()
			.catch(() => undefined)
			.finally(() => asking.delete(url));
	asking.set(url, running);
	return running;
}

async function wantsKey(res: Response): Promise<boolean> {
	if (res.status !== 403) return false;
	const body = (await res
		.clone()
		.json()
		.catch(() => null)) as { data?: { reason?: unknown } } | null;
	return body?.data?.reason === DEVICE_KEY_REASON;
}

/**
 * Every request this page sends its host by hand or through the API client, with this device's
 * key. The first `fetch` starts before anything is awaited, so a page that is leaving can call it.
 */
export async function hostFetch(
	host: KeyedHost,
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const send = (to: RequestInfo | URL, key: string | undefined) => {
		const headers = new Headers(
			init?.headers ?? (to instanceof Request ? to.headers : undefined),
		);
		if (key) headers.set(DEVICE_KEY_HEADER, key);
		return fetch(to, { ...init, headers, credentials: "include" });
	};
	const key = deviceKey(host);
	const again = !key && input instanceof Request ? input.clone() : input;
	const res = await send(input, key);
	if (key || !(await wantsKey(res))) return res;
	const given = await askDeviceKey(host);
	return given ? send(again, given) : res;
}
