// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A refused settings write, in the words the field shows; the controller maps `code` to the oRPC error. */
export class HarnessSettingsError extends Error {
	constructor(
		message: string,
		readonly code: "BAD_REQUEST" | "FORBIDDEN" | "CONFLICT" = "BAD_REQUEST",
	) {
		super(message);
	}
}
