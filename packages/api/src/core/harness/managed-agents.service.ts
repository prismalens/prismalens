// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ORPCError } from "@orpc/nest";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import type {
	AgentInstallJob,
	AgentInstallOutcome,
} from "@prismalens/contracts";
import { Subject } from "rxjs";
import * as clock from "../clock.js";
import { SettingsService } from "../settings/settings.service.js";
import { AgentInstallError } from "./agent-artifact.js";
import { AgentChannels } from "./agent-channels.js";
import { AgentInstallService } from "./agent-install.service.js";
import { changeAgentProgram, isAgentProgramChanging } from "./agent-use.js";
import { HarnessService } from "./harness.service.js";

type Attempt = {
	agent: Exclude<HarnessId, "local">;
	id: string;
	version: string;
	controller: AbortController;
	outcome?: AgentInstallOutcome;
};

@Injectable()
export class ManagedAgentsService {
	private readonly settled = new Subject<AgentInstallOutcome>();
	readonly outcomes = this.settled.asObservable();
	private readonly offered = new Map<HarnessId, string>();
	private readonly attempts = new Map<HarnessId, Attempt>();
	constructor(
		private readonly channels: AgentChannels,
		private readonly installs: AgentInstallService,
		private readonly harness: HarnessService,
		private readonly modules: ModuleRef,
	) {}

	private components(agent: HarnessId) {
		const managed = HARNESS_REGISTRY[agent].managed;
		if (!managed)
			throw new ORPCError("BAD_REQUEST", {
				message: "This agent has no managed program.",
			});
		return managed;
	}

	async program(agent: HarnessId) {
		const { cli, adapter } = this.components(agent);
		const [program, bridge] = await Promise.all([
			this.installs.componentStatus(cli),
			adapter ? this.installs.componentStatus(adapter) : null,
		]);
		return { cli: program, adapter: bridge };
	}

	async maintain(
		agent: HarnessId,
		action: "rollback" | "repair" | "remove",
		target: "cli" | "adapter" = "cli",
		expected?: { active: string; previous: string },
	) {
		const component = this.components(agent)[target];
		if (!component)
			throw new ORPCError("BAD_REQUEST", {
				message: "This agent has no managed adapter.",
			});
		const attempt = this.attempts.get(agent);
		if (attempt && !attempt.outcome)
			throw new ORPCError("CONFLICT", {
				message: "This agent is already downloading.",
			});
		return changeAgentProgram(agent, async () => {
			try {
				if (action === "rollback")
					await this.installs.rollback(component, expected);
				else await this.installs[action](component);
				if (
					action === "remove" &&
					target === "cli" &&
					this.attempts.get(agent)?.outcome
				)
					this.attempts.delete(agent);
				return {};
			} catch (error) {
				if (!(error instanceof AgentInstallError)) throw error;
				if (error.code === "stale")
					throw new ORPCError("CONFLICT", {
						message:
							"The installed versions changed. Check them and try again.",
					});
				if (error.code === "cleanup")
					throw new ORPCError("CONFLICT", {
						message: "Some files couldn't be deleted. Try Remove again.",
					});
				throw new ORPCError("CONFLICT", {
					message:
						error.code === "busy"
							? "This copy is busy. Try again when it finishes."
							: action === "rollback"
								? "The previous copy is missing or damaged."
								: "Couldn't change this copy. Try again.",
				});
			}
		});
	}

	async offer(agent: HarnessId) {
		const { managed, legacy } = HARNESS_REGISTRY[agent];
		if (!managed || managed.deferInstall || legacy) return null;
		const next = (await this.channels.refresh())
			? await this.channels.newest(managed.cli)
			: null;
		if (!next) {
			this.offered.delete(agent);
			return null;
		}
		const { version, artifact } = next;
		this.offered.set(agent, version);
		return artifact.kind === "npm"
			? { version, source: "npm" as const, size: artifact.size }
			: { version, source: "vendor" as const };
	}

	status(): AgentInstallJob[] {
		return Array.from(
			this.attempts.values(),
			({ controller, ...job }): AgentInstallJob => ({
				...job,
				phase: job.outcome
					? "finished"
					: controller.signal.aborted
						? "cancelling"
						: this.installs.phase(job.agent) === "checking"
							? "checking"
							: "downloading",
			}),
		);
	}

	start(agent: HarnessId, version: string) {
		if (isAgentProgramChanging(agent))
			throw new ORPCError("CONFLICT", {
				message:
					"This agent's program is changing. Try again when it finishes.",
			});
		const current = this.attempts.get(agent);
		if (current && !current.outcome)
			throw new ORPCError("CONFLICT", {
				message: "This agent is already downloading.",
			});
		const cli = HARNESS_REGISTRY[agent].managed?.cli;
		if (!cli || this.offered.get(agent) !== version)
			throw new ORPCError("BAD_REQUEST", {
				message: "Check the available version and try again.",
			});
		const settings = this.modules.get(SettingsService, { strict: false });
		const generation = settings.resetGeneration();
		const select = this.harness.prepareManagedSelection(cli, () =>
			settings.resetSince(generation),
		);
		const operation = { agent: cli, version, id: randomUUID() };
		const attempt = { ...operation, controller: new AbortController() };
		this.attempts.set(agent, attempt);
		void this.run(attempt, select);
		return operation;
	}

	cancel(agent: HarnessId, id: string) {
		const current = this.attempts.get(agent);
		if (current?.id === id && !current.outcome) current.controller.abort();
	}

	private async run(attempt: Attempt, select: () => Promise<boolean>) {
		const { agent, version, id, controller } = attempt;
		let result: AgentInstallOutcome["result"] = "installed";
		let reason: string | undefined;
		let installed = false;
		try {
			await this.installs.install(agent, version, controller.signal);
			installed = true;
			if (!(await select())) reason = "Agent selection unchanged.";
		} catch (error) {
			if (controller.signal.aborted && !installed) result = "cancelled";
			else {
				result = "failed";
				reason = installed
					? "Installed, but couldn't select this copy. Check the agent in Settings."
					: error instanceof AgentInstallError &&
							["qualification", "integrity", "version", "archive"].includes(
								error.code,
							)
						? "This copy didn't pass verification."
						: "Couldn't download this copy.";
			}
		}
		attempt.outcome = {
			kind: "agent-install",
			destination: "agent-settings",
			agent,
			version,
			id,
			occurredAt: clock.date().toISOString(),
			result,
			reason,
		};
		this.settled.next(attempt.outcome);
	}
}
