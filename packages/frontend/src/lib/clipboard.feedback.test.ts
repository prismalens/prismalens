// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, expect, it, vi } from "vitest";
import { feedbackScreen } from "@/test/feedback-screen";
import { copyPending, copyText } from "./clipboard";

/** Holds the failure notice's own load, as on a slow link. */
const notice = vi.hoisted(() => ({ load: Promise.resolve() }));
vi.mock("./clipboard-toast", async (original) => {
	await notice.load;
	return original();
});

const BLOCKED =
	"Not copied: The browser kept the clipboard closed to this page. Save the text as a file instead.";
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
	writeText = vi.fn();
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: { writeText },
	});
	Object.defineProperty(document, "execCommand", {
		configurable: true,
		value: () => false,
	});
	vi.stubGlobal("ClipboardItem", undefined);
});

// First in the file: the notice's module is loaded once.
it("a failed copy whose notice loads after the same copy worked says nothing", async () => {
	const screen = feedbackScreen();
	let loaded = () => {};
	notice.load = new Promise((r) => {
		loaded = r;
	});
	writeText.mockRejectedValueOnce(new Error("denied")).mockResolvedValue(null);
	const first = copyText("pods restarted");
	await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
	expect(await copyText("pods restarted")).toBe(true);
	loaded();
	expect(await first).toBe(false);
	expect(screen.shown()).toBeNull();
	expect(screen.standing()).toBeNull();
});

it("a failed copy stays said when another text that starts the same is copied, and clears with its own", async () => {
	const screen = feedbackScreen();
	const start = "x".repeat(600);
	writeText.mockRejectedValueOnce(new Error("denied")).mockResolvedValue(null);
	expect(await copyText(`${start}a`)).toBe(false);
	expect(screen.standing()).toBe(BLOCKED);
	await copyText(`${start}b`);
	expect(screen.standing()).toBe(BLOCKED);
	await copyText(`${start}a`);
	expect(screen.standing()).toBeNull();
});

it("text that did not load stays said when another of the same file name is copied, and clears with its own", async () => {
	const screen = feedbackScreen();
	writeText.mockResolvedValue(null);
	const said =
		"Not copied: PrismaLens couldn't load the text to copy. Try again.";
	const transcript = (id: string, text: Promise<string>) =>
		copyPending(text, undefined, { file: "transcript.txt", source: id });
	await transcript("a", Promise.reject(new Error("offline")));
	expect(screen.standing()).toBe(said);
	await transcript("b", Promise.resolve("Thread b"));
	expect(screen.standing()).toBe(said);
	await transcript("a", Promise.resolve("Thread a"));
	expect(screen.standing()).toBeNull();
	expect(writeText.mock.calls).toEqual([["Thread b"], ["Thread a"]]);
});
