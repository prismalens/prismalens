// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import { StepsList } from "./ThreadFilesAndSteps";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("StepsList", () => {
	it("a failed step shows its row with class text-danger and clicking it calls onJump", async () => {
		const onJump = vi.fn();
		const failedStep: RunStep = {
			n: 3,
			callId: "call-3",
			title: "Run test suite",
			command: "pnpm test",
			kind: "command",
			verb: "run",
			ok: false,
			unfinished: false,
			output: null,
			at: "2026-11-10T12:00:00.000Z",
			took: null,
			input: null,
		};

		await act(async () => {
			root.render(
				<StepsList
					steps={[failedStep]}
					onJump={onJump}
					files={{ stepFile: () => null, onOpen: vi.fn() }}
				/>,
			);
		});

		const rowBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="steps-row"]',
		);
		expect(rowBtn?.getAttribute("data-step")).toBe("3");
		const dangerTitle = rowBtn?.querySelector(".text-danger");
		expect(dangerTitle?.textContent).toBe("Run test suite");

		await act(async () => {
			rowBtn?.click();
		});

		expect(onJump).toHaveBeenCalledWith(3);
	});
});
