// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A refusal of the chosen roots; nothing has been written when it is thrown. */
export class HomePathsError extends Error {
	override readonly name: string = "HomePathsError";
}

/** What the read-only inspection found at a home that 0.6.0 does not open. */
export type HomeRefusalKind = "legacy" | "newer" | "foreign" | "damaged";

/** The home exists but is not one this version opens (fslayout1 §2.4). Nothing was changed. */
export class HomeRefusedError extends HomePathsError {
	override readonly name = "HomeRefusedError";
	constructor(
		readonly kind: HomeRefusalKind,
		readonly home: string,
		message: string,
	) {
		super(message);
	}
}
