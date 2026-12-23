// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ORPCError } from "@orpc/nest";
import { needsNewerClient } from "@prismalens/agent-host";
import { type ComponentId, isNewer } from "@prismalens/config";
import {
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/config/harness";
import type {
	AgentInstallJob,
	AgentInstallOutcome,
	AgentUpdateRow,
} from "@prismalens/contracts";
import { Subject } from "rxjs";
import * as clock from "../clock.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { AgentInstallError } from "./agent-artifact.js";
import { AgentChannels } from "./agent-channels.js";
import { AgentInstallService } from "./agent-install.service.js";
import {
	type Half,
	keepsWorking,
	offerSwap,
	offerUpdate,
} from "./agent-offers.js";
import {
	changeAgentProgram,
	changeAgentProgramWhenIdle,
	isAgentProgramChanging,
} from "./agent-use.js";
import { HarnessService } from "./harness.service.js";

type Target = AgentUpdateRow["target"];
type Change = Omit<AgentInstallOutcome, "occurredAt" | "result" | "reason">;
type Attempt = Omit<Change, "kind" | "destination"> & {
	component: ComponentId;
	controller: AbortController;
	waiting?: boolean;
	outcome?: AgentInstallOutcome;
	/** Install when idle's key for an update it started itself. */
	auto?: string;
	/** Its copy was checked and refused, so that version is skipped for good. */
	refused?: boolean;
};

const TRIED_KEY = "agents.autoApplied";

@Injectable()
export class ManagedAgentsService {
	private readonly settled = new Subject<AgentInstallOutcome>();
	readonly outcomes = this.settled.asObservable();
	private readonly offered = new Map<HarnessId, string>();
	private readonly attempts = new Map<HarnessId, Attempt>();
	/** Releases whose check found a protocol this PrismaLens doesn't speak. */
	private readonly needsApp = new Set<string>();
	/** Install when idle: a failed download waits this long before its next try. */
	private readonly retryAt = new Map<string, number>();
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
		expected?: NonNullable<AgentUpdateRow["rollback"]>,
	) {
		const halves = this.components(agent);
		const component = halves[target];
		const other = target === "cli" ? halves.adapter : halves.cli;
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
				if (action === "rollback") {
					const before = await this.installs.halves(agent);
					const swap = await this.agreedSwap(agent, target, expected);
					await this.installs.rollback(
						component,
						swap,
						swap?.pair && other
							? { component: other, expected: swap.pair }
							: undefined,
					);
					// The rollback is done either way; failing to remember it can't undo it.
					await this.rememberRolledBack(agent, before).catch(() => {});
				} else await this.installs[action](component);
				if (
					(action === "rollback" ||
						(action === "remove" && target === "cli")) &&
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

	/** The rollback to make: what was asked for, unless the copies on disk no longer work that way. */
	private async agreedSwap(
		agent: HarnessId,
		target: Target,
		expected?: NonNullable<AgentUpdateRow["rollback"]>,
	) {
		const { cli, adapter } = await this.installs.halves(agent);
		const [self, other] = target === "cli" ? [cli, adapter] : [adapter, cli];
		// A changed or missing copy is refused by the rollback itself.
		if (
			!self?.previous ||
			(expected &&
				(expected.active !== self.active ||
					expected.previous !== self.previous))
		)
			return expected;
		const swap = offerSwap(await this.installs.compatibility(), self, other);
		if (!swap || (expected && !expected.pair !== !swap.pair))
			throw new ORPCError("CONFLICT", {
				message: `${self.previous} doesn't work with this agent's other installed version.`,
			});
		return expected ?? swap;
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
			({ controller, waiting, component, ...job }): AgentInstallJob => ({
				...job,
				phase: job.outcome
					? "finished"
					: controller.signal.aborted
						? "cancelling"
						: waiting
							? "waiting"
							: this.installs.phase(component) === "checking"
								? "checking"
								: "downloading",
			}),
		);
	}

	/** With update checks off this reads only what is on disk, so a rollback stays offered. */
	async updates() {
		const checking = await this.channels.refresh();
		if (checking) await this.installs.refresh();
		const compat = await this.installs.compatibility();
		const rows = await Promise.all(
			HARNESS_IDS.map(async (agent): Promise<AgentUpdateRow[]> => {
				const { managed, legacy } = HARNESS_REGISTRY[agent];
				if (!managed) return [];
				const offering = checking && !managed.deferInstall && !legacy;
				const { cli, adapter } = await this.installs.halves(agent);
				const row = (target: Target, self: Half, other: Half | null) => {
					if (!self.active) return [];
					const offers = offering
						? offerUpdate(compat, self, other, (component, version) =>
								this.needsApp.has(`${component}@${version}`),
							)
						: { update: null, needsApp: null };
					const swap = offerSwap(compat, self, other);
					const back = swap && isNewer(swap.active, swap.previous);
					const rollback = back ? swap : null;
					const switchTo =
						swap && !back && swap.previous !== offers.update?.version
							? { switchTo: swap }
							: {};
					return offers.update || offers.needsApp || swap
						? [
								{
									agent,
									target,
									active: self.active,
									...offers,
									rollback,
									...switchTo,
								},
							]
						: [];
				};
				const program = row("cli", cli, adapter);
				const bridge = adapter ? row("adapter", adapter, cli) : [];
				// One pair is one update, listed under the agent.
				const pair = program[0]?.update;
				return [
					...program,
					...bridge.flatMap((item) => {
						if (!pair?.pair || item.update?.version !== pair.pair) return item;
						return item.rollback || item.switchTo
							? { ...item, update: null }
							: [];
					}),
				];
			}),
		);
		return { rows: rows.flat() };
	}

	async update(
		{
			agent,
			target = "cli",
			version,
			pair,
		}: Pick<Change, "agent" | "target" | "version" | "pair">,
		auto?: string,
	) {
		const { rows } = await this.updates();
		const offered = rows.find(
			(row) => row.agent === agent && row.target === target,
		)?.update;
		if (offered?.version !== version || offered.pair !== pair)
			throw new ORPCError("BAD_REQUEST", {
				message: "Check the available version and try again.",
			});
		this.refuseBusy(agent);
		const halves = this.components(agent);
		const [component, other] =
			target === "cli"
				? [halves.cli, halves.adapter]
				: [halves.adapter, halves.cli];
		if (!component)
			throw new ORPCError("BAD_REQUEST", {
				message: "This agent has no managed adapter.",
			});
		return this.begin(
			{ agent, target, version, ...(pair ? { pair } : {}) },
			component,
			{
				...(pair && other ? { pair: { component: other, version: pair } } : {}),
				...(auto ? { auto } : {}),
				// The person may have switched to their own copy while this one waited.
				verify: async () => {
					const { cli, adapter } = await this.installs.halves(agent);
					return keepsWorking(
						await this.installs.compatibility(),
						[cli, adapter],
						{
							[component]: version,
							...(pair && other ? { [other]: pair } : {}),
						},
					);
				},
			},
		);
	}

	/**
	 * Install when idle: starts each offered update until it installs, its copy is refused or the
	 * person cancels it; a failed download is tried again an hour later. The new copy becomes
	 * active only when no run uses that agent (`changeAgentProgramWhenIdle`).
	 */
	async applyWhenIdle(): Promise<string[]> {
		const { rows } = await this.updates();
		const done = await this.triedVersions();
		const started: string[] = [];
		for (const row of rows) {
			if (!row.update) continue;
			const key = `${row.agent}:${row.target}@${row.update.version}`;
			if (done.has(key) || (this.retryAt.get(key) ?? 0) > clock.now()) continue;
			try {
				await this.update(
					{
						agent: row.agent,
						target: row.target,
						version: row.update.version,
						...(row.update.pair ? { pair: row.update.pair } : {}),
					},
					key,
				);
				this.retryAt.delete(key);
				started.push(key);
			} catch {
				// Busy with another change of this agent: the next tick tries again.
			}
		}
		return started;
	}
	private async settleAuto(
		attempt: Attempt,
		result: AgentInstallOutcome["result"],
	) {
		const key = attempt.auto;
		if (!key) return;
		if (result === "failed" && !attempt.refused) {
			this.retryAt.set(key, clock.now() + 3_600_000);
			return;
		}
		// An installed copy is no longer offered; a rollback remembers it (rememberRolledBack).
		if (result === "installed") return;
		const done = await this.triedVersions();
		done.add(key);
		await this.saveTried(done);
	}
	/** A rolled-back version stays rolled back: Install when idle won't offer it again. */
	private async rememberRolledBack(
		agent: HarnessId,
		before: Awaited<ReturnType<AgentInstallService["halves"]>>,
	) {
		const after = await this.installs.halves(agent);
		const done = await this.triedVersions();
		for (const target of ["cli", "adapter"] as const) {
			const was = before[target]?.active;
			if (was && was !== after[target]?.active)
				done.add(`${agent}:${target}@${was}`);
		}
		await this.saveTried(done);
	}
	/** Kept in settings, so a version the person rolled back stays skipped after a restart. */
	private async triedVersions(): Promise<Set<string>> {
		const row = await this.db().setting.findUnique({
			where: { key: TRIED_KEY },
		});
		try {
			const keys: unknown = row ? JSON.parse(row.value) : [];
			return new Set(Array.isArray(keys) ? keys.map(String) : []);
		} catch {
			return new Set();
		}
	}
	private async saveTried(tried: Set<string>) {
		const value = JSON.stringify([...tried]);
		await this.db().setting.upsert({
			where: { key: TRIED_KEY },
			update: { value, type: "json" },
			create: { key: TRIED_KEY, value, type: "json", category: "general" },
		});
	}
	private db() {
		return this.modules.get(PrismaService, { strict: false });
	}

	private refuseBusy(agent: HarnessId) {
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
	}

	start(agent: HarnessId, version: string) {
		this.refuseBusy(agent);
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
		return this.begin({ agent, version }, cli, { select });
	}

	private begin(
		change: Omit<Change, "kind" | "destination" | "id">,
		component: ComponentId,
		options: {
			/** Points the agent at the new copy; an update leaves the person's choice alone. */
			select?: () => Promise<boolean>;
			pair?: { component: ComponentId; version: string };
			/** Asked just before the new copy is used; false leaves everything as it was. */
			verify?: () => Promise<boolean>;
			auto?: string;
		},
	) {
		const operation = { ...change, id: randomUUID() };
		const attempt: Attempt = {
			...operation,
			component,
			controller: new AbortController(),
			...(options.auto ? { auto: options.auto } : {}),
		};
		this.attempts.set(change.agent, attempt);
		void this.run(attempt, options);
		return operation;
	}

	cancel(agent: HarnessId, id: string) {
		const current = this.attempts.get(agent);
		if (current?.id === id && !current.outcome) current.controller.abort();
	}

	private async run(
		attempt: Attempt,
		{ select, pair, verify }: Parameters<ManagedAgentsService["begin"]>[2],
	) {
		const { component, controller, waiting: _, ...operation } = attempt;
		const { agent, version } = operation;
		let result: AgentInstallOutcome["result"] = "installed";
		let reason: string | undefined;
		let installed = false;
		try {
			await this.installs.install(
				component,
				version,
				controller.signal,
				(activate) => {
					attempt.waiting = true;
					return changeAgentProgramWhenIdle(
						agent,
						async () => {
							attempt.waiting = false;
							if (verify && !(await verify()))
								throw new AgentInstallError("stale");
							return activate();
						},
						controller.signal,
					);
				},
				pair,
			);
			installed = true;
			if (select && !(await select())) reason = "Agent selection unchanged.";
		} catch (error) {
			if (controller.signal.aborted && !installed) result = "cancelled";
			else {
				result = "failed";
				const tooNew =
					error instanceof AgentInstallError &&
					error.code === "qualification" &&
					needsNewerClient(String(error.cause));
				if (tooNew) {
					const release = error.release ?? { component, version };
					this.needsApp.add(`${release.component}@${release.version}`);
				}
				const code = error instanceof AgentInstallError ? error.code : null;
				attempt.refused =
					!installed &&
					(tooNew ||
						[
							"stale",
							"qualification",
							"integrity",
							"version",
							"archive",
						].includes(code ?? ""));
				reason = installed
					? "Installed, but couldn't select this copy. Check the agent in Settings."
					: tooNew
						? "It needs a newer PrismaLens. Update PrismaLens first."
						: error instanceof AgentInstallError && error.code === "stale"
							? "It doesn't work with the version this agent runs now."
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
			...operation,
			occurredAt: clock.date().toISOString(),
			result,
			reason,
		};
		await this.settleAuto(attempt, result).catch(() => {});
		this.settled.next(attempt.outcome);
	}
}
