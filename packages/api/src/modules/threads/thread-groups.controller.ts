// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller } from "@nestjs/common";
import { Implement, implement } from "@orpc/nest";
import { threadGroupsContract } from "@prismalens/contracts";
import { requireOperate } from "../../core/auth/owner.js";
import { sharedRead } from "../../core/live/shared-read.js";
import { ThreadGroupsService } from "./thread-groups.service.js";

/** Groups of threads and hand order; like Pin, arranging the list needs no permission to run agents. */
@Controller()
export class ThreadGroupsController {
	constructor(private readonly groups: ThreadGroupsService) {}

	@Implement(threadGroupsContract)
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
			create: implement(threadGroupsContract.create).handler(({ input }) =>
				this.groups.create(input),
			),

			// PATCH /thread-groups/:id
			update: implement(threadGroupsContract.update).handler(({ input }) =>
				this.groups.update(input),
			),

			// POST /thread-groups/:id/move
			move: implement(threadGroupsContract.move).handler(({ input }) =>
				this.groups.move(input),
			),

			// POST /thread-groups/assign
			assign: implement(threadGroupsContract.assign).handler(({ input }) =>
				this.groups.assign(input),
			),

			// POST /thread-groups/pin-order
			pinOrder: implement(threadGroupsContract.pinOrder).handler(({ input }) =>
				this.groups.pinOrder(input),
			),

			// POST /thread-groups/unorder - Sort by activity
			unorder: implement(threadGroupsContract.unorder).handler(({ input }) =>
				this.groups.unorder(input.list),
			),

			// POST /thread-groups/undo
			undo: implement(threadGroupsContract.undo).handler(({ input }) =>
				this.groups.undo(input.undo),
			),

			// DELETE /thread-groups/:id - Ungroup
			delete: implement(threadGroupsContract.delete).handler(({ input }) =>
				this.groups.delete(input.params.id, input.query.ifEmpty),
			),

			// POST /thread-groups/restore
			restore: implement(threadGroupsContract.restore).handler(({ input }) =>
				this.groups.restore(input.restore),
			),

			// POST /thread-groups/:id/settle - Its teardown ends processes and worktrees, so it takes Stop's permission
			settle: implement(threadGroupsContract.settle).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.groups.settle(input.id);
				},
			),

			// POST /thread-groups/unsettle
			unsettle: implement(threadGroupsContract.unsettle).handler(({ input }) =>
				this.groups.unsettle(input.settled),
			),
		};
	}
}
