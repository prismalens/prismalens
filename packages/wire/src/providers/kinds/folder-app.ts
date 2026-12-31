// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { defineKind, guard } from "../../registry/index.ts";
import { defineFolderApp, type FolderAppSpec } from "../folder-app.ts";

const text = z.string().trim().min(1);

/** Two apps in one place would list in the order their files happen to load. */
const placed = guard(
	"placed",
	"Give each folder app an order of its own.",
	(c) => {
		const at = new Map<number, string>();
		return (
			Array.from(c.live("folderApp").values()) as unknown as FolderAppSpec[]
		).flatMap((app) => {
			const other = at.get(app.order);
			at.set(app.order, app.id);
			return other
				? [`${other} and ${app.id} are both number ${app.order}`]
				: [];
		});
	},
);

export const folderApp = defineKind({
	name: "folderApp",
	suffix: ".folder-app.ts",
	about:
		"An editor or terminal on the person's computer that a folder can open in: its name, what it is, and its place in the Open in menu.",
	keywords: ["open in", "editor", "terminal", "folder app"],
	schema: z.object({
		kind: z.literal("folderApp"),
		id: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
		label: text,
		opens: z.enum(["editor", "terminal"]),
		order: z.number().int().positive(),
	}),
	refs: {},
	guards: [placed],
	define: defineFolderApp,
	scaffold: {
		dir: "src/providers",
		imports: ['import { defineFolderApp } from "./folder-app.ts";'],
		entry: `export const {{name}} = defineFolderApp({
	id: "{{id}}",
	label: "{{label}}",
	opens: "editor",
	order: 100,
});`,
		test: false,
	},
});
