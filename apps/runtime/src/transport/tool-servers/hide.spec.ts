// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { HideStream, hiddenForms, hideText } from "./hide.js";

const TOKEN = "tok-0123456789-abcdef";
const run = (secrets: () => string[], chunks: Iterable<string>) => {
	const s = new HideStream(() => hiddenForms(secrets()));
	const out: string[] = [];
	for (const c of chunks) out.push(Buffer.from(s.push(Buffer.from(c))).toString());
	return [...out, Buffer.from(s.end()).toString()];
};

describe("the hide list follows a renewal and leaves out the scheme word (B4)", () => {
	it("hides a token that was renewed while the stream runs", () => {
		const held = [TOKEN];
		expect(
			run(
				() => held,
				(function* () {
					yield `a ${TOKEN} b`;
					held.push("new-0123456789-abcdef");
					yield "c new-0123456789-abcdef d";
				})(),
			),
		).toEqual(["a [hidden] b", "c [hidden] d", ""]);
	});
	it.each([
		[`Bearer ${TOKEN}`, `key ${TOKEN}.`, "key [hidden]."],
		[`Bearer ${TOKEN}`, `sent Bearer ${TOKEN}.`, "sent [hidden]."],
		[`Token token=${TOKEN}`, `saw token=${TOKEN}`, "saw [hidden]"],
	])("a value %s hides %s", (value, text, expected) => {
		expect(hideText(text, hiddenForms([value]))).toBe(expected);
	});
});

describe("hiding", () => {
	it("hides a token split over chunks, and lets every other byte go at once", () => {
		expect(run(() => [TOKEN], [`data: {"x":1}\n\n`, `y ${TOKEN.slice(0, 9)}`, `${TOKEN.slice(9)} z`])).toEqual([
			`data: {"x":1}\n\n`,
			"y ",
			"[hidden] z",
			"",
		]);
	});
	it("gives back a held start that turned out to be no token", () => {
		expect(run(() => [TOKEN], ["y tok-01", "99"])).toEqual(["y ", "tok-0199", ""]);
		expect(run(() => [TOKEN], ["y tok-01"])).toEqual(["y ", "tok-01"]);
	});
	it("hides the JSON and URL forms of a value", () => {
		const value = 'pa"ss/wo rd+0123456';
		const text = [JSON.stringify(value), encodeURIComponent(value), new URLSearchParams({ k: value })].join(" | ");
		expect(hideText(text, hiddenForms([value]))).toBe('"[hidden]" | [hidden] | k=[hidden]');
	});
	it("leaves a value under 16 characters, which could be an ordinary word", () => {
		expect(hideText("the word abcdefghijklmno", hiddenForms(["abcdefghijklmno"]))).toBe("the word abcdefghijklmno");
		expect(hideText("the word abcdefghijklmnop", hiddenForms(["abcdefghijklmnop"]))).toBe("the word [hidden]");
	});
	it("keeps text in other alphabets whole when a chunk cuts a letter", () => {
		const bytes = Buffer.from(`żółć ${TOKEN} żółć`);
		const s = new HideStream(() => hiddenForms([TOKEN]));
		const out = Buffer.concat([s.push(bytes.subarray(0, 1)), s.push(bytes.subarray(1, 20)), s.push(bytes.subarray(20)), s.end()]);
		expect(out.toString()).toBe("żółć [hidden] żółć");
	});
});
