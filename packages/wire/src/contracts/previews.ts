// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Settings, Previews: the unfinished add-ons this build lists, and their switches. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { oc } from "./access.js";

export const PreviewSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		label: z.string(),
		sentence: z.string(),
		on: z.boolean(),
		/**
		 * `unreadable`: its switch could not be read, so it is off whatever the person chose.
		 * `not_started`: on, but it could not start. `not_stopped`: off, but part of it still runs.
		 */
		problem: z.enum(["unreadable", "not_started", "not_stopped"]).nullable(),
		turnedOff: z.object({ says: z.string(), stopsWork: z.boolean() }),
		/** The public issue that tracks it, when one does. */
		issue: z.string().nullable(),
	}),
);
export type Preview = z.infer<typeof PreviewSchema>;

export const previewsContract = {
	/** GET /previews: empty when this build lists none. */
	list: oc
		.route({
			method: "GET",
			path: "/previews",
			summary: "List the unfinished features and which are on",
			tags: ["previews"],
		})
		.output(z.array(PreviewSchema)),

	/** PUT /previews/:id. Owner only; no agent tool and no command does this. */
	set: oc
		.route({
			method: "PUT",
			path: "/previews/{id}",
			summary: "Turn an unfinished feature on or off",
			tags: ["previews"],
		})
		.meta({
			access: "owner",
			refusal: "Only the owner can turn a preview on or off.",
		})
		.input(z.object({ id: z.string().min(1), on: z.boolean() }))
		.output(z.array(PreviewSchema)),
};
