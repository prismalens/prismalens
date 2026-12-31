// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OptionGroup } from "./OptionGroup";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.innerHTML = "";
});

const draw = async (over: Partial<Parameters<typeof OptionGroup>[0]> = {}) => {
	const onChange = vi.fn();
	await act(async () =>
		root.render(
			<TooltipProvider>
				<OptionGroup
					label="Effort"
					testId="strip"
					options={[
						{ id: "a", name: "Low" },
						{
							id: "b",
							name: "Medium",
							unavailable: true,
							hint: "Nova has no Medium",
						},
						{ id: "c", name: "High" },
					]}
					value="c"
					onChange={onChange}
					{...over}
				/>
			</TooltipProvider>,
		),
	);
	return onChange;
};
const radio = (name: string) =>
	host.querySelector<HTMLElement>(`[data-option][aria-label="${name}"]`)!;
const key = (k: string) =>
	act(async () => {
		document.activeElement?.dispatchEvent(
			new KeyboardEvent("keydown", { key: k, bubbles: true }),
		);
	});
const focused = () => document.activeElement?.getAttribute("aria-label");

describe("OptionGroup", () => {
	it("moves focus alone on the arrows, wrapping at both ends", async () => {
		const onChange = await draw();
		await act(async () => radio("High").focus());
		await key("ArrowRight");
		expect(focused()).toBe("Low");
		await key("ArrowLeft");
		expect(focused()).toBe("High");
		expect(onChange).not.toHaveBeenCalled();
	});

	// Enter and Space press a native button, which is the click here.
	it("calls onChange for a press, on the option already shown too", async () => {
		const onChange = await draw();
		expect(radio("High").tagName).toBe("BUTTON");
		await act(async () => radio("High").click());
		await act(async () => radio("Low").click());
		expect(onChange.mock.calls).toEqual([["c"], ["a"]]);
	});

	it("keeps an unavailable option in place, picks nothing and shows why", async () => {
		const onChange = await draw();
		expect(radio("Medium").getAttribute("aria-disabled")).toBe("true");
		await act(async () => radio("Medium").click());
		expect(onChange).not.toHaveBeenCalled();
		expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
			"Nova has no Medium",
		);
	});

	it("disables every option while locked", async () => {
		const onChange = await draw({ locked: "The agent is working" });
		for (const name of ["Low", "Medium", "High"])
			await act(async () => radio(name).click());
		expect(onChange).not.toHaveBeenCalled();
		expect(
			[...host.querySelectorAll("[data-option]")].map((r) =>
				r.getAttribute("aria-disabled"),
			),
		).toEqual(["true", "true", "true"]);
	});

	it("shows the given words in the strip's place", async () => {
		await draw({ instead: "Set by Nova" });
		expect(host.querySelector("fieldset")).toBeNull();
		expect(host.textContent).toBe("EffortSet by Nova");
	});

	it("resets from beside the label and leaves focus in the row", async () => {
		const onReset = vi.fn();
		await draw({ reset: { label: "Back to Nova's default", onReset } });
		await act(async () =>
			host
				.querySelector<HTMLElement>('[aria-label="Back to Nova\'s default"]')!
				.click(),
		);
		expect(onReset).toHaveBeenCalledOnce();
		expect(focused()).toBe("High");
	});
});
