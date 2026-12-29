// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	FONT_COOKIE,
	SYSTEM_FONT_STACK,
	applyInterfaceFont,
	getInterfaceFont,
	setInterfaceFont,
} from "./appearance";
import { PRE_PAINT } from "./head-scripts";
import { readCookie } from "./theme";

beforeEach(() => {
	document.cookie = `${FONT_COOKIE}=; path=/; max-age=0`;
	document.documentElement.style.removeProperty("--font-sans");
	document.documentElement.removeAttribute("data-font");
});

afterEach(() => {
	document.cookie = `${FONT_COOKIE}=; path=/; max-age=0`;
	document.documentElement.style.removeProperty("--font-sans");
	document.documentElement.removeAttribute("data-font");
});

describe("interface font (case 3)", () => {
	it("uses IBM Plex Sans by default with no cookie and no inline styles", () => {
		expect(getInterfaceFont()).toBe("plex");
		expect(readCookie(FONT_COOKIE)).toBeNull();
		expect(
			document.documentElement.style.getPropertyValue("--font-sans"),
		).toBe("");
		expect(document.documentElement.hasAttribute("data-font")).toBe(false);
	});

	it("sets system font stack, data-font, and cookie when system is chosen", () => {
		setInterfaceFont("system");
		expect(getInterfaceFont()).toBe("system");
		expect(readCookie(FONT_COOKIE)).toBe("system");
		expect(
			document.documentElement.style.getPropertyValue("--font-sans"),
		).toBe(
			'-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, system-ui, sans-serif',
		);
		expect(document.documentElement.getAttribute("data-font")).toBe("system");
	});

	it("removes inline font-sans and data-font when switching back to plex", () => {
		setInterfaceFont("system");
		setInterfaceFont("plex");
		expect(getInterfaceFont()).toBe("plex");
		expect(
			document.documentElement.style.getPropertyValue("--font-sans"),
		).toBe("");
		expect(document.documentElement.hasAttribute("data-font")).toBe(false);
	});

	it("the pre-paint script puts the stored system font on the page before the app runs", () => {
		document.cookie = `${FONT_COOKIE}=system; path=/`;
		new Function(PRE_PAINT)();
		expect(
			document.documentElement.style.getPropertyValue("--font-sans"),
		).toBe(SYSTEM_FONT_STACK);
		expect(document.documentElement.getAttribute("data-font")).toBe("system");
	});
});
