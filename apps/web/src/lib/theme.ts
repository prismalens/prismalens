// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The theme, kept in a cookie. `head-scripts.ts` reads the same cookie from the HTML and stamps
 * the class on <html> before anything is drawn, so no load flashes the wrong theme.
 */

export type Theme = "light" | "dark";
/** What Appearance stores; `system` follows the OS (#848). */
export type ThemeChoice = Theme | "system";

export const THEME_COOKIE = "prismalens-theme";
export const DEFAULT_THEME: Theme = "dark";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Read a cookie value from `document.cookie`; null when absent. */
export function readCookie(name: string): string | null {
	if (typeof document === "undefined") return null;
	for (const part of document.cookie.split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key !== name) continue;
		try {
			return decodeURIComponent(rest.join("="));
		} catch {
			// A malformed percent-encoding is someone else's cookie bug; falling
			// back to the default beats throwing during first render.
			return null;
		}
	}
	return null;
}

/** Write a cookie for a year, scoped to the whole app. */
export function writeCookie(name: string, value: string): void {
	if (typeof document === "undefined") return;
	document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${ONE_YEAR_SECONDS}; SameSite=Lax`;
}

export const SYSTEM_DARK = "(prefers-color-scheme: dark)";

export function getThemeChoice(): ThemeChoice {
	const v = readCookie(THEME_COOKIE);
	return v === "light" || v === "system" ? v : DEFAULT_THEME;
}

/** The theme a choice shows now. */
export function resolveTheme(choice: ThemeChoice): Theme {
	if (choice !== "system") return choice;
	if (typeof window === "undefined") return DEFAULT_THEME;
	return window.matchMedia(SYSTEM_DARK).matches ? "dark" : "light";
}

export function getTheme(): Theme {
	return resolveTheme(getThemeChoice());
}

export function setTheme(choice: ThemeChoice): void {
	writeCookie(THEME_COOKIE, choice);
	applyTheme(resolveTheme(choice));
}

export function applyTheme(theme: Theme): void {
	if (typeof document !== "undefined") {
		document.documentElement.classList.toggle("dark", theme === "dark");
		document.documentElement.classList.toggle("light", theme === "light");
	}
}
