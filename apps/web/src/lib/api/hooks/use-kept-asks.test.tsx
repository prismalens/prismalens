// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** When this browser forgets the unsent answer it keeps for a request. */

import { ORPCError } from "@orpc/client";
import type { AskAnswer } from "@prismalens/wire";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keep } from "@/lib/ask-kept";
import { hostOf } from "@/lib/host/session";
import { type ApiMap, renderHookWithApp } from "@/test/render";
import { useAnswerAsk } from "./use-thread-runs-orpc";
import { useThreadAskState } from "./use-threads-orpc";

const THREAD = "00000000-0000-4000-8000-000000000001";
const NOW = 1_800_000_000_000;

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

/** A pick made `ago` ms before the page reads its list. */
const picked = (askId: string, ago: number) => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(NOW - ago);
	keep(hostOf(new QueryClient()), askId, { picks: ["a"] });
	clock.mockReturnValue(NOW);
};
const kept = () =>
	Object.keys(localStorage)
		.filter((k) => k.startsWith("pl.ask."))
		.sort();
const listing = (...askIds: string[]) => ({
	asks: askIds.map((askId) => ({
		ask: { askId, threadId: THREAD, kind: "question" },
		ended: false,
	})),
});
const settle = () => act(async () => new Promise((r) => setTimeout(r, 100)));

async function page(api: ApiMap) {
	const app = await renderHookWithApp(
		() => {
			useThreadAskState();
			return useAnswerAsk();
		},
		{ api },
	);
	await vi.waitFor(() => expect(app.calls).toContain("threads.asks"));
	await settle();
	const send = async (askId: string, answer: AskAnswer) => {
		await act(async () => {
			app.result.current.mutate({ id: THREAD, askId, answer });
		});
		await settle();
	};
	return { ...app, send };
}

it("forgets a request the list of waiting ones no longer names, once its last change is 60 s old", async () => {
	picked("listed", 3_600_000);
	picked("gone", 60_001);
	picked("just-changed", 59_000);
	localStorage.setItem("pl.other", "1");
	await page({ "threads.asks": () => listing("listed") });
	await vi.waitFor(() =>
		expect(kept()).toEqual(["pl.ask.just-changed", "pl.ask.listed"]),
	);
	expect(localStorage.getItem("pl.other")).toBe("1");
});

it("counts an answer still on its way as waiting", async () => {
	picked("sent", 3_600_000);
	let listed = ["sent"];
	const { send, queryClient } = await page({
		"threads.asks": () => listing(...listed),
		"threadRuns.answerAsk": () => new Promise(() => {}),
	});
	listed = [];
	await send("sent", { kind: "decline" });
	await act(async () => {
		await queryClient.refetchQueries();
	});
	await settle();
	expect(kept()).toEqual(["pl.ask.sent"]);
});

it.each([
	["answered", { kind: "question", answers: { q: { options: ["a"] } } }],
	["skipped", { kind: "decline" }],
] as const)(
	"forgets a request once it is %s here, though the list still names it",
	async (outcome, answer) => {
		picked("mine", 0);
		picked("other", 0);
		const { send } = await page({
			"threads.asks": () => listing("mine", "other"),
			"threadRuns.answerAsk": () => ({
				outcome: outcome === "skipped" ? "declined" : "answered",
			}),
		});
		expect(kept()).toEqual(["pl.ask.mine", "pl.ask.other"]);
		await send("mine", answer as AskAnswer);
		await vi.waitFor(() => expect(kept()).toEqual(["pl.ask.other"]));
	},
);

it("keeps a request whose answer is refused", async () => {
	picked("mine", 3_600_000);
	expect(kept()).toEqual(["pl.ask.mine"]);
	const before = localStorage.getItem("pl.ask.mine");
	const { send, calls } = await page({
		"threads.asks": () => listing("mine"),
		"threadRuns.answerAsk": () => {
			throw new ORPCError("CONFLICT", { message: "Not waiting" });
		},
	});
	await send("mine", { kind: "decline" });
	await vi.waitFor(() => expect(calls).toContain("threadRuns.answerAsk"));
	await settle();
	expect(localStorage.getItem("pl.ask.mine")).toBe(before);
});
