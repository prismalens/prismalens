// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, expect, it, vi } from "vitest";
import { sendFeedbackTo } from "./feedback";
import { openOnHost } from "./open-on-host";

const dismiss = vi.fn();
const said = vi.fn();
const f = {
	key: "open:a",
	what: "No editor opened",
	next: "Set one under Settings, General.",
	elsewhere: "Copy the path to open it where you work.",
};

beforeEach(() => {
	said.mockReset().mockReturnValue({ dismiss });
	dismiss.mockReset();
	sendFeedbackTo(said);
});

it.each([
	{
		when: "nothing opened",
		call: () => Promise.resolve({ opened: false }),
		title: "No editor opened",
		description: "Set one under Settings, General.",
	},
	{
		when: "this device is not the host",
		call: () => Promise.reject({ code: "FORBIDDEN", message: "Only the owner" }),
		title: "Opens only on the host",
		description: "Copy the path to open it where you work.",
	},
	{
		when: "the server refused",
		call: () => Promise.reject(new Error("vscode is not installed")),
		title: "No editor opened",
		description: "vscode is not installed",
	},
])(
	"marks it a failure with its reason when $when, and clears it once it opens",
	async ({ call, title, description }) => {
		await openOnHost(call(), f);
		expect(
			said.mock.calls.map(([t]) => [t.title, t.description, t.variant]),
		).toEqual([[title, description, "destructive"]]);
		expect(dismiss).toHaveBeenCalledTimes(0);
		await openOnHost(Promise.resolve({ opened: true }), f);
		expect(dismiss).toHaveBeenCalledTimes(1);
		expect(said).toHaveBeenCalledTimes(1);
	},
);
