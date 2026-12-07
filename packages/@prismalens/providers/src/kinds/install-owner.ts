// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineKind, guard } from "@prismalens/registry";
import { z } from "zod";
import { defineInstallOwner } from "../install-owner.ts";

const text = z.string().min(1);

export const installOwner = defineKind({
	name: "installOwner",
	suffix: ".install-owner.ts",
	about: "An install's owner, update action and supported release channels.",
	keywords: ["install owner", "update action", "install channel"],
	schema: z.object({
		kind: z.literal("installOwner"),
		id: text,
		label: text,
		cli: z.function().optional(),
		desktop: z.union([text, z.function(), z.null()]).optional(),
		nightly: text.optional(),
		stamp: text.optional(),
		format: text.optional(),
		packages: z
			.object({
				stable: z.object({ cli: text, desktop: text }),
				nightly: z.object({ cli: text, desktop: text }),
			})
			.optional(),
	}),
	refs: {},
	define: defineInstallOwner,
	scaffold: {
		dir: "src",
		imports: ['import { defineInstallOwner } from "./install-owner.ts";'],
		entry:
			'export const {{name}} = defineInstallOwner({ kind: "installOwner", id: "{{id}}", label: "{{label}}", desktop: null });',
		test: false,
	},
	guards: [
		guard(
			"action",
			"Declare the update action or set desktop to null for a source checkout.",
			(context) =>
				Array.from(context.live("installOwner").values()).flatMap((row) =>
					"cli" in row || "desktop" in row
						? []
						: [`${row.id} has no update action`],
				),
		),
	],
});
