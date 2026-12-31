// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { DEVICE_KEY_HEADER } from "@prismalens/wire";

/** The headers a paired device signs in with: its cookie and its key. */
export type DeviceHeaders = {
	cookie: string;
	[DEVICE_KEY_HEADER]: string;
};

/** Opens a pairing link as a new device. */
export async function redeem(
	origin: string,
	token: string,
	name: string,
): Promise<DeviceHeaders> {
	const res = await fetch(`${origin}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ token, name }),
	});
	const cookie = res.headers
		.getSetCookie()
		.find((c) => c.startsWith("prismalens.device."))
		?.split(";")[0];
	if (res.status !== 200 || !cookie)
		throw new Error(`pairing failed: ${res.status}`);
	const { deviceKey } = (await res.json()) as { deviceKey: string };
	return { cookie, [DEVICE_KEY_HEADER]: deviceKey };
}
