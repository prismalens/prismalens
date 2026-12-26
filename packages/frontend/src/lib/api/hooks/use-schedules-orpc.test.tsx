// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it } from "vitest";
import { useOlderTicks } from "@/components/schedules/use-older-ticks";
import { failed } from "@/lib/feedback";
import { feedbackScreen } from "@/test/feedback-screen";
import { renderHookWithApp } from "@/test/render";
import {
	scheduleKey,
	useRunScheduleNow,
	useSetScheduleEnabled,
} from "./use-schedules-orpc";

const useAll = () => ({
	enabled: useSetScheduleEnabled(),
	run: useRunScheduleNow(),
	older: useOlderTicks("s1", () => {}),
});
type All = ReturnType<typeof useAll>;

it.each([
	{
		act: "enabled" as const,
		same: (h: All) => h.enabled.mutateAsync({ id: "s1", enabled: true }),
		other: (h: All) => h.enabled.mutateAsync({ id: "s2", enabled: true }),
	},
	{
		act: "run" as const,
		same: (h: All) => h.run.mutateAsync({ id: "s1" }),
		other: (h: All) => h.run.mutateAsync({ id: "s2" }),
	},
	{
		act: "older" as const,
		same: (h: All) => h.older.more("c1"),
		other: (h: All) => h.run.mutateAsync({ id: "s1" }),
	},
])(
	"a schedule's $act failure stays through another action's success and clears once its own succeeds",
	async ({ act: what, same, other }) => {
		const screen = feedbackScreen();
		const { result } = await renderHookWithApp(useAll, {
			api: {
				"schedules.setEnabled": {},
				"schedules.runNow": {},
				"schedules.get": { ticks: [], nextCursor: null },
			},
		});
		failed({
			key: scheduleKey("s1", what),
			what: "It failed",
			why: "Offline.",
		});
		await act(async () => void (await other(result.current)));
		expect(screen.standing()).toBe("It failed: Offline.");
		await act(async () => void (await same(result.current)));
		expect(screen.standing()).toBeNull();
	},
);
