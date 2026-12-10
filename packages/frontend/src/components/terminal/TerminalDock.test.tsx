// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { TerminalPanel } from "./TerminalDock";

let fail = true;
vi.mock("./TerminalPanel", async () => {
	if (fail) throw new Error("Failed to fetch dynamically imported module");
	return { TerminalPanel: () => <p data-testid="terminal-ready">Shell</p> };
});

it("a terminal whose code could not load says so with Try again, never Opening forever (#1334 L3)", async () => {
	const hide = vi.fn();
	const { container } = await renderWithApp(
		<TerminalPanel open onHide={hide} />,
	);

	await vi.waitFor(() =>
		expect(container.querySelector('[role="status"]')?.textContent).toBe(
			"The terminal could not load.",
		),
	);
	const again = [...container.querySelectorAll("button")].find(
		(b) => b.textContent === "Try again",
	);
	expect(again?.textContent).toBe("Try again");
	expect(vi.mocked(hide)).not.toHaveBeenCalled();
	fail = false;
	vi.resetModules();
	await act(async () => again?.click());
	await vi.waitFor(() =>
		expect(
			container.querySelector('[data-testid="terminal-ready"]')?.textContent,
		).toBe("Shell"),
	);
});
