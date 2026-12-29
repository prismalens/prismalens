// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Groups of threads, and the order a person gives a list by hand. */
import {
	AssignThreadsSchema,
	CreateThreadGroupResponseSchema,
	CreateThreadGroupSchema,
	DeleteThreadGroupResponseSchema,
	DeleteThreadGroupSchema,
	MoveThreadGroupSchema,
	PinOrderSchema,
	RestoreThreadGroupSchema,
	SettleGroupResponseSchema,
	ThreadGroupInfoSchema,
	ThreadGroupListSchema,
	ThreadGroupRefusalSchema,
	ThreadIdSchema,
	ThreadOrderResponseSchema,
	UndoResponseSchema,
	UndoThreadOrderSchema,
	UnorderThreadsSchema,
	UnsettleGroupResponseSchema,
	UnsettleGroupSchema,
	UpdateThreadGroupSchema,
} from "../schemas/index.js";
import { oc, type RouteMeta } from "./access.js";

/** One list for everyone who uses the app, so a device that may only view and answer can't rearrange it. */
export const ARRANGE_THREADS = {
	access: "operate",
	refusal: "This device can view and answer, not arrange threads.",
} as const satisfies RouteMeta;

const tags = ["threads"];
const REFUSALS = {
	CONFLICT: {
		data: ThreadGroupRefusalSchema,
		message: "The list cannot be changed as asked",
	},
};

export const threadGroupsContract = {
	/** GET /thread-groups - every group, flat, with its counts */
	list: oc
		.route({
			method: "GET",
			path: "/thread-groups",
			summary: "List thread groups",
			tags,
		})
		.output(ThreadGroupListSchema),

	/** POST /thread-groups - first on its level */
	create: oc
		.route({
			method: "POST",
			path: "/thread-groups",
			summary: "Create a thread group",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(CreateThreadGroupSchema)
		.output(CreateThreadGroupResponseSchema),

	/** PATCH /thread-groups/:id */
	update: oc
		.route({
			method: "PATCH",
			path: "/thread-groups/{id}",
			summary: "Rename or restyle a thread group",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(UpdateThreadGroupSchema)
		.output(ThreadGroupInfoSchema),

	/** POST /thread-groups/:id/move - level and order in one call */
	move: oc
		.route({
			method: "POST",
			path: "/thread-groups/{id}/move",
			summary: "Move a thread group",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(MoveThreadGroupSchema)
		.output(ThreadGroupInfoSchema)
		.errors(REFUSALS),

	/** POST /thread-groups/assign - into a group, out of one, or to another place in it */
	assign: oc
		.route({
			method: "POST",
			path: "/thread-groups/assign",
			summary: "Move threads into, out of or within a group",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(AssignThreadsSchema)
		.output(ThreadOrderResponseSchema)
		.errors(REFUSALS),

	/** POST /thread-groups/pin-order */
	pinOrder: oc
		.route({
			method: "POST",
			path: "/thread-groups/pin-order",
			summary: "Move a thread within Pinned",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(PinOrderSchema)
		.output(ThreadOrderResponseSchema)
		.errors(REFUSALS),

	/** POST /thread-groups/unorder - "Sort by activity" */
	unorder: oc
		.route({
			method: "POST",
			path: "/thread-groups/unorder",
			summary: "Sort a list by activity again",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(UnorderThreadsSchema)
		.output(ThreadOrderResponseSchema),

	/** POST /thread-groups/undo - takes back a create, assign, pin-order or unorder */
	undo: oc
		.route({
			method: "POST",
			path: "/thread-groups/undo",
			summary: "Undo a change to a list of threads",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(UndoThreadOrderSchema)
		.output(UndoResponseSchema),

	/**
	 * DELETE /thread-groups/:id?ifEmpty= - what it holds moves up a level. `detailed`, because a
	 * compact DELETE reads its body only and would ungroup past an `ifEmpty` in the query.
	 */
	delete: oc
		.route({
			method: "DELETE",
			inputStructure: "detailed",
			path: "/thread-groups/{id}",
			summary: "Ungroup a thread group",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(DeleteThreadGroupSchema)
		.output(DeleteThreadGroupResponseSchema)
		.errors(REFUSALS),

	/** POST /thread-groups/restore - the deleted group again, with the same id */
	restore: oc
		.route({
			method: "POST",
			path: "/thread-groups/restore",
			summary: "Undo ungrouping a thread group",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(RestoreThreadGroupSchema)
		.output(UndoResponseSchema)
		.errors(REFUSALS),

	/** POST /thread-groups/:id/settle - its finished threads, nested groups included */
	settle: oc
		.route({
			method: "POST",
			path: "/thread-groups/{id}/settle",
			summary: "Settle a group's finished threads",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(ThreadIdSchema)
		.output(SettleGroupResponseSchema),

	/** POST /thread-groups/unsettle */
	unsettle: oc
		.route({
			method: "POST",
			path: "/thread-groups/unsettle",
			summary: "Undo settling a group's finished threads",
			tags,
		})
		.meta(ARRANGE_THREADS)
		.input(UnsettleGroupSchema)
		.output(UnsettleGroupResponseSchema),
};
