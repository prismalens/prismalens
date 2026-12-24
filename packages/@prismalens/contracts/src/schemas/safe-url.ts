// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A source link can come from outside, such as a webhook (Alertmanager's
 * `generatorURL`, a generic sender's `sourceUrl`). Only http and https ever
 * become a link; anything else is kept out of the record at intake and never
 * rendered as one.
 */
export function httpUrlOrNull(value: string | null | undefined): string | null {
	if (!value) return null;
	try {
		const url = new URL(value);
		if (url.protocol !== "http:" && url.protocol !== "https:") return null;
		url.username = url.password = "";
		return url.href;
	} catch {
		return null;
	}
}
