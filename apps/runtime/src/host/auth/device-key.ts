// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a paired device sends beside its token on every route above `view`. The API hands it
 * out when the device pairs, and the device keeps it in its own origin's storage.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/** The key `label` derives for one device; each label's keys open nothing under another. */
export function derivedKey(
	label: string,
	deviceId: string,
	secret: string,
): string {
	if (!secret) throw new Error("A device's key needs the auth secret.");
	return createHmac("sha256", secret)
		.update(label + deviceId)
		.digest("base64url");
}

export function sameKey(
	presented: string | undefined,
	expected: string,
): boolean {
	if (!presented) return false;
	const given = Buffer.from(presented);
	const own = Buffer.from(expected);
	return given.length === own.length && timingSafeEqual(given, own);
}

const LABEL = "prismalens device key v1:";

export const deviceKeyFor = (deviceId: string, secret: string): string =>
	derivedKey(LABEL, deviceId, secret);

export const deviceKeyMatches = (
	presented: string | undefined,
	deviceId: string,
	secret: string,
): boolean => sameKey(presented, deviceKeyFor(deviceId, secret));
