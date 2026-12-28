// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	ListScheduleMessagesSchema,
	MoveThreadScheduleSchema,
	SCHEDULE_VIEW_ONLY,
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
	ThreadScheduleIdSchema,
	ThreadScheduleSchema,
	UpdateThreadScheduleSchema,
} from "../schemas/index.js";
/**
 * Scheduled task route contracts (#979). Reads are open to every paired device; writes answer
 * FORBIDDEN unless the caller is the host.
 */
import { oc } from "./access.js";
import { RESTORE_ERRORS, RestoreRemovedSchema } from "./restore.js";

const OPERATE = { access: "operate", refusal: SCHEDULE_VIEW_ONLY } as const;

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
		.input(ListScheduleMessagesSchema)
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
		.meta(OPERATE)
		.input(ScheduleInputSchema)
		.output(ScheduleSchema),

	update: oc
		.route({
			method: "PUT",
			path: "/schedules/{id}",
			summary: "Change a schedule",
			tags: ["schedules"],
		})
		.meta(OPERATE)
		.input(ScheduleUpdateSchema)
		.output(ScheduleUpdatedSchema),

	setEnabled: oc
		.route({
			method: "POST",
			path: "/schedules/{id}/enabled",
			summary: "Pause or resume a schedule",
			tags: ["schedules"],
		})
		.meta(OPERATE)
		.input(ScheduleEnabledSchema)
		.output(ScheduleSchema),

	runNow: oc
		.route({
			method: "POST",
			path: "/schedules/{id}/run",
			summary: "Run a schedule now",
			tags: ["schedules"],
		})
		.meta(OPERATE)
		.input(ScheduleIdSchema)
		.output(ScheduleTickSchema),

	moveThreadSchedule: oc
		.route({
			method: "PATCH",
			path: "/schedules/in-threads/{jobId}/thread",
			summary: "Put a schedule whose thread is gone on another thread",
			tags: ["schedules"],
		})
		.meta(OPERATE)
		.input(MoveThreadScheduleSchema)
		.output(ThreadScheduleSchema),

	updateThreadSchedule: oc
		.route({
			method: "PATCH",
			path: "/schedules/in-threads/{jobId}",
			summary: "Change or switch a thread's schedule, its thread gone or not",
			tags: ["schedules"],
		})
		.meta(OPERATE)
		.input(UpdateThreadScheduleSchema)
		.output(ThreadScheduleSchema),

	removeThreadSchedule: oc
		.route({
			method: "DELETE",
			path: "/schedules/in-threads/{jobId}",
			summary: "Delete a thread's schedule, its thread gone or not",
			tags: ["schedules"],
		})
		.meta(OPERATE)
		.input(ThreadScheduleIdSchema)
		.output(z.object({ removed: z.boolean() })),

	remove: oc
		.route({
			method: "DELETE",
			path: "/schedules/{id}",
			summary: "Delete a schedule",
			tags: ["schedules"],
		})
		.meta(OPERATE)
		.input(ScheduleIdSchema)
		.output(z.object({ ok: z.literal(true), undo: z.string().uuid() })),

	restore: oc
		.route({
			method: "POST",
			path: "/schedules/restore",
			summary: "Put a deleted schedule back with its run history",
			tags: ["schedules"],
		})
		.meta(OPERATE)
		.input(RestoreRemovedSchema)
		.output(ScheduleSchema)
		.errors(RESTORE_ERRORS),
};
