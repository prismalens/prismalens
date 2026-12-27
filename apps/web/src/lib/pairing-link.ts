// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const LINK = /\/pair#([\w-]+)$/;
/** A token alone: 32 random bytes in base64url, so an ordinary word is not one. */
const TOKEN = /^[\w-]{43}$/;

/** The token of a whole pairing link. Its address is left out: it may be another way to this computer. */
export const linkToken = (text: string): string | null =>
	LINK.exec(text.trim())?.[1] ?? null;

/** The token of a whole link, or a token on its own. */
export const pastedToken = (text: string): string | null =>
	linkToken(text) ?? TOKEN.exec(text.trim())?.[0] ?? null;
