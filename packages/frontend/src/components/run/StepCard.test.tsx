// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	HARNESS_DATA_NOTE,
	type TerminalAvailability,
} from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import type { AskRecord } from "@/lib/run-asks";
import { terminalStore } from "@/lib/terminal/store";
import { deriveSteps, type RunStep } from "./run-steps";
import { StepCard } from "./StepCard";

let availability: TerminalAvailability | undefined;
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => availability,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let unhost: (() => void) | undefined;
beforeEach(() => {
	container = document.createElement("ul");
	document.body.append(container);
	// The app root provides tooltips; the step's terminal icon has a hint.
	const inner = createRoot(container);
	root = {
		render: (node) =>
			inner.render(
				<ThemeProvider>
					<TooltipProvider>{node}</TooltipProvider>
				</ThemeProvider>,
			),
		unmount: () => inner.unmount(),
	} as Root;
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
	unhost?.();
	unhost = undefined;
});

const step = (over: Partial<RunStep> = {}): RunStep => ({
	n: 1,
	callId: "c1",
	title: "sed -n 1,80p worker/consumer.py",
	command: "sed -n 1,80p worker/consumer.py",
	kind: "command",
	shell: true,
	verb: "Ran",
	ok: true,
	unfinished: false,
	output: "import json",
	at: "",
	took: 0.2,
	input: null,
	...over,
});
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const render = (s: RunStep, open: boolean) =>
	act(() =>
		root.render(<StepCard step={s} open={open} onToggle={() => undefined} />),
	);

describe("A step's command (#931)", () => {
	it("offers Copy and Run in terminal in the expanded step, on the host with a terminal", () => {
		availability = { available: true };
		unhost = terminalStore.registerHost();
		render(step(), true);
		const chip = q("step-command");
		expect(chip?.textContent).toContain("sed -n 1,80p worker/consumer.py");
		// The copy is the block chrome's icon since 59f9936d5.
		expect(
			chip
				?.querySelector("[data-testid=block-copy]")
				?.getAttribute("aria-label"),
		).toBe("Copy command");
		expect(chip?.querySelector("[data-testid=run-in-terminal]")).not.toBeNull();
	});

	it("shows repo/ but copies the command as it ran", async () => {
		availability = { available: true };
		unhost = terminalStore.registerHost();
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText },
			configurable: true,
		});
		render(step({ command: "ls repo/api", run: "ls /ws/api" }), true);
		const chip = q("step-command");
		expect(chip?.querySelector("code")?.textContent).toBe("ls repo/api");
		const copy = chip?.querySelector<HTMLButtonElement>(
			"[data-testid=block-copy]",
		);
		await act(async () => copy?.click());
		expect(writeText).toHaveBeenCalledWith("ls /ws/api");
	});

	it("keeps the collapsed row quiet", () => {
		availability = { available: true };
		unhost = terminalStore.registerHost();
		render(step(), false);
		expect(q("step-command")).toBeNull();
		expect(q("run-in-terminal")).toBeNull();
	});

	it("offers Copy alone where no terminal can open", () => {
		availability = { available: false, reason: "not-host" };
		unhost = terminalStore.registerHost();
		render(step(), true);
		expect(
			q("step-command")
				?.querySelector("[data-testid=block-copy]")
				?.getAttribute("aria-label"),
		).toBe("Copy command");
		expect(q("run-in-terminal")).toBeNull();
	});

	it("gives a file read or a tool call no Run in terminal", () => {
		availability = { available: true };
		unhost = terminalStore.registerHost();
		render(step({ kind: "file", shell: false, command: "read a.py" }), true);
		expect(q("run-in-terminal")).toBeNull();
	});
});

describe("A step's node on the spine (#1020)", () => {
	it("draws its node kind, and a PrismaLens tool's outcome line as plain text", () => {
		render(
			step({ node: "knowledge", outcome: "INC-7 <i>retry</i> storm" }),
			false,
		);
		expect(q("step")?.getAttribute("data-node")).toBe("knowledge");
		expect(q("step-outcome")?.textContent).toBe("INC-7 <i>retry</i> storm");
		expect(q("step-outcome")?.querySelector("i")).toBeNull();
	});

	it("falls back to its file or command kind when no node was derived", () => {
		render(step({ kind: "file" }), false);
		expect(q("step")?.getAttribute("data-node")).toBe("read");
		render(step(), false);
		expect(q("step")?.getAttribute("data-node")).toBe("command");
		expect(q("step-outcome")).toBeNull();
	});
});

describe("A PrismaLens tool's step header (#1020)", () => {
	it.each([false, true])(
		"shows its result without the line written for the agent, open: %s",
		(open) => {
			const at = {
				runId: "00000000-0000-4000-8000-000000000001",
				branchId: "main",
				path: [],
				ts: "2026-11-03T10:00:00Z",
				label: null,
			};
			const name = "mcp__prismalens-1__artifact_publish";
			const said = `${HARNESS_DATA_NOTE}\nPublished guide.md`;
			const [published] = deriveSteps([
				{
					kind: "agent_step",
					...at,
					seq: 0,
					text: "",
					toolCalls: [{ toolCallId: "a", name, args: {} }],
				},
				{
					kind: "tool_result",
					...at,
					seq: 1,
					result: {
						name,
						toolCallId: "a",
						source: name,
						ok: true,
						preview: said,
					},
				},
				{
					kind: "harness_tool_call",
					...at,
					seq: 2,
					server: "prismalens-1",
					name: "pl_artifact_publish",
					at: at.ts,
					turn: "first",
					output: said,
				},
			]);
			render(published as RunStep, open);
			expect(container.textContent).toContain("Published guide.md");
			expect(container.textContent).not.toContain("PrismaLens data.");
		},
	);

	it("names the tool in plain words and keeps the raw call in the details", () => {
		availability = undefined;
		render(
			step({
				title: "Checked the run",
				command: 'pl_run_status (prismalens-1)({"q":"x"})',
				gateway: true,
				shell: false,
			}),
			true,
		);
		const header = q("step")?.querySelector("button");
		expect(header?.textContent).toContain("Checked the run");
		expect(header?.textContent).not.toContain("pl_run_status");
		expect(q("step-body")?.textContent).toContain("pl_run_status");
	});

	it("leaves out the verb on a finished gateway step and keeps a failed one", () => {
		const gw = { title: "Checked the run", gateway: true, shell: false };
		render(step(gw), false);
		expect(q("step-verb")).toBeNull();
		render(step({ ...gw, ok: false, verb: "Failed" }), false);
		expect(q("step-verb")?.textContent).toBe("Failed");
	});
});

describe("An approved step's answer", () => {
	const asked = (
		open: boolean,
		state: AskRecord["state"],
		over: Partial<AskRecord> = {},
	) =>
		act(() =>
			root.render(
				<StepCard
					step={step()}
					open={open}
					onToggle={() => undefined}
					ask={{ askId: "a1", state, ...over } as AskRecord}
				/>,
			),
		);
	const said = () => [
		q("step-approved")?.textContent ?? null,
		q("step-ask")?.textContent ?? null,
	];

	it("is said once on a closed step, on its own line once opened", () => {
		asked(false, "approved");
		expect(said()).toEqual(["You approved", null]);
		asked(true, "approved");
		expect(said()).toEqual([null, "You approved it"]);
	});

	it("keeps its line on a closed step for any other outcome", () => {
		asked(false, "denied");
		expect(said()).toEqual([null, "You declined it"]);
	});

	it("is not said on a closed step while its Always allow holds", () => {
		asked(false, "approved", { always: { id: "w" } as AskRecord["always"] });
		expect(said()).toEqual([null, null]);
	});
});
