// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { defineKind, guard } from "../../registry/index.ts";
import { defineInstallOwner } from "../install-owner.ts";

const text = z.string().min(1);

type Admission = { artifacts?: unknown[]; jobs?: unknown[] } | undefined;
const admissionOf = (row: object): Admission =>
	"admission" in row ? (row.admission as Admission) : undefined;
/** An admission no artifact or job selects is never required (scripts/admission-rows.mjs). */
const selects = (admission: Admission) =>
	!!(admission?.artifacts?.length || admission?.jobs?.length);

export const installOwner = defineKind({
	name: "installOwner",
	suffix: ".install-owner.ts",
	about: "An install's owner, update action and supported release channels.",
	keywords: ["install owner", "update action", "install channel"],
	schema: z.object({
		kind: z.literal("installOwner"),
		id: text,
		label: text,
		distributed: z.boolean(),
		admission: z
			.object({
				os: z.array(z.enum(["linux", "darwin", "win32"])).min(1),
				artifacts: z.array(text).optional(),
				jobs: z.array(text).optional(),
			})
			.optional(),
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
		dir: "src/providers",
		imports: ['import { defineInstallOwner } from "./install-owner.ts";'],
		entry:
			'export const {{name}} = defineInstallOwner({ kind: "installOwner", id: "{{id}}", label: "{{label}}", distributed: false, desktop: null });',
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
		guard(
			"distributed",
			"Set distributed, and give admission exactly when it is true.",
			(context) =>
				Array.from(context.live("installOwner").values()).flatMap((row) =>
					!("distributed" in row)
						? [`${row.id} has no distributed field`]
						: row.distributed && !admissionOf(row)
							? [`${row.id} is distributed but declares no admission`]
							: !row.distributed && "admission" in row
								? [`${row.id} is not distributed but declares admission`]
								: row.distributed && !selects(admissionOf(row))
									? [`${row.id} declares admission with no artifacts or jobs`]
									: [],
				),
		),
	],
});
