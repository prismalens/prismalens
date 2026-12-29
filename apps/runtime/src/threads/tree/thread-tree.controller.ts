// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { threadTreeContract } from "@prismalens/wire";
import type { Request } from "express";
import { requireOwner } from "../../host/access/owner.js";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { sharedRead } from "../../transport/live/shared-read.js";
import { ProposalsService } from "./proposals.service.js";
import { ThreadTreeService } from "./thread-tree.service.js";
import { TreeSettings } from "./tree-settings.service.js";

/** A paired device and a run's bearer see the tree, never change what agents run. */
const hostOnly = (request: Request | undefined) =>
	requireOwner(request, "Only the owner can change what agents may run.");

@Injectable()
export class ThreadTreeController {
	static readonly http: HttpFace<ThreadTreeController> = {
		routes: { routes: contract },
	};

	constructor(
		private readonly tree: ThreadTreeService,
		private readonly proposals: ProposalsService,
		private readonly settings: TreeSettings,
	) {}

	private async linksOf(id: string) {
		const links = await this.tree.links(id);
		if (!links)
			throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
		return links;
	}

	routes() {
		return {
			// GET /threads/:id/links - Started by, and the threads it started
			links: implement(threadTreeContract.links).handler(({ input, context }) =>
				sharedRead(
					"links",
					input.id,
					() => this.linksOf(input.id),
					context?.request,
				),
			),

			// GET /threads/:id/subagents - One parent's sub-agents, a page at a time
			subagents: implement(threadTreeContract.subagents).handler(
				async ({ input: { id, ...page } }) => {
					const found = await this.tree.subagents(id, page);
					if (!found)
						throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
					return found;
				},
			),

			// POST /threads/:id/proposals/:pid/apply - Host only, through the normal service
			applyProposal: implement(threadTreeContract.applyProposal).handler(
				async ({ input, context }) => {
					const device = hostOnly(context?.request);
					return this.proposals.apply(input.id, input.pid, device);
				},
			),

			// POST /threads/:id/proposals/:pid/dismiss
			dismissProposal: implement(threadTreeContract.dismissProposal).handler(
				({ input }) => this.proposals.dismiss(input.id, input.pid),
			),

			// DELETE /threads/:id/tree/allowance - Host only
			revokeAllowance: implement(threadTreeContract.revokeAllowance).handler(
				async ({ input, context }) => {
					hostOnly(context?.request);
					if (!(await this.tree.revokeAllowance(input.id)))
						throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
					return this.linksOf(input.id);
				},
			),

			// GET /threads/tree-settings
			getSettings: implement(threadTreeContract.getSettings).handler(() =>
				this.settings.get(),
			),

			// PUT /threads/tree-settings - Host only
			updateSettings: implement(threadTreeContract.updateSettings).handler(
				async ({ input, context }) => {
					hostOnly(context?.request);
					return this.settings.set(input);
				},
			),
		};
	}
}
