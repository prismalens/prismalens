// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a person answered "Always allow" to, held by PrismaLens for every agent, and taking it back. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { AskAllowanceSchema } from "../schemas/asks.js";
import { oc } from "./access.js";

export const AllowanceSchema = /* @__PURE__ */ lazySchema(() =>
	AskAllowanceSchema.extend({
		id: z.string().uuid(),
		/** The project, or the thread outside any project, it was given in; `name` is null once that is gone. */
		place: z.object({
			kind: z.enum(["project", "thread"]),
			id: z.string(),
			name: z.string().nullable(),
		}),
		/** It counts in every project and thread, not only its own place. */
		everywhere: z.boolean(),
		at: z.string().datetime(),
		/** The ask it answered, whose line in the conversation shows it. */
		askId: z.string().uuid().optional(),
	}),
);
export type Allowance = z.infer<typeof AllowanceSchema>;

export const allowancesContract = {
	/** GET /allowances: newest first. */
	list: oc
		.route({
			method: "GET",
			path: "/allowances",
			summary: "List what is always allowed",
			tags: ["allowances"],
		})
		.output(z.array(AllowanceSchema)),

	/** PATCH /allowances/:id: whether it counts in every project or only in its own place. */
	setEverywhere: oc
		.route({
			method: "PATCH",
			path: "/allowances/{id}",
			summary: "Choose where something is always allowed",
			tags: ["allowances"],
		})
		.meta({ access: "answer" })
		.input(z.object({ id: z.string().uuid(), everywhere: z.boolean() }))
		.output(z.array(AllowanceSchema)),

	/** DELETE /allowances/:id: the next such call asks again, in a running thread too. */
	remove: oc
		.route({
			method: "DELETE",
			path: "/allowances/{id}",
			summary: "Stop allowing something always",
			tags: ["allowances"],
		})
		.meta({ access: "answer" })
		.input(z.object({ id: z.string().uuid() }))
		.output(z.array(AllowanceSchema)),
};
