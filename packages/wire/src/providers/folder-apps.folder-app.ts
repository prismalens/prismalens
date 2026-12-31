// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineFolderApp } from "./folder-app.ts";

export const vscode = defineFolderApp({
	id: "vscode",
	label: "VS Code",
	opens: "editor",
	order: 1,
});

export const cursor = defineFolderApp({
	id: "cursor",
	label: "Cursor",
	opens: "editor",
	order: 2,
});

export const zed = defineFolderApp({
	id: "zed",
	label: "Zed",
	opens: "editor",
	order: 3,
});

export const jetbrains = defineFolderApp({
	id: "jetbrains",
	label: "JetBrains",
	opens: "editor",
	order: 4,
});

export const sublime = defineFolderApp({
	id: "sublime",
	label: "Sublime Text",
	opens: "editor",
	order: 5,
});

export const windowsTerminal = defineFolderApp({
	id: "windows-terminal",
	label: "Windows Terminal",
	opens: "terminal",
	order: 6,
});

export const gitBash = defineFolderApp({
	id: "git-bash",
	label: "Git Bash",
	opens: "terminal",
	order: 7,
});

export const macosTerminal = defineFolderApp({
	id: "macos-terminal",
	label: "Terminal",
	opens: "terminal",
	order: 8,
});

export const iterm2 = defineFolderApp({
	id: "iterm2",
	label: "iTerm2",
	opens: "terminal",
	order: 9,
});

export const gnomeTerminal = defineFolderApp({
	id: "gnome-terminal",
	label: "GNOME Terminal",
	opens: "terminal",
	order: 10,
});

export const konsole = defineFolderApp({
	id: "konsole",
	label: "Konsole",
	opens: "terminal",
	order: 11,
});
