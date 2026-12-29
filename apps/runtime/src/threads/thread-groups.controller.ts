// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ARRANGE_THREADS, threadGroupsContract } from "@prismalens/wire";
import { requireOperate } from "../host/access/owner.js";
import { implement } from "../shared/utils/implement.js";
import { contract, type HttpFace } from "../transport/http/route.js";
import { sharedRead } from "../transport/live/shared-read.js";
import { ThreadGroupsService } from "./thread-groups.service.js";

const arranging = (request: unknown) =>
	requireOperate(request, ARRANGE_THREADS.refusal);

/** Groups of threads and hand order. */
@Injectable()
export class ThreadGroupsController {
	static readonly http: HttpFace<ThreadGroupsController> = {
		routes: { routes: contract },
	};

	constructor(private readonly groups: ThreadGroupsService) {}

	routes() {
		return {
			// GET /thread-groups
			list: implement(threadGroupsContract.list).handler(({ context }) =>
				sharedRead(
					"thread-groups",
					null,
					() => this.groups.list(),
					context.request,
				),
			),

			// POST /thread-groups
			create: implement(threadGroupsContract.create).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.create(input);
				},
			),

			// PATCH /thread-groups/:id
			update: implement(threadGroupsContract.update).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.update(input);
				},
			),

			// POST /thread-groups/:id/move
			move: implement(threadGroupsContract.move).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.move(input);
				},
			),

			// POST /thread-groups/assign
			assign: implement(threadGroupsContract.assign).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.assign(input);
				},
			),

			// POST /thread-groups/pin-order
			pinOrder: implement(threadGroupsContract.pinOrder).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.pinOrder(input);
				},
			),

			// POST /thread-groups/unorder - Sort by activity
			unorder: implement(threadGroupsContract.unorder).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.unorder(input.list);
				},
			),

			// POST /thread-groups/undo
			undo: implement(threadGroupsContract.undo).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.undo(input.undo);
				},
			),

			// DELETE /thread-groups/:id - Ungroup
			delete: implement(threadGroupsContract.delete).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.delete(input.params.id, input.query.ifEmpty);
				},
			),

			// POST /thread-groups/restore
			restore: implement(threadGroupsContract.restore).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.restore(input.restore);
				},
			),

			// POST /thread-groups/:id/settle
			settle: implement(threadGroupsContract.settle).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.settle(input.id);
				},
			),

			// POST /thread-groups/unsettle
			unsettle: implement(threadGroupsContract.unsettle).handler(
				({ input, context }) => {
					arranging(context.request);
					return this.groups.unsettle(input.settled);
				},
			),
		};
	}
}
