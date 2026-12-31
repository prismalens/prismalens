// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	SCHEDULE_HOST_ONLY,
	ScheduleDetailQuerySchema,
	ScheduleDetailSchema,
	ScheduleEnabledSchema,
	ScheduleIdSchema,
	ScheduleInputSchema,
	ScheduleListResponseSchema,
	ScheduleMessagePageSchema,
	SchedulePreviewInputSchema,
	SchedulePreviewSchema,
	ScheduleSchema,
	ScheduleTickSchema,
	ScheduleUpdatedSchema,
	ScheduleUpdateSchema,
} from "../schemas/index.js";
/**
 * Scheduled task route contracts (#979). Reads are open to every paired device; writes answer
 * FORBIDDEN unless the caller is the host.
 */
import { oc } from "./access.js";

const OWNER = { access: "owner", refusal: SCHEDULE_HOST_ONLY } as const;

export const schedulesContract = {
	list: oc
		.route({
			method: "GET",
			path: "/schedules",
			summary: "List every schedule, those of threads too",
			tags: ["schedules"],
		})
		.input(z.object({}).optional())
		.output(ScheduleListResponseSchema),

	get: oc
		.route({
			method: "GET",
			path: "/schedules/{id}",
			summary: "A schedule and its runs",
			tags: ["schedules"],
		})
		.input(ScheduleDetailQuerySchema)
		.output(ScheduleDetailSchema),

	messages: oc
		.route({
			method: "GET",
			path: "/schedules/{id}/messages",
			summary: "List the threads a schedule started",
			tags: ["schedules"],
		})
		.input(ScheduleDetailQuerySchema)
		.output(ScheduleMessagePageSchema),

	preview: oc
		.route({
			method: "POST",
			path: "/schedules/preview",
			summary: "Describe a recurrence and its next runs",
			tags: ["schedules"],
		})
		.meta({ access: "view" })
		.input(SchedulePreviewInputSchema)
		.output(SchedulePreviewSchema),

	create: oc
		.route({
			method: "POST",
			path: "/schedules",
			summary: "Create a schedule",
			tags: ["schedules"],
		})
		.meta(OWNER)
		.input(ScheduleInputSchema)
		.output(ScheduleSchema),

	update: oc
		.route({
			method: "PUT",
			path: "/schedules/{id}",
			summary: "Change a schedule",
			tags: ["schedules"],
		})
		.meta(OWNER)
		.input(ScheduleUpdateSchema)
		.output(ScheduleUpdatedSchema),

	setEnabled: oc
		.route({
			method: "POST",
			path: "/schedules/{id}/enabled",
			summary: "Pause or resume a schedule",
			tags: ["schedules"],
		})
		.meta(OWNER)
		.input(ScheduleEnabledSchema)
		.output(ScheduleSchema),

	runNow: oc
		.route({
			method: "POST",
			path: "/schedules/{id}/run",
			summary: "Run a schedule now",
			tags: ["schedules"],
		})
		.meta(OWNER)
		.input(ScheduleIdSchema)
		.output(ScheduleTickSchema),

	remove: oc
		.route({
			method: "DELETE",
			path: "/schedules/{id}",
			summary: "Delete a schedule",
			tags: ["schedules"],
		})
		.meta(OWNER)
		.input(ScheduleIdSchema)
		.output(z.object({ ok: z.literal(true) })),
};
