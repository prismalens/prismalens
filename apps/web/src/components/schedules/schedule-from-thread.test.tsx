// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import type { ScheduleForm } from "./ScheduleForm";
import { AddScheduleFromThread } from "./schedule-templates";

const form = vi.hoisted(() => vi.fn());
vi.mock("./ScheduleForm", () => ({
	ScheduleForm: (p: Parameters<typeof ScheduleForm>[0]) => {
		form(p.threadId, p.prefill);
		return null;
	},
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));

const subject = { kind: "none" } as const;

it.each([
	["named", "Pool leak", "Follow up: Pool leak", '"Pool leak"'],
	["unnamed", null, "Follow up: thread", '"untitled"'],
	[
		"long-named",
		"x".repeat(150),
		`Follow up: ${"x".repeat(109)}`,
		`"${"x".repeat(150)}"`,
	],
])(
	"a follow-up from a %s thread starts with its name, a message and a daily time",
	async (_, title, name, quoted) => {
		form.mockClear();
		await renderWithApp(
			<AddScheduleFromThread
				threadId="t1"
				title={title}
				subject={subject}
				open
				onOpenChange={() => {}}
			/>,
		);
		await waitForUi(() =>
			expect(form).toHaveBeenLastCalledWith("t1", {
				name,
				subject,
				brief: `Follow up on the thread ${quoted}: check whether what it found still holds, and say what changed since.`,
				when: { preset: "daily", time: "09:00" },
			}),
		);
	},
);
