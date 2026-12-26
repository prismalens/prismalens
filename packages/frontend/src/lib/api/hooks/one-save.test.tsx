// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, expect, it } from "vitest";
import { resetFeedback } from "@/lib/feedback";
import { saveErrors } from "@/lib/save-errors";
import { feedbackScreen } from "@/test/feedback-screen";
import { type ApiRequest, renderHookWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import {
	usePreviewSharedServer,
	useRevealSharedServerRow,
} from "./use-agent-setup-orpc";
import { useUpdateThreadContextSettings } from "./use-app-settings-orpc";
import { useCompactThread } from "./use-investigations-orpc";
import { useSetRepositoryCredential } from "./use-repositories-orpc";
import { useCompactSession } from "./use-session-orpc";
import { useSettleThread } from "./use-threads-orpc";

const REFUSAL = "This device can view and answer, not change this.";
afterEach(() => resetFeedback());

const useAll = () => ({
	meter: useCompactSession("t1"),
	otherMeter: useCompactSession("t2"),
	box: useCompactThread(useQueryClient()),
	token: useSetRepositoryCredential(),
	files: useUpdateThreadContextSettings(),
	list: useSettleThread(),
	dialog: useSettleThread("The Settle dialog"),
	preview: usePreviewSharedServer(),
	reveal: useRevealSharedServerRow(),
});
type All = ReturnType<typeof useAll>;

async function open(route: string) {
	const screen = feedbackScreen();
	let refusing = true;
	const { result } = await renderHookWithApp(useAll, {
		queryClient: new QueryClient({ mutationCache: saveErrors() }),
		api: {
			[route]: (_: ApiRequest) => {
				if (refusing) throw new Error(REFUSAL);
				return {};
			},
		},
	});
	const run = (save: (h: All) => Promise<unknown>) =>
		act(async () => {
			await save(result.current);
		});
	/** The one save that must fail; a later one that fails fails the test. */
	const refused = (save: (h: All) => Promise<unknown>) =>
		run((h) => expect(save(h)).rejects.toThrow(REFUSAL));
	return { screen, run, refused, accept: () => (refusing = false) };
}

it.each([
	{
		what: "a compaction refused at the meter, then done from the box",
		route: "investigations.compact",
		first: (h: All) => h.meter.mutateAsync("the tests"),
		other: (h: All) => h.otherMeter.mutateAsync(undefined),
		again: (h: All) => h.box.mutateAsync({ id: "t1" }),
	},
	{
		what: "a token refused for a project, then another one kept",
		route: "repositories.setCredential",
		first: (h: All) => h.token.mutateAsync({ id: "r1", connectionId: "a" }),
		other: (h: All) => h.token.mutateAsync({ id: "r2", connectionId: "b" }),
		again: (h: All) => h.token.mutateAsync({ id: "r1", connectionId: "b" }),
	},
	{
		what: "a file setting refused, then saved with another value",
		route: "settings.threadContext.update",
		first: (h: All) => h.files.mutateAsync({ editor: "code" } as never),
		other: (h: All) => h.files.mutateAsync({ prStatus: false }),
		again: (h: All) => h.files.mutateAsync({ editor: "zed" } as never),
	},
	{
		what: "a settle refused in the list, then done in the dialog",
		route: "threads.settle",
		first: (h: All) => h.list.mutateAsync({ id: "t1", settled: true }),
		other: (h: All) => h.dialog.mutateAsync({ id: "t2", settled: true }),
		again: (h: All) =>
			h.dialog.mutateAsync({ id: "t1", settled: true, stopRunning: true }),
	},
])(
	"$what: the reason stays through another one's success and goes with its own",
	async ({ route, first, other, again }) => {
		const { screen, run, refused, accept } = await open(route);
		await refused(first);
		await waitForUi(() => expect(screen.shown()).toBe(REFUSAL));
		accept();
		await run(other);
		expect(screen.shown()).toBe(REFUSAL);
		await run(again);
		expect(screen.shown()).toBeNull();
	},
);

it.each([
	["preview", "settings.agentSetup.previewSharedServer"],
	["reveal", "settings.agentSetup.revealSharedServerRow"],
] as const)(
	"the share dialog's refused %s adds no notice of its own",
	async (hook, route) => {
		const { screen, refused } = await open(route);
		await refused((h) => h[hook].mutateAsync({} as never));
		expect(screen.shown()).toBeNull();
	},
);
