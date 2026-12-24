// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, type OnModuleInit } from "@nestjs/common";
import { fail, isFailure } from "@prismalens/integrations/harness";
import { GatewayService, type LevelArgs } from "../gateway/gateway.service.js";
import { PendingActionsService } from "./pending-actions.service.js";
import { ProposalsService } from "./proposals.service.js";
import { ThreadTreeService } from "./thread-tree.service.js";
import { TreeSettings } from "./tree-settings.service.js";

const GONE = () =>
	fail(
		"run_ended",
		"This thread is gone.",
		"Stop; nothing more can be done here.",
	);

/** Gives the gateway's thread tools their data: this module depends on the gateway, not back. */
@Injectable()
export class TreeGateway implements OnModuleInit {
	constructor(
		private readonly gateway: GatewayService,
		private readonly tree: ThreadTreeService,
		private readonly actions: PendingActionsService,
		private readonly proposals: ProposalsService,
		private readonly settings: TreeSettings,
	) {}

	/** Where the caller's start chain began: one allowance covers the chain. */
	private async rootOf(runId: string): Promise<string | null> {
		const links = await this.tree.links(runId);
		return links?.chainId ?? null;
	}

	onModuleInit(): void {
		for (const tool of this.gateway.tools)
			if (tool.rule === "level")
				this.actions.register(tool.name, {
					check: async () => null,
					run: (caller, args) =>
						this.gateway.runAllowed(tool, caller, args as LevelArgs),
					describe: (args) => (args as LevelArgs).asked,
					done: (_args, value) => tool.done?.(value) ?? "done.",
				});
		this.tree.canRead = (runId, threadId) =>
			this.gateway.canRead(runId, threadId);
		this.gateway.bindTree({
			actsOff: async () =>
				(await this.settings.get()).agentsStartThreads === "never",
			statusLine: (runId) => this.tree.statusLine(runId),
			askUser: async (call) => {
				const rootId = await this.rootOf(call.runId);
				return rootId ? this.actions.ask({ ...call, rootId }) : GONE();
			},
			proposals: {
				propose: (runId, change, why) =>
					this.proposals.propose(runId, change, why),
			},
			tree: {
				start: async (runId, input) => {
					const rootId = await this.rootOf(runId);
					if (!rootId) return GONE();
					return this.actions.gate({
						callerId: runId,
						rootId,
						tool: "pl_thread_start",
						args: input,
						requestId: input.requestId,
					});
				},
				cancel: async (runId, id, reason, requestId) => {
					const rootId = await this.rootOf(runId);
					if (!rootId) return GONE();
					return this.actions.gate({
						callerId: runId,
						rootId,
						tool: "pl_thread_cancel",
						args: { id, reason, requestId },
						requestId,
					});
				},
				send: (runId, input) => this.tree.send(runId, input),
				rewind: async (runId, input) => {
					const rootId = await this.rootOf(runId);
					if (!rootId) return GONE();
					// A retry answers as recorded: its message may since be folded or running.
					const seen = await this.actions.recorded(runId, input.requestId);
					if (seen) return seen;
					const bound = await this.tree.bindRewind(runId, input);
					if (isFailure(bound)) return bound;
					return this.actions.gate({
						callerId: runId,
						rootId,
						tool: "pl_thread_rewind",
						args: bound,
						requestId: input.requestId,
					});
				},
				batch: async (runId, input) => {
					const rootId = await this.rootOf(runId);
					if (!rootId) return GONE();
					// A retry answers as recorded: the threads it named have changed since.
					const seen = await this.actions.recorded(runId, input.requestId);
					if (seen) return seen;
					const bound = await this.tree.bindBatch(runId, input);
					if (isFailure(bound)) return bound;
					return this.actions.gate({
						callerId: runId,
						rootId,
						tool: "pl_thread_batch",
						args: bound,
						requestId: input.requestId,
					});
				},
			},
		});
	}
}
