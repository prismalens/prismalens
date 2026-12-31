// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { linkToken, pastedToken } from "./pairing-link";

const TOKEN = `${"Ab3-_".repeat(8)}xyz`;

describe("linkToken", () => {
	it.each([
		["a loopback link", `http://127.0.0.1:3001/pair#${TOKEN}`],
		["another host name", `https://box.tail1234.ts.net/pair#${TOKEN}`],
		["surrounding white space", ` \n\thttp://localhost/pair#${TOKEN} \r\n`],
	])("reads the token of %s", (_, text) => {
		expect(linkToken(text)).toBe(TOKEN);
	});

	it.each([
		["a token alone", TOKEN],
		["a word", "hello"],
		["another page's fragment", "https://example.com/docs#section"],
		["a link with no token", "http://localhost/pair#"],
		["nothing", ""],
	])("finds no link in %s", (_, text) => {
		expect(linkToken(text)).toBeNull();
	});
});

describe("pastedToken", () => {
	it("reads the token of a whole link", () => {
		expect(pastedToken(`https://other.example/pair#${TOKEN}`)).toBe(TOKEN);
	});

	it("takes a token of 43 base64url characters alone, without its white space", () => {
		expect(TOKEN).toHaveLength(43);
		expect(pastedToken(`  ${TOKEN}\n`)).toBe(TOKEN);
	});

	it.each([
		["a word", "hello"],
		["another page's fragment", "https://example.com/docs#section"],
		["42 characters", TOKEN.slice(1)],
		["44 characters", `${TOKEN}a`],
		["43 characters with a dot", `${TOKEN.slice(1)}.`],
		["a token inside a sentence", `code ${TOKEN}`],
		["nothing", ""],
	])("finds no token in %s", (_, text) => {
		expect(pastedToken(text)).toBeNull();
	});
});
