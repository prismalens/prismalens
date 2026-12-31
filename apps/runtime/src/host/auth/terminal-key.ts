// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The second credential a terminal needs besides the device cookie (#931).
 * Cookies are not port-scoped, so another service on localhost can receive
 * the cookie; it never sees this key, which the API hands out only in the
 * answer to a local redeem and the app keeps in its own origin's storage.
 */

import { derivedKey, sameKey } from "./device-key.js";

const LABEL = "prismalens terminal key v1:";

export const terminalKeyFor = (deviceId: string, secret: string): string =>
	derivedKey(LABEL, deviceId, secret);

export const terminalKeyMatches = (
	presented: string | undefined,
	deviceId: string,
	secret: string,
): boolean => sameKey(presented, terminalKeyFor(deviceId, secret));
