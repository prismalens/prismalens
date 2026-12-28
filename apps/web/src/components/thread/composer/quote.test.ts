// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import type { Quote } from "@prismalens/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	heldForThread,
	holdForThread,
	type QuoteChip,
	setItemJumper,
	showQuoteSource,
	quoteOf,
} from "./quote";

const host = new QueryClient();

const HERE = "11111111-1111-4111-8111-111111111111";
const SOURCE_A = "22222222-2222-4222-8222-222222222222";
const SOURCE_B = "33333333-3333-4333-8333-333333333333";

const chip = (
	threadId: string,
	key: string | undefined,
	text: string,
): QuoteChip => ({
	key: `${threadId}:${key ?? ""}:${text}`,
	quote: {
		source: { threadId, kind: "transcript", ...(key ? { key } : {}) },
		text,
	},
	cut: false,
});

describe("quoting a long selection", () => {
	it("keeps all 20,000 characters", () => {
		const long = "a".repeat(20_000);
		const made = quoteOf(long, { threadId: HERE, kind: "transcript" });
		expect([made?.quote.text, made?.cut]).toEqual([long, false]);
	});
});

describe("quotes held for a closed thread box (#1195)", () => {
	beforeEach(() => sessionStorage.clear());

	it("keeps two quotes of the same words from different messages, and drops a repeat of one message", () => {
		holdForThread(host, HERE, chip(SOURCE_A, "main:1", "Approved"));
		holdForThread(host, HERE, chip(SOURCE_B, "main:1", "Approved"));
		holdForThread(host, HERE, chip(SOURCE_A, "main:2", "Approved"));
		holdForThread(host, HERE, chip(SOURCE_A, "main:1", "Approved"));
		expect(
			heldForThread(host, HERE).map((h) => [
				h.quote.source.threadId,
				h.quote.source.key,
				h.quote.text,
			]),
		).toEqual([
			[SOURCE_A, "main:1", "Approved"],
			[SOURCE_B, "main:1", "Approved"],
			[SOURCE_A, "main:2", "Approved"],
		]);
	});
});

describe("a quote's source on its own thread's page (#1193)", () => {
	const quote = (key?: string): Quote => ({
		source: { threadId: SOURCE_A, kind: "transcript", ...(key ? { key } : {}) },
		text: "Approved by two\nand the lines after it",
	});
	beforeEach(() => {
		window.history.pushState({}, "", `/threads/${SOURCE_A}`);
		document.body.innerHTML =
			'<div data-testid="transcript"><p id="first">Approved by one</p><p id="second">Approved by two</p></div>';
	});
	afterEach(() => {
		setItemJumper(null);
		document.body.innerHTML = "";
	});

	it("jumps to the message by its key, not to the first row with the same words", () => {
		const jump = vi.fn();
		const scrolled = vi.fn();
		for (const id of ["first", "second"])
			(document.getElementById(id) as HTMLElement).scrollIntoView = scrolled;
		setItemJumper(jump);
		showQuoteSource(quote("main:7"));
		expect(jump.mock.calls).toEqual([["main:7"]]);
		expect(scrolled).not.toHaveBeenCalled();
	});

	it("finds an older quote with no key by its first line, the one row that holds it", () => {
		const jump = vi.fn();
		const first = vi.fn();
		const second = vi.fn();
		(document.getElementById("first") as HTMLElement).scrollIntoView = first;
		(document.getElementById("second") as HTMLElement).scrollIntoView = second;
		setItemJumper(jump);
		showQuoteSource(quote());
		expect(jump).not.toHaveBeenCalled();
		expect(first).not.toHaveBeenCalled();
		expect(second.mock.calls).toEqual([[{ block: "center" }]]);
	});

	it("uses transcript navigation for a mounted source of an older quote without a key", () => {
		const source = document.getElementById("second") as HTMLElement;
		source.dataset.at = "main:7";
		source.scrollIntoView = vi.fn();
		const jump = vi.fn();
		setItemJumper(jump);
		showQuoteSource(quote());
		expect(jump.mock.calls).toEqual([["main:7"]]);
		expect(source.scrollIntoView).not.toHaveBeenCalled();
	});

	it("jumps to the drawn row of a keyless quote, not to the older loaded item that holds the same first line", () => {
		const drawn = document.getElementById("second") as HTMLElement;
		drawn.dataset.at = "mounted";
		drawn.scrollIntoView = vi.fn();
		const jump = vi.fn();
		const find = vi.fn(() => "old");
		setItemJumper(jump, find);
		showQuoteSource(quote());
		expect(jump.mock.calls).toEqual([["mounted"]]);
	});
});
