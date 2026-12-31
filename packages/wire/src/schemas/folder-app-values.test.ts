// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	EDITOR_IDS,
	FOLDER_APP_IDS,
	FOLDER_APPS,
} from "./folder-app-values.js";
import { defineFolderApp } from "../providers/folder-app.js";
import { folderApp } from "../providers/kinds/folder-app.js";

describe("the apps a folder opens in", () => {
	it("lists every entry in its order, editors before terminals", () => {
		expect(FOLDER_APP_IDS).toEqual([
			"vscode",
			"cursor",
			"zed",
			"jetbrains",
			"sublime",
			"windows-terminal",
			"git-bash",
			"macos-terminal",
			"iterm2",
			"gnome-terminal",
			"konsole",
		]);
		expect(EDITOR_IDS).toEqual([
			"vscode",
			"cursor",
			"zed",
			"jetbrains",
			"sublime",
		]);
		expect(FOLDER_APPS[6]).toStrictEqual({
			id: "git-bash",
			label: "Git Bash",
			kind: "terminal",
		});
	});

	it("refuses two apps in one place", () => {
		const app = (id: string, order: number) =>
			defineFolderApp({ id, label: id, opens: "editor", order });
		const placed = folderApp.guards?.find((g) => g.name === "placed");
		const problems = (...apps: ReturnType<typeof app>[]) =>
			placed?.check({
				live: () => new Map(apps.map((a) => [a.id, a])),
			} as never);
		expect(problems(app("one", 1), app("two", 2))).toEqual([]);
		expect(problems(app("one", 1), app("two", 1))).toEqual([
			"one and two are both number 1",
		]);
	});
});
