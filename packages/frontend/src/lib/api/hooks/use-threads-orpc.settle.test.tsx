// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { byPromise, useSettleUndo } from "@/hooks/use-settle-undo";
import { resetFeedback } from "@/lib/feedback";
import { saveErrors } from "@/lib/save-errors";
import { feedbackScreen } from "@/test/feedback-screen";
import { type ApiRequest, renderHookWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import {
	threadMenuMutations,
	useSettleThread,
	useThreadStatuses,
	useThreads,
} from "./use-threads-orpc";

it("a Settle hands back the states for Undo while the thread list is still reloading", async () => {
	const lists = vi.fn();
	const previous = [{ id: "t1", settledAt: null }];
	const { result } = await renderHookWithApp(
		() => ({
			list: useThreads({ repositoryId: "r1" }),
			settle: useSettleThread(),
		}),
		{
			api: {
				"threads.list": () => {
					lists();
					// The first load answers; the reload after Settle never does.
					return lists.mock.calls.length === 1
						? { items: [], total: 0 }
						: new Promise(() => {});
				},
				"threads.settle": () => ({ ids: ["t1"], previous }),
			},
		},
	);
	await waitForUi(() => expect(result.current.list.isSuccess).toBe(true));
	const onSuccess = vi.fn();

	await act(async () =>
		result.current.settle.mutate({ id: "t1", settled: true }, { onSuccess }),
	);

	await waitForUi(() => expect(onSuccess).toHaveBeenCalledTimes(1));
	expect(onSuccess.mock.calls[0]?.[0]).toEqual({ ids: ["t1"], previous });
	expect(lists).toHaveBeenCalledTimes(2);
});

it("a first status read sent before the settle does not land after it", async () => {
	const reads: ((state: object) => void)[] = [];
	const { result } = await renderHookWithApp(
		() => ({ statuses: useThreadStatuses(["t1"]), settle: useSettleThread() }),
		{
			api: {
				"threads.statuses": () =>
					new Promise((answer) => {
						reads.push((state) => answer({ statuses: { t1: state } }));
					}),
				"threads.settle": () => ({ ids: ["t1"], previous: [] }),
			},
		},
	);
	await waitForUi(() => expect(reads).toHaveLength(1));

	await act(async () =>
		result.current.settle.mutate({ id: "t1", settled: true }),
	);
	await waitForUi(() => expect(reads).toHaveLength(2));
	const settledAt = "2026-12-16T10:00:00.000Z";
	await act(async () => {
		reads[1]?.({ status: "done", settledAt });
		reads[0]?.({ status: "done" });
	});

	await waitForUi(() =>
		expect(result.current.statuses.data?.statuses.t1).toEqual({
			status: "done",
			settledAt,
		}),
	);
});

it("a refused settle says why though another thread was settled before it answered", async () => {
	const screen = feedbackScreen();
	let refuse = () => {};
	const { result } = await renderHookWithApp(
		() =>
			useSettleUndo(
				byPromise(useSettleThread("useSettleUndo says it").mutateAsync),
			),
		{
			api: {
				"threads.settle": ({ params }: ApiRequest) =>
					params.id === "t1"
						? new Promise((_, reject) => {
								refuse = () => reject(new Error("Its run is still working."));
							})
						: { ids: ["t2"], previous: [] },
			},
		},
	);
	const row = (id: string) => ({ id, title: id }) as never;
	await act(async () => result.current.settle(row("t1")));
	await act(async () => result.current.settle(row("t2")));
	await waitForUi(() => expect(result.current.undo?.previous).toEqual([]));
	await act(async () => refuse());
	await waitForUi(() =>
		expect(screen.shown()).toBe("Its run is still working."),
	);
	expect(result.current.undo?.id).toBe("t2");
	resetFeedback();
});

/** The list's Settle, with each request answered by hand. */
async function openUndo() {
	const screen = feedbackScreen();
	const sent: {
		id: string;
		take: (previous: object[]) => void;
		refuse: (why: string) => void;
	}[] = [];
	const queryClient = new QueryClient({ mutationCache: saveErrors() });
	const { result } = await renderHookWithApp(
		() =>
			useSettleUndo(
				byPromise(useSettleThread("useSettleUndo says it").mutateAsync),
			),
		{
			queryClient,
			api: {
				"threads.settle": ({ params }: ApiRequest) =>
					new Promise((answer, reject) => {
						const id = String(params.id);
						sent.push({
							id,
							take: (previous) => answer({ ids: [id], previous }),
							refuse: (why) => reject(new Error(why)),
						});
					}),
			},
		},
	);
	const settle = (id: string) =>
		act(async () => result.current.settle({ id, title: id } as never));
	return { screen, sent, queryClient, result, settle };
}

it("a thread settled again keeps its Undo when its first Settle is refused late", async () => {
	const { screen, sent, result, settle } = await openUndo();
	await settle("t1");
	await settle("t2");
	await settle("t1");
	await waitForUi(() =>
		expect(sent.map((s) => s.id)).toEqual(["t1", "t2", "t1"]),
	);
	await act(async () => sent[0]?.refuse("Its run is still working."));
	await waitForUi(() =>
		expect(screen.shown()).toBe("Its run is still working."),
	);
	const previous = [{ id: "t1", settledAt: null }];
	await act(async () => sent[2]?.take(previous));
	await waitForUi(() =>
		expect(result.current.undo).toEqual({ id: "t1", title: "t1", previous }),
	);
	resetFeedback();
});

it("a refused Undo's reason goes once the thread's menu reopens it", async () => {
	const { screen, sent, queryClient, result, settle } = await openUndo();
	await settle("t1");
	await waitForUi(() => expect(sent).toHaveLength(1));
	await act(async () => sent[0]?.take([{ id: "t1", settledAt: null }]));
	await waitForUi(() => expect(result.current.undo?.previous).toHaveLength(1));
	await act(async () => result.current.restore());
	await waitForUi(() => expect(sent).toHaveLength(2));
	await act(async () => sent[1]?.refuse("Not from here."));
	await waitForUi(() => expect(screen.shown()).toBe("Not from here."));
	const reopened = threadMenuMutations
		.settle(queryClient)
		.mutate({ id: "t1", settled: false });
	await waitForUi(() => expect(sent).toHaveLength(3));
	await act(async () => {
		sent[2]?.take([]);
		await reopened;
	});
	expect(screen.shown()).toBeNull();
	resetFeedback();
});
