// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A request bound to one stored credential: its caller never sees the raw token. */
export type AuthenticatedRequestFn = (
	method: string,
	path: string,
	options?: {
		body?: string;
		headers?: Record<string, string>;
		signal?: AbortSignal;
	},
) => Promise<Response>;
