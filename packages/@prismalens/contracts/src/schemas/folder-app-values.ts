// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so a menu reads these without loading a schema.

/** What an app does with a folder. The file manager is the system's own, `system`. */
export type FolderAppKind = "editor" | "terminal" | "file-manager";

/** The apps on a person's computer a folder may open in, in the order a menu lists them. */
export const FOLDER_APPS = [
	{ id: "vscode", label: "VS Code", kind: "editor" },
	{ id: "cursor", label: "Cursor", kind: "editor" },
	{ id: "zed", label: "Zed", kind: "editor" },
	{ id: "jetbrains", label: "JetBrains", kind: "editor" },
	{ id: "sublime", label: "Sublime Text", kind: "editor" },
	{ id: "windows-terminal", label: "Windows Terminal", kind: "terminal" },
	{ id: "git-bash", label: "Git Bash", kind: "terminal" },
	{ id: "macos-terminal", label: "Terminal", kind: "terminal" },
	{ id: "iterm2", label: "iTerm2", kind: "terminal" },
	{ id: "gnome-terminal", label: "GNOME Terminal", kind: "terminal" },
	{ id: "konsole", label: "Konsole", kind: "terminal" },
] as const satisfies readonly {
	id: string;
	label: string;
	kind: FolderAppKind;
}[];

export type FolderAppId = (typeof FOLDER_APPS)[number]["id"];
export const FOLDER_APP_IDS = FOLDER_APPS.map((a) => a.id) as [
	FolderAppId,
	...FolderAppId[],
];
/** The ones a file can open in, so the only ones "Open files in" may name. */
export type EditorId = Extract<
	(typeof FOLDER_APPS)[number],
	{ kind: "editor" }
>["id"];
export const EDITOR_IDS = FOLDER_APPS.filter((a) => a.kind === "editor").map(
	(a) => a.id,
) as [EditorId, ...EditorId[]];
