// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { closeHost, openHost } from "@/lib/host/paired-hosts";
import { putDraftText, useDraftText } from "./thread-drafts";

let root: Root | null = null;
const draw = (node: ReactNode) => {
	root = createRoot(document.createElement("div"));
	act(() => root?.render(node));
};

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	closeHost("a");
	closeHost("b");
});

const open = (id: string) =>
	openHost({ id, epoch: "e1", base: `/api/hosts/${id}` });

describe("useDraftText", () => {
	it("gives the same thread id on two hosts each its own text, and redraws only the host that changed", () => {
		const a = open("a");
		const b = open("b");
		const drawn: Record<string, string[]> = { a: [], b: [] };
		function Reader({ host }: { host: string }) {
			drawn[host]?.push(useDraftText("x"));
			return null;
		}
		const under = (client: QueryClient, host: string) => (
			<QueryClientProvider client={client}>
				<Reader host={host} />
			</QueryClientProvider>
		);
		draw(
			<>
				{under(a.queryClient, "a")}
				{under(b.queryClient, "b")}
			</>,
		);

		act(() => putDraftText(a, "x", "for A"));
		expect(drawn).toEqual({ a: ["", "for A"], b: [""] });

		act(() => putDraftText(b, "x", "for B"));
		expect(drawn).toEqual({ a: ["", "for A"], b: ["", "for B"] });

		act(() => putDraftText(a, "x", ""));
		expect(drawn).toEqual({ a: ["", "for A", ""], b: ["", "for B"] });
	});

	it("does not redraw a reader when another thread's text changes", () => {
		const a = open("a");
		const drawn: string[] = [];
		function Reader() {
			drawn.push(useDraftText("x"));
			return null;
		}
		draw(
			<QueryClientProvider client={a.queryClient}>
				<Reader />
			</QueryClientProvider>,
		);

		act(() => putDraftText(a, "y", "another thread"));
		expect(drawn).toEqual([""]);
		act(() => putDraftText(a, "x", "this one"));
		expect(drawn).toEqual(["", "this one"]);
	});
});
