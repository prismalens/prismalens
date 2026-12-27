// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createContext, type ReactNode, use, useEffect, useState } from "react";
import { desktopBridge } from "@/lib/desktop";
import {
	applyTheme,
	getThemeChoice,
	setTheme as persistTheme,
	resolveTheme,
	SYSTEM_DARK,
	type Theme,
	type ThemeChoice,
} from "@/lib/theme";

interface ThemeContextValue {
	/** What shows now. */
	theme: Theme;
	/** What Appearance stores: a theme, or the OS's (#848). */
	choice: ThemeChoice;
	setTheme: (choice: ThemeChoice) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

interface ThemeProviderProps {
	children: ReactNode;
}

export function ThemeProvider({ children }: ThemeProviderProps) {
	const [choice, setChoice] = useState<ThemeChoice>(() => getThemeChoice());
	const [theme, setThemeState] = useState<Theme>(() => resolveTheme(choice));

	useEffect(() => {
		applyTheme(theme);
		const desktop = desktopBridge();
		if (desktop) {
			document.documentElement.dataset.desktop = desktop.platform;
			desktop.setTheme(theme);
		}
	}, [theme]);

	// System follows the OS while the page is open.
	useEffect(() => {
		if (choice !== "system") return;
		const mql = window.matchMedia(SYSTEM_DARK);
		const onChange = () => setThemeState(resolveTheme("system"));
		mql.addEventListener("change", onChange);
		return () => mql.removeEventListener("change", onChange);
	}, [choice]);

	function setTheme(val: ThemeChoice) {
		persistTheme(val);
		setChoice(val);
		setThemeState(resolveTheme(val));
	}

	return (
		<ThemeContext value={{ theme, choice, setTheme }}>{children}</ThemeContext>
	);
}

/** The side of the syntax themes in use; light where nothing chose, as the page itself is. */
export function useMode(): "dark" | "light" {
	return use(ThemeContext)?.theme === "dark" ? "dark" : "light";
}

export function useTheme() {
	const val = use(ThemeContext);
	if (!val) {
		throw new Error("useTheme must be used within a ThemeProvider");
	}
	return val;
}
