// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { act } from "react";
import { expect, it } from "vitest";
import { FoldProvider, useFoldState } from "@/components/thread/fold-state";
import { renderWithApp } from "@/test/render";
import { ScriptRunNode } from "./ScriptRunNode";

const RUN = {
	kind: "script_run",
	branchId: "main",
	seq: 4,
	moment: "worktree-made",
	batch: "b1",
	name: "Setup",
	status: "failed",
	exitCode: 3,
	output: "npm ERR! missing lockfile",
} as unknown as CanonicalEvent;

function Shown({ event }: { event: CanonicalEvent }) {
	return (
		<FoldProvider value={useFoldState("standard")}>
			<ScriptRunNode event={event} />
		</FoldProvider>
	);
}

it("says which script ended how and where, and opens its last lines on a press", async () => {
	const { container } = await renderWithApp(
		<Shown event={{ ...RUN, where: "api" } as CanonicalEvent} />,
	);
	const line = container.querySelector('[data-testid="script-run"]');
	const output = container.querySelector<HTMLButtonElement>(
		'[data-testid="script-run-output"]',
	);
	expect(line?.textContent).toBe("Setup in api failed with code 3Output");
	expect(output?.getAttribute("aria-expanded")).toBe("false");
	await act(async () => output?.click());
	expect(output?.getAttribute("aria-expanded")).toBe("true");
	expect(line?.textContent).toContain("npm ERR! missing lockfile");
});

it("offers no Output for a script that printed nothing, and says one ran before its worktree went", async () => {
	const { container } = await renderWithApp(
		<Shown
			event={
				{
					...RUN,
					moment: "worktree-removed",
					status: "ok",
					exitCode: 0,
					output: " \n",
				} as CanonicalEvent
			}
		/>,
	);
	expect(
		container.querySelector('[data-testid="script-run"]')?.textContent,
	).toBe("Setup finished before removing its worktree");
	expect(
		container.querySelector('[data-testid="script-run-output"]'),
	).toBeNull();
});
