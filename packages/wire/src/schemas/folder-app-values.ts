// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so a menu reads these without loading a schema.
import * as entries from "../providers/folder-apps.folder-app.js";

type FolderAppEntry = (typeof entries)[keyof typeof entries];
export type FolderAppId = FolderAppEntry["id"];
/** The ones a file can open in, so the only ones "Open files in" may name. */
export type EditorId = Extract<FolderAppEntry, { opens: "editor" }>["id"];

/** The apps on a person's computer a folder may open in, in the order a menu lists them. */
export const FOLDER_APPS = Object.values(entries)
	.sort((a: FolderAppEntry, b: FolderAppEntry) => a.order - b.order)
	.map(({ id, label, opens }) => ({ id, label, kind: opens }));

export const FOLDER_APP_IDS = FOLDER_APPS.map((a) => a.id) as [
	FolderAppId,
	...FolderAppId[],
];
export const EDITOR_IDS = FOLDER_APPS.filter((a) => a.kind === "editor").map(
	(a) => a.id,
) as [EditorId, ...EditorId[]];
