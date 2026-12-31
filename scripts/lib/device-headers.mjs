// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The headers a device signs in with, from the answer that paired it; null when it paired none.
 * A version from before device keys gives no key and asks for none.
 * @param {Response} res the answer of `POST /api/pairing/redeem`
 * @returns {Promise<({ cookie: string } & Record<string, string>) | null>}
 */
export async function deviceHeaders(res) {
	const cookie = res.headers
		.getSetCookie()
		.find((c) => c.startsWith("prismalens.device."))
		?.split(";")[0];
	if (!res.ok || !cookie) return null;
	const { deviceKey } = await res.json();
	return {
		cookie,
		...(deviceKey ? { "x-prismalens-device-key": deviceKey } : {}),
	};
}

/**
 * Signs a browser context in as that device: its cookie, and its key where the app keeps it.
 * @param {{ addCookies(c: { name: string, value: string, url: string }[]): Promise<void>, addInitScript(f: (key: string) => void, key: string): Promise<unknown> }} context
 * @param {string} url
 * @param {{ cookie: string } & Record<string, string>} device
 */
export async function signInContext(context, url, device) {
	const [name = "", value = ""] = device.cookie.split(/=(.*)/s);
	await context.addCookies([{ name, value, url }]);
	const key = device["x-prismalens-device-key"];
	if (key)
		await context.addInitScript((own) => {
			localStorage.setItem("prismalens.device.key", own);
		}, key);
}
