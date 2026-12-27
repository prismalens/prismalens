// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { PriceForm } from "./PriceOverrides";

const find = <T extends Element = HTMLInputElement>(testId: string) =>
	document.body.querySelector<T>(`[data-testid="${testId}"]`) as T;
const type = (testId: string, value: string) =>
	act(async () => {
		const input = find(testId);
		// React tracks the value through the element's own setter.
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
const form = async () => {
	const onSave = vi.fn();
	const app = await renderWithApp(
		<PriceForm
			agents={["opencode"]}
			initial={{ agent: "opencode", model: "m" }}
			onSave={onSave}
			onCancel={() => {}}
		/>,
	);
	return { app, onSave, save: () => find<HTMLButtonElement>("price-save") };
};

describe("PriceForm", () => {
	it.each(["$3", "$ 3"])("reads %s as 3 and saves it", async (typed) => {
		const { app, onSave, save } = await form();
		await type("price-input", typed);
		await type("price-output", typed);
		expect(save().disabled).toBe(false);
		await act(async () => save().click());
		expect(onSave.mock.calls).toEqual([
			[
				{
					agent: "opencode",
					provider: null,
					model: "m",
					perMillion: { input: 3, output: 3 },
				},
			],
		]);
		await app.unmount();
	});

	it.each(["abc", "-1"])(
		"keeps Save disabled while a price reads %s",
		async (typed) => {
			const { app, save } = await form();
			await type("price-input", typed);
			await type("price-output", "3");
			expect(save().disabled).toBe(true);
			await type("price-input", "3");
			expect(save().disabled).toBe(false);
			await type("price-output", typed);
			expect(save().disabled).toBe(true);
			await app.unmount();
		},
	);
});
