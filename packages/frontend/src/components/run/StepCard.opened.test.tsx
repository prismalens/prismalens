// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import type { AskRecord } from "@/lib/run-asks";
import { changeText, editChange } from "@/lib/turn-summary";
import { deriveSteps, type RunStep } from "./run-steps";
import { StepCard } from "./StepCard";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const c of cleanups.splice(0)) c();
});

function draw(step: RunStep, open: boolean, ask?: AskRecord) {
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	cleanups.push(() => {
		act(() => root.unmount());
		host.remove();
	});
	act(() =>
		root.render(
			<ThemeProvider>
				<TooltipProvider>
					<StepCard step={step} open={open} onToggle={() => {}} ask={ask} />
				</TooltipProvider>
			</ThemeProvider>,
		),
	);
	const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);
	return { q, text: (id: string) => q(id)?.textContent };
}

/** One edit call as the page derives its step; no result when `ok` is null. */
function edit(args: Record<string, unknown>, ok: boolean | null = true) {
	const base = {
		runId: "run-1",
		branchId: "main",
		path: [] as string[],
		ts: "2026-01-05T10:00:00.000Z",
	};
	const events: CanonicalEvent[] = [
		{
			...base,
			seq: 1,
			kind: "agent_step",
			label: null,
			text: "",
			toolCalls: [{ toolCallId: "c1", name: "edit", args }],
		},
	];
	if (ok !== null)
		events.push({
			...base,
			seq: 2,
			kind: "tool_result",
			label: null,
			result: {
				toolCallId: "c1",
				name: "edit",
				toolCategory: "file",
				ok,
				source: "edit",
				preview: ok ? "Edited." : "No match found",
			},
		});
	const [step] = deriveSteps(events);
	return step as RunStep;
}
const swap = {
	path: "src/a.ts",
	old_string: "one\ntwo\nthree",
	new_string: "one\n2\nthree",
};
const lines = (el: Element | null) =>
	Array.from(el?.children ?? [], (c) => c.textContent);

const plain: RunStep = {
	n: 1,
	callId: "c1",
	title: "make check",
	command: "make check",
	kind: "command",
	shell: true,
	verb: "Ran",
	ok: true,
	unfinished: false,
	output: "",
	at: "",
	took: null,
	input: null,
};

describe("a closed step", () => {
	it("says Failed, its name and exit code, and nothing from its output", () => {
		const { q, text } = draw(
			{ ...plain, ok: false, output: "queue is full\nexit code 2" },
			false,
		);
		expect(text("step-verb")).toBe("Failed");
		expect(text("step-title")).toBe("make check");
		expect(text("step-exit")).toBe("exit 2");
		expect(q("step-why")).toBeNull();
		expect(q("step")?.textContent).not.toContain("queue is full");
	});

	it("still says why a call was refused or never answered", () => {
		const refused = draw(
			{
				...plain,
				ok: false,
				output:
					"Refused by PrismaLens's run policy: reaches a host outside the brief.",
			},
			false,
		);
		expect(refused.text("step-why")).toBe(
			"Not run: it reaches a host outside the brief.",
		);
		const cut = draw(
			{ ...plain, ok: null, unfinished: true, output: null },
			false,
		);
		expect(cut.text("step-why")).toBe(
			"The turn ended before this call answered.",
		);
	});

	it("shows an edit's added and removed line counts", () => {
		expect(draw(edit(swap), false).text("step-lines")).toBe("+1 −1");
	});

	const denied: AskRecord = {
		askId: "a1",
		title: "edit",
		detail: "src/a.ts",
		input: null,
		server: null,
		at: "2026-01-05T10:00:00.000Z",
		clamped: false,
		state: "denied",
	};
	it.each([
		["failed", edit(swap, false), undefined],
		["was denied", edit(swap, null), denied],
		[
			"has unknown counts",
			{
				...edit(swap),
				edit: { path: "src/a.ts", add: 0, del: 0, unknownLines: true },
			},
			undefined,
		],
	])("shows no counts for an edit that %s", (_case, step, ask) => {
		expect(draw(step, false, ask).q("step-lines")).toBeNull();
	});
});

describe("an opened edit", () => {
	it("shows removed, added and unchanged lines, and no output once it succeeded", () => {
		const { q } = draw(edit(swap), true);
		expect(lines(q("step-change"))).toEqual([" one", "-two", "+2", " three"]);
		expect(q("step-output")).toBeNull();
	});

	it("shows a failed edit's error beside its lines", () => {
		const { q, text } = draw(edit(swap, false), true);
		expect(lines(q("step-change"))).toEqual([" one", "-two", "+2", " three"]);
		expect(text("step-output")).toBe("No match found");
	});

	it("shows a patch as it was sent", () => {
		const patch = "@@ -1,2 +1,2 @@\n one\n-two\n+2";
		const { q } = draw(edit({ path: "src/a.ts", patch }), true);
		expect(lines(q("step-change"))).toEqual([
			"@@ -1,2 +1,2 @@",
			" one",
			"-two",
			"+2",
		]);
	});

	it("reads a whole-file write as all added lines", () => {
		const change = editChange({ path: "a.ts", content: "one\ntwo\n" });
		expect(change && changeText(change)).toBe("+one\n+two");
	});
});

describe("an opened call with no text", () => {
	const ask = (state: AskRecord["state"]): AskRecord => ({
		askId: "a1",
		title: "make check",
		detail: "make check",
		input: null,
		server: null,
		at: "2026-01-05T10:00:00.000Z",
		clamped: false,
		state,
	});
	it.each([
		["that finished", { ok: true }, undefined, "No text came back."],
		["that was denied", { ok: null }, ask("denied"), "It never ran."],
		[
			"awaiting an answer",
			{ ok: null },
			ask("waiting"),
			"Waiting for your answer.",
		],
	])("says so for one %s", (_case, over, asked, words) => {
		const step = { ...plain, ...over, output: null };
		expect(draw(step, true, asked).text("step-output")).toBe(words);
	});
});

it("an opened step's output takes keyboard focus, so the arrow keys scroll it", () => {
	draw({ ...plain, output: "line\n".repeat(200) }, true);
	const box = document.querySelector<HTMLElement>('[aria-label="Output"]');
	expect(box?.tabIndex).toBe(0);
	box?.focus();
	expect(document.activeElement?.getAttribute("aria-label")).toBe("Output");
});
