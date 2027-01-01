// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProviderSpec, SignInMethod } from "../descriptor.ts";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The sign-in method a run uses: the one whose ACP method it sends, else the first
 * whose env is set, else the CLI's stored sign-in.
 */
export function signInOf(
	auth: ProviderSpec["auth"],
	env: Env,
	sent?: string | null,
): SignInMethod | null {
	const methods = auth?.methods ?? [];
	return (
		(sent && methods.find((m) => m.acp === sent)) ||
		methods.find((m) => m.env?.some((e) => env[e.name]?.trim())) ||
		methods.find((m) => !m.env) ||
		null
	);
}
