// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Event route contracts
 */
import { oc } from "@orpc/contract";
import { z } from "zod";
import {
	EventQuerySchema,
	EventSchema,
	IdParamSchema,
} from "../schemas/index.js";

export const eventsContract = {
	/**
	 * List events with filtering
	 * GET /events
	 */
	list: oc
		.route({
			method: "GET",
			path: "/events",
			summary: "List events with optional filtering",
			tags: ["events"],
		})
		.input(EventQuerySchema)
		.output(z.array(EventSchema)),

	/**
	 * Get a single event by ID
	 * GET /events/:id
	 */
	get: oc
		.route({
			method: "GET",
			path: "/events/{id}",
			summary: "Get event by ID",
			tags: ["events"],
		})
		.input(IdParamSchema)
		.output(EventSchema),
};
