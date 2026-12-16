// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Alert route contracts
 */
import { oc } from "@orpc/contract";
import { z } from "zod";
import {
	AlertQuerySchema,
	AlertStatsSchema,
	AlertWithRelationsSchema,
	paginatedResponseSchema,
} from "../schemas/index.js";

export const alertsContract = {
	/**
	 * List alerts with filtering
	 * GET /alerts
	 */
	list: oc
		.route({
			method: "GET",
			path: "/alerts",
			summary: "List alerts with optional filtering",
			tags: ["alerts"],
		})
		.input(AlertQuerySchema)
		.output(paginatedResponseSchema(AlertWithRelationsSchema)),

	/**
	 * Get alert statistics
	 * GET /alerts/stats
	 */
	getStats: oc
		.route({
			method: "GET",
			path: "/alerts/stats",
			summary: "Get alert statistics",
			tags: ["alerts"],
		})
		.input(z.object({}))
		.output(AlertStatsSchema),
};
