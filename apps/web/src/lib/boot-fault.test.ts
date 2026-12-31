// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BOOT_DEADLINE_MS } from "./boot-fault";
import { HEAD_SCRIPTS } from "./head-scripts";

const read = (file: string) =>
	readFileSync(join(process.cwd(), "src/components/shell", file), "utf8");
const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const loading = () => q("#boot [aria-busy=true]") !== null;
const alertText = () => q("#boot [role=alert] h2")?.textContent ?? null;

/** The page as index.html ships it, its head scripts run and its modules still on the way. */
function openPage(): HTMLScriptElement {
	document.body.innerHTML = `<div id="root"></div><div id="boot">${read("boot-frame.html")}<template id="boot-fault">${read("boot-fault.html")}</template></div>`;
	const entry = document.createElement("script");
	entry.type = "module";
	document.body.append(entry);
	for (const script of HEAD_SCRIPTS) new Function(script)();
	return entry;
}

const reload = vi.fn();
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal(
		"fetch",
		vi.fn(() => new Promise(() => {})),
	);
	vi.spyOn(window.location, "reload").mockImplementation(reload);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	reload.mockClear();
	document.body.innerHTML = "";
});

it("a first script that cannot be fetched ends the loading rows with a notice whose Reload reloads", () => {
	const entry = openPage();
	expect([loading(), alertText()]).toEqual([true, null]);

	entry.dispatchEvent(new Event("error"));
	expect([loading(), alertText()]).toEqual([
		false,
		"PrismaLens has not loaded",
	]);
	q("[data-testid=fault-retry]")?.click();
	expect(reload).toHaveBeenCalledTimes(1);
});

it("scripts that never answer end the loading rows at the deadline, not before", () => {
	openPage();
	vi.advanceTimersByTime(BOOT_DEADLINE_MS - 1);
	expect([loading(), alertText()]).toEqual([true, null]);
	vi.advanceTimersByTime(1);
	expect([loading(), alertText()]).toEqual([
		false,
		"PrismaLens has not loaded",
	]);
});

it("moves the keyboard to Reload only when it was on the frame the notice replaces", () => {
	const first = openPage();
	first.dispatchEvent(new Event("error"));
	expect(document.activeElement).toBe(document.body);

	const second = openPage();
	q("#boot [data-testid=nav-home]")?.focus();
	second.dispatchEvent(new Event("error"));
	expect(document.activeElement?.getAttribute("data-testid")).toBe(
		"fault-retry",
	);
});

it("leaves a page the app has drawn alone, and an image that fails to load", () => {
	const entry = openPage();
	const image = document.createElement("img");
	document.body.append(image);
	image.dispatchEvent(new Event("error"));
	expect([loading(), alertText()]).toEqual([true, null]);

	q("#boot")?.remove();
	entry.dispatchEvent(new Event("error"));
	vi.advanceTimersByTime(BOOT_DEADLINE_MS);
	expect(document.querySelector("[role=alert]")).toBeNull();
});
