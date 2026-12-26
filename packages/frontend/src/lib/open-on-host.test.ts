// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { feedbackScreen } from "@/test/feedback-screen";
import { openOnHost } from "./open-on-host";

const f = {
	key: "open:a",
	what: "No editor opened",
	next: "Set one under Settings, General.",
	elsewhere: "Copy the path to open it where you work.",
};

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
		const screen = feedbackScreen();
		await openOnHost(call(), f);
		expect(screen.standing()).toBe(`${title}: ${description}`);
		await openOnHost(Promise.resolve({ opened: true }), f);
		expect(screen.standing()).toBeNull();
	},
);
