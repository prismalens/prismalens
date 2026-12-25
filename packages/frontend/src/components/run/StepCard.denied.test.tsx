// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AskRecord } from "@/lib/run-asks";
import type { RunStep } from "./run-steps";
import { StepCard } from "./StepCard";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

const step: RunStep = {
	n: 1,
	callId: "c1",
	title: "make check",
	command: "make check",
	kind: "command",
	shell: true,
	verb: "Running",
	ok: null,
	unfinished: false,
	output: null,
	at: "",
	took: null,
	input: null,
};
const ask: AskRecord = {
	askId: "a1",
	title: "Run make check",
	detail: "make check",
	input: null,
	server: null,
	at: "2026-01-05T10:00:00.000Z",
	clamped: false,
	state: "denied",
};

it("reads a call with no result and a denied ask as Declined by you, not Running", () => {
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	act(() =>
		root.render(
			<TooltipProvider>
				<StepCard step={step} open={false} onToggle={() => {}} ask={ask} />
			</TooltipProvider>,
		),
	);
	expect(host.querySelector('[data-testid="step-verb"]')?.textContent).toBe(
		"Declined by you",
	);
	expect(host.querySelector('[aria-label="Running"]')).toBeNull();
	act(() => root.unmount());
	host.remove();
});
