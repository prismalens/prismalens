// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createToaster } from "@ui-sdk/core/toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each test starts as a page does: the drawing code has not loaded.
let app: typeof import("./toast");
let attention: typeof import("./attention/attention-toasts");
beforeEach(async () => {
	vi.resetModules();
	app = await import("./toast");
	attention = await import("./attention/attention-toasts");
});
afterEach(() => app.toaster.dismiss());

const titles = () => app.toaster.toasts().map((t) => t.title);
const event = (id: string, title: string) => ({
	id,
	title,
	body: "Open thread",
	threadId: `thread-${id}`,
	tone: "neutral" as const,
});

describe("toasts raised before the code that draws them loads", () => {
	it("keep one notice, the newest, and only a close the caller did not make says so", () => {
		const closed: string[] = [];
		app.toast({ title: "First", onClosed: () => closed.push("First") });
		const second = app.toast({
			title: "Second",
			onClosed: () => closed.push("Second"),
		});
		expect([titles(), app.showing("First"), app.showing("Second")]).toEqual([
			["Second"],
			false,
			true,
		]);
		second.dismiss();
		expect([titles(), closed]).toEqual([[], []]);
		app.toast({ title: "Third", onClosed: () => closed.push("Third") });
		app.toaster.dismiss();
		expect([titles(), closed]).toEqual([[], ["Third"]]);
	});

	it("update an event raised again under its id, and drop it once it is read elsewhere", () => {
		attention.showAttentionToast(event("e1", "Needs you"));
		app.toast({ title: "Copied" });
		attention.showAttentionToast(event("e1", "Needs you again"));
		expect(titles()).toEqual(["Copied", "Needs you again"]);
		attention.keepAttentionToasts(() => false);
		expect(titles()).toEqual(["Copied"]);
	});

	it("tell a listener when the last notice closes, not when a newer one replaces it", async () => {
		const empty = vi.fn();
		app.onToastsClosed(empty);
		app.toast({ title: "First" });
		const second = app.toast({ title: "Second" });
		await Promise.resolve();
		expect(empty).toHaveBeenCalledTimes(0);
		second.dismiss();
		await Promise.resolve();
		expect(empty).toHaveBeenCalledTimes(1);
	});
});

describe("once the drawing code has loaded", () => {
	it("the SDK's queue holds the waiting toasts in order, and an earlier handle still closes its own", async () => {
		const closed = vi.fn();
		const empty = vi.fn();
		app.onToastsClosed(empty);
		attention.showAttentionToast(event("e1", "Needs you"));
		const copied = app.toast({ title: "Copied", onClosed: closed });
		const queue = app.toaster.drawWith(createToaster());
		await Promise.resolve();
		expect([queue.toasts().map((t) => t.title), empty.mock.calls]).toEqual([
			["Copied", "Needs you"],
			[],
		]);
		copied.dismiss();
		await Promise.resolve();
		expect([
			queue.toasts().map((t) => t.title),
			closed.mock.calls.length,
			empty.mock.calls.length,
		]).toEqual([["Needs you"], 0, 1]);
		app.toast({ title: "Later", onClosed: closed });
		expect([queue.toasts().map((t) => t.title), titles()]).toEqual([
			["Later", "Needs you"],
			["Later", "Needs you"],
		]);
		queue.dismiss();
		expect([titles(), closed.mock.calls.length]).toEqual([[], 1]);
	});
});
