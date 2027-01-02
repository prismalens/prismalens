// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetFeedback } from "@/lib/feedback";
import { saveErrors } from "@/lib/save-errors";
import { toaster } from "@/lib/toast";
import { type ApiRequest, renderHookWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { useThreadRun } from "./useThreadRun";

const h = vi.hoisted(() => ({ history: [] as unknown[] }));
vi.mock("@/lib/api/hooks/use-thread-events", () => ({
	useThreadEventsHistory: () => ({
		data: h.history,
		isLoading: false,
		isError: false,
		catchUp: async () => {},
	}),
}));
vi.mock("@/lib/api/hooks/use-thread-stream", () => ({
	useThreadStream: () => ({
		status: "streaming",
		events: [],
		latestText: null,
	}),
}));

const ID = "00000000-0000-4000-8000-000000000001";
const REFUSAL = "That message has already finished.";

const said = (messageId: string, seq: number) => ({
	kind: "operator_message",
	runId: ID,
	branchId: "main",
	path: [],
	seq,
	ts: "2026-11-26T05:00:00.000Z",
	text: messageId,
	mode: "now",
	delivered: true,
	messageId,
});
const over = (disposition: string) =>
	new ORPCError("CONFLICT", {
		status: 409,
		message: REFUSAL,
		data: { disposition },
	});
const notices = () => toaster.toasts().map((t) => t.title);

afterEach(() =>
	act(() => {
		resetFeedback();
		toaster.dismiss();
	}),
);

/** A thread whose record still names "first"; its Stops are answered in turn, `null` being a success. */
async function open(events: unknown[], answers: (Error | null)[]) {
	h.history = events;
	const thread = { id: ID, status: "running", rootRequestId: "first" };
	const asked: unknown[] = [];
	const { result } = await renderHookWithApp(() => useThreadRun(ID), {
		queryClient: new QueryClient({
			mutationCache: saveErrors(),
			defaultOptions: { queries: { retry: false } },
		}),
		api: {
			"threadRuns.get": thread,
			"threadRuns.getStatus": { id: ID, status: "running" },
			"threadRuns.line": { paused: null, messages: [] },
			"threadRuns.cancel": ({ params, body }: ApiRequest) => {
				asked.push({ ...params, ...(body as object) });
				const answer = answers[asked.length - 1];
				if (answer) throw answer;
				return thread;
			},
		},
	});
	await waitForUi(() => expect(result.current.isActive).toBe(true));
	const press = async () => {
		const told: unknown[] = [];
		await act(async () =>
			result.current.stop({
				onSuccess: () => told.push("stopped"),
				onError: (e) => told.push((e as Error).message),
			}),
		);
		await waitForUi(() => expect(told).toHaveLength(1));
		return told;
	};
	return { asked, press };
}
const names = (rootRequestId: string) => ({ id: ID, rootRequestId });

describe("Stop pressed while the events show a message the thread's record does not name yet", () => {
	const both = [said("first", 1), said("second", 2)];

	it("is asked again for that message, and no notice tells of the refusal", async () => {
		const { asked, press } = await open(both, [over("superseded"), null]);
		expect(await press()).toEqual(["stopped"]);
		expect(asked).toEqual([names("first"), names("second")]);
		expect(notices()).toEqual([]);
	});

	it("is asked once more only, then one notice says why, which goes when a later Stop works", async () => {
		const { asked, press } = await open(both, [
			over("superseded"),
			over("superseded"),
			null,
		]);
		expect(await press()).toEqual([REFUSAL]);
		expect(asked).toEqual([names("first"), names("second")]);
		expect(notices()).toEqual([REFUSAL]);

		expect(await press()).toEqual(["stopped"]);
		expect(notices()).toEqual([]);
	});

	it.each([
		["the page showed no later message", [said("first", 1)], "superseded"],
		[
			"the later one went into the turn under way",
			[said("first", 1), { ...said("second", 2), midTurn: true }],
			"superseded",
		],
		["the thread has ended", both, "settled"],
	])(
		"is not asked again when %s, and a notice says why",
		async (_, events, disposition) => {
			const { asked, press } = await open(events, [over(disposition)]);
			expect(await press()).toEqual([REFUSAL]);
			expect(asked).toEqual([names("first")]);
			expect(notices()).toEqual([REFUSAL]);
		},
	);
});
