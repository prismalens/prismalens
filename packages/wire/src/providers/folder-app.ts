// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export interface FolderAppSpec {
	/** The person's default app is stored by it. */
	id: string;
	/** The app's own name. */
	label: string;
	/** A file can open in an editor, and only a folder in a terminal. */
	opens: "editor" | "terminal";
	/** Its place in a menu, from the top. */
	order: number;
}

export const defineFolderApp = <const Spec extends FolderAppSpec>(
	spec: Spec,
) => ({ ...spec, kind: "folderApp" as const });
