// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import type { APIRequestContext, Page } from "@playwright/test";
import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { DEVICE_KEY_ITEM } from "../src/lib/host/device-key-item";

interface StorageState {
	origins: { localStorage: { name: string; value: string }[] }[];
}

/** The device key a paired browser's saved state holds. */
export function keyInState(path: string): string {
	const { origins } = JSON.parse(readFileSync(path, "utf8")) as StorageState;
	const key = origins
		.flatMap((o) => o.localStorage)
		.find((item) => item.name === DEVICE_KEY_ITEM)?.value;
	if (!key) throw new Error(`${path} holds no device key`);
	return key;
}

/** The device key a page that just paired keeps. */
export async function keyOfPage(page: Page): Promise<string> {
	const key = await page.evaluate(
		(item) => localStorage.getItem(item),
		DEVICE_KEY_ITEM,
	);
	if (!key) throw new Error(`${page.url()} keeps no device key`);
	return key;
}

/**
 * A test's own API calls share the browser's cookies but not its storage, so they are given the
 * key here. The page's requests are left alone: a journey fails when the app forgets the key.
 */
export function sendKey(request: APIRequestContext, key: string): void {
	for (const method of ["fetch", "post", "put", "patch", "delete"] as const) {
		const own = request[method].bind(request) as (
			url: string,
			options?: { headers?: Record<string, string> },
		) => ReturnType<APIRequestContext["fetch"]>;
		Object.assign(request, {
			[method]: (url: string, options?: { headers?: Record<string, string> }) =>
				own(url, {
					...options,
					headers: { [DEVICE_KEY_HEADER]: key, ...options?.headers },
				}),
		});
	}
}
