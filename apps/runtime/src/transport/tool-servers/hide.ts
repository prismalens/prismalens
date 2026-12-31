// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Keys and tokens a service repeats in its answers never reach the agent. Unlike the engine's
 * scrubber this holds back only bytes that begin a secret, so a live answer is never delayed.
 */

/** Shorter values would hide ordinary words. */
const MIN = 16;
const HIDDEN = "[hidden]";

/** Every form a value is hidden in, longest first: as it is, without its scheme word, as JSON and as a URL holds it. */
export function hiddenForms(values: Iterable<string>): string[] {
	const out = new Set<string>();
	for (const value of values)
		for (const v of [value, value.replace(/^[A-Za-z][\w-]*\s+/, "")]) {
			if (v.length < MIN) continue;
			out.add(v);
			out.add(JSON.stringify(v).slice(1, -1));
			out.add(encodeURIComponent(v));
			out.add(new URLSearchParams([["", v]]).toString().slice(1));
		}
	return [...out].sort((a, b) => b.length - a.length);
}

export function hideText(text: string, forms: readonly string[]): string {
	let out = text;
	for (const f of forms) out = out.replaceAll(f, HIDDEN);
	return out;
}

export class HideStream {
	private tail: Buffer = Buffer.alloc(0);

	/** `forms` is read for each chunk, so a token renewed meanwhile is hidden too. */
	constructor(private readonly forms: () => readonly string[]) {}

	push(chunk: Uint8Array): Uint8Array {
		const secrets = this.forms().map((f) => Buffer.from(f));
		const bytes = Buffer.concat([this.tail, chunk]);
		const out: Buffer[] = [];
		let at = 0;
		for (;;) {
			let start = -1;
			let length = 0;
			for (const s of secrets) {
				const i = bytes.indexOf(s, at);
				if (i >= 0 && (start < 0 || i < start)) {
					start = i;
					length = s.length;
				}
			}
			if (start < 0) break;
			out.push(bytes.subarray(at, start), Buffer.from(HIDDEN));
			at = start + length;
		}
		let keep = 0;
		for (const s of secrets)
			for (let n = Math.min(s.length - 1, bytes.length - at); n > keep; n--)
				if (bytes.subarray(bytes.length - n).equals(s.subarray(0, n))) {
					keep = n;
					break;
				}
		out.push(bytes.subarray(at, bytes.length - keep));
		this.tail = Buffer.from(bytes.subarray(bytes.length - keep));
		return Buffer.concat(out);
	}

	end(): Uint8Array {
		const tail = this.tail;
		this.tail = Buffer.alloc(0);
		return tail;
	}
}
