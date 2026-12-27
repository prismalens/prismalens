// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, type OnModuleInit } from "@nestjs/common";
import { fail, isFailure } from "../../integrations/harness/index.js";
import {
	GatewayService,
	type LevelArgs,
} from "../../transport/gateway/gateway.service.js";
import { withDoing } from "../asks/ask-action.js";
import { commandsData } from "../commands/command-tools.js";
import { ThreadCommandsService } from "../commands/thread-commands.service.js";
import { PendingActionsService } from "./pending-actions.service.js";
import { ProposalsService } from "./proposals.service.js";
import { ThreadTreeService } from "./thread-tree.service.js";

const OWN_EXECUTOR = new Set(["pl_thread_start", "pl_thread_rewind"]);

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
		private readonly commands: ThreadCommandsService,
	) {}

	/** Where the caller's start chain began, which its calls queue by. */
	private async rootOf(runId: string): Promise<string | null> {
		const links = await this.tree.links(runId);
		return links?.chainId ?? null;
	}

	onModuleInit(): void {
		// The tree registers its own for a start and an edit, which a restart must not run twice.
		for (const tool of this.gateway.tools)
			if (tool.rule === "level" && !OWN_EXECUTOR.has(tool.name))
				this.actions.register(tool.name, {
					check: async () => null,
					takesGate: tool.takesGate,
					eachCall: tool.name === "pl_thread_send",
					run: (caller, args) =>
						this.gateway.runAllowed(tool, caller, args as LevelArgs),
					describe: (args) => withDoing((args as LevelArgs).asked),
					done: (_args, value) => tool.done?.(value) ?? "done.",
				});
		this.gateway.bindTree({
			statusLine: (runId) => this.tree.statusLine(runId),
			askUser: async (call) => {
				const rootId = await this.rootOf(call.runId);
				return rootId ? this.actions.ask({ ...call, rootId }) : GONE();
			},
			proposals: {
				propose: (runId, change, why) =>
					this.proposals.propose(runId, change, why),
			},
			commands: commandsData(this.commands),
			tree: {
				toStarter: (runId, to) => this.tree.isStarterOf(runId, to),
				askStart: async (runId, input) => {
					// A retry answers as recorded, whatever would refuse it now.
					if (!(await this.actions.recorded(runId, input.requestId))) {
						const refused = await this.tree.startRefusal(runId);
						if (refused) return refused;
					}
					return {
						title: `Start a thread: ${input.title}`,
						doing: `starting a thread: ${input.title}`,
						detail: input.brief,
					};
				},
				askRewind: async (runId, input) => {
					const title = `Edit a thread's message: ${input.text.slice(0, 80)}`;
					// A retry answers as recorded: its message may since be folded or running.
					if (await this.actions.recorded(runId, input.requestId))
						return { title };
					const bound = await this.tree.bindRewind(runId, input);
					if (isFailure(bound)) return bound;
					return {
						title,
						doing: "editing a thread's message",
						detail: `${bound.card}\n\nThe new message:\n${input.text}`,
						pins: { bound: JSON.stringify(bound) },
					};
				},
				start: async (runId, input) => {
					const rootId = await this.rootOf(runId);
					if (!rootId) return GONE();
					return this.actions.run({
						callerId: runId,
						rootId,
						tool: "pl_thread_start",
						args: { input, asked: { title: input.title } },
						requestId: input.requestId,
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
					return this.actions.run({
						callerId: runId,
						rootId,
						tool: "pl_thread_rewind",
						args: {
							input,
							asked: {
								title: "Edit a thread's message",
								pins: { bound: JSON.stringify(bound) },
							},
						},
						requestId: input.requestId,
					});
				},
			},
		});
	}
}
