// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useToast } from "@/hooks/use-toast";
import { resetFeedback } from "@/lib/feedback";
import { saveErrors } from "@/lib/save-errors";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { RenameField } from "./RenameField";

const REFUSAL = "This device can view and answer, not change this.";

let toasts: ReturnType<typeof useToast>;
let onDone: ReturnType<typeof vi.fn<() => void>>;
let sent: unknown[];
function Page() {
	toasts = useToast();
	return <RenameField id="t1" title="Old name" onDone={onDone} />;
}
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

async function open(answer: () => unknown) {
	const app = await renderWithApp(<Page />, {
		api: {
			"threads.rename": ({ params, body }: ApiRequest) => {
				sent.push({ params, body });
				return answer();
			},
		},
		queryClient: new QueryClient({ mutationCache: saveErrors() }),
	});
	const input = app.container.querySelector("input") as HTMLInputElement;
	const form = app.container.querySelector("form") as HTMLFormElement;
	return {
		input,
		type: (text: string) =>
			act(async () => {
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(input, text);
				input.dispatchEvent(new Event("input", { bubbles: true }));
			}),
		enter: async () => {
			await act(async () => form.requestSubmit());
			await settle();
		},
		leave: () =>
			act(async () => {
				input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
			}),
	};
}
const shown = () =>
	toasts.toasts.filter((t) => t.open !== false).map((t) => t.title);

beforeEach(() => {
	onDone = vi.fn<() => void>();
	sent = [];
});
afterEach(() =>
	act(() => {
		resetFeedback();
		toasts.dismiss();
	}),
);

describe("renaming a thread in the list", () => {
	it("a refused name says why and stays in the open field, also when it is left", async () => {
		const field = await open(() => {
			throw new Error(REFUSAL);
		});
		await field.type("New name");
		await field.enter();
		expect(sent).toEqual([
			{ params: { id: "t1" }, body: { title: "New name" } },
		]);
		expect(shown()).toEqual([REFUSAL]);
		await field.leave();
		expect(onDone).not.toHaveBeenCalled();
		expect(field.input.value).toBe("New name");
		expect(field.input.readOnly).toBe(false);
	});

	it("a saved name closes the field once it is saved", async () => {
		let land = (_: unknown) => {};
		const field = await open(
			() =>
				new Promise((r) => {
					land = r;
				}),
		);
		await field.type("New name");
		expect(field.input.readOnly).toBe(false);
		await field.enter();
		// Typing now would be lost when the field closes.
		expect(field.input.readOnly).toBe(true);
		await field.leave();
		expect(onDone).not.toHaveBeenCalled();
		await act(async () => land({ id: "t1", title: "New name" }));
		await settle();
		expect(onDone).toHaveBeenCalledTimes(1);
		expect(shown()).toEqual([]);
	});

	it("takes a title of 500 characters and sends it whole", async () => {
		const field = await open(() => ({}));
		const long = "t".repeat(500);
		expect(field.input.getAttribute("maxlength")).toBeNull();
		await field.type(long);
		await field.enter();
		expect(sent).toEqual([{ params: { id: "t1" }, body: { title: long } }]);
	});

	it("leaving an edit that was not sent drops it", async () => {
		const field = await open(() => ({}));
		await field.type("New name");
		await field.leave();
		expect(onDone).toHaveBeenCalledTimes(1);
		expect(sent).toEqual([]);
	});
});
