// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ORPCError } from "@orpc/server";
import { needsNewerClient } from "@prismalens/agent-host";
import type {
	AgentInstallJob,
	AgentInstallOutcome,
	AgentUpdateRow,
} from "@prismalens/wire";
import {
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { Subject } from "rxjs";
import * as clock from "../../host/clock.js";
import { type ComponentId, isNewer } from "../../host/config/index.js";
import { SettingsService } from "../../host/settings/settings.service.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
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
	/** The `agent:target@version` of a copy that was checked and refused: skipped for good. */
	refused?: string;
	/** Its outcome is recorded; until then the agent counts as busy, so no start can miss it. */
	saved?: boolean;
};

const TRIED_KEY = "agents.autoApplied";
const RETRY_KEY = "agents.autoRetryAt";
const HOUR = 3_600_000;

@Injectable()
export class ManagedAgentsService {
	private readonly settled = new Subject<AgentInstallOutcome>();
	readonly outcomes = this.settled.asObservable();
	private readonly offered = new Map<HarnessId, string>();
	private readonly attempts = new Map<HarnessId, Attempt>();
	/** Releases whose check found a protocol this PrismaLens doesn't speak. */
	private readonly needsApp = new Set<string>();
	/** Skip records not yet saved; read with the stored ones and saved again on the next write. */
	private readonly unsaved = new Set<string>();
	/** One write at a time to the shared skip and retry settings, whichever agent writes. */
	private ledger: Promise<unknown> = Promise.resolve();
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
		if (attempt && !attempt.saved)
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
					// The rollback is done either way; an unsaved record is kept and saved later.
					await this.rememberRolledBack(agent, before);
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

	async update({
		agent,
		target = "cli",
		version,
		pair,
	}: Pick<Change, "agent" | "target" | "version" | "pair">) {
		const started = await this.startUpdate({ agent, target, version, pair });
		if (!started)
			throw new Error("An update without a final check always starts.");
		return started;
	}

	/**
	 * Starts an offered update. `allowed` is Install when idle's final check: it runs after the
	 * offers are read, under the ledger and with no other wait before the start, so a cancel or a
	 * preference saved meanwhile is seen. Returns null when it says no.
	 */
	private async startUpdate(
		{
			agent,
			target = "cli",
			version,
			pair,
		}: Pick<Change, "agent" | "target" | "version" | "pair">,
		auto?: { key: string; allowed: () => Promise<boolean> },
	) {
		const { rows } = await this.updates();
		const offered = rows.find(
			(row) => row.agent === agent && row.target === target,
		)?.update;
		if (offered?.version !== version || offered.pair !== pair)
			throw new ORPCError("BAD_REQUEST", {
				message: "Check the available version and try again.",
			});
		const halves = this.components(agent);
		const [component, other] =
			target === "cli"
				? [halves.cli, halves.adapter]
				: [halves.adapter, halves.cli];
		if (!component)
			throw new ORPCError("BAD_REQUEST", {
				message: "This agent has no managed adapter.",
			});
		const begin = () => {
			this.refuseBusy(agent);
			return this.begin(
				{ agent, target, version, ...(pair ? { pair } : {}) },
				component,
				{
					...(pair && other
						? { pair: { component: other, version: pair } }
						: {}),
					...(auto ? { auto: auto.key } : {}),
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
		};
		if (!auto) return begin();
		return this.locked(async () => ((await auto.allowed()) ? begin() : null));
	}

	/**
	 * Install when idle: starts each offered update until it installs, its copy is refused or the
	 * person cancels it; a failed download is tried again an hour later. The new copy becomes
	 * active only when no run uses that agent (`changeAgentProgramWhenIdle`).
	 */
	async applyWhenIdle(
		stillWanted: () => Promise<boolean> = async () => true,
	): Promise<string[]> {
		await this.remember([]).catch(() => {});
		const { rows } = await this.updates();
		const started: string[] = [];
		for (const row of rows) {
			if (!row.update) continue;
			const { version, pair } = row.update;
			const key = `${row.agent}:${row.target}@${version}`;
			const other = row.target === "cli" ? "adapter" : "cli";
			const keys = pair ? [key, `${row.agent}:${other}@${pair}`] : [key];
			// The preference is read last: nothing else is awaited between it and the start.
			const allowed = async () => {
				const [done, retry] = [
					await this.triedVersions(),
					await this.retries(),
				];
				if (keys.some((k) => done.has(k)) || (retry[key] ?? 0) > clock.now())
					return false;
				return stillWanted();
			};
			if (!(await allowed())) continue;
			const begun = await this.startUpdate(
				{
					agent: row.agent,
					target: row.target,
					version,
					...(pair ? { pair } : {}),
				},
				{ key, allowed },
			).catch(() => null); // Busy with another change of this agent: the next tick tries again.
			if (begun) started.push(key);
		}
		return started;
	}
	/**
	 * Records an update's end for Install when idle, whoever started it: a refused copy or a
	 * cancel is skipped for good, a failed download waits an hour, an installed copy clears it.
	 */
	private async settle(
		attempt: Attempt,
		result: AgentInstallOutcome["result"],
	) {
		const { agent, target, version, pair } = attempt;
		if (!target) return;
		const key = `${agent}:${target}@${version}`;
		if (attempt.refused) return this.remember([attempt.refused]);
		if (result === "cancelled") {
			const other = target === "cli" ? "adapter" : "cli";
			return this.remember(pair ? [key, `${agent}:${other}@${pair}`] : [key]);
		}
		return this.locked(async () => {
			const retry = await this.retries();
			if (result === "failed") retry[key] = clock.now() + HOUR;
			else delete retry[key];
			await this.saveJson(RETRY_KEY, retry);
		});
	}
	/** A rolled-back version stays rolled back: Install when idle won't offer it again. */
	private async rememberRolledBack(
		agent: HarnessId,
		before: Awaited<ReturnType<AgentInstallService["halves"]>>,
	) {
		const after = await this.installs.halves(agent);
		const keys: string[] = [];
		for (const target of ["cli", "adapter"] as const) {
			const was = before[target]?.active;
			if (was && was !== after[target]?.active)
				keys.push(`${agent}:${target}@${was}`);
		}
		await this.remember(keys).catch(() => {});
	}
	/** Adds skip records; one that fails to save stays in memory and is saved with the next write. */
	private remember(keys: string[]) {
		for (const key of keys) this.unsaved.add(key);
		if (!this.unsaved.size) return Promise.resolve();
		return this.locked(async () => {
			const pending = [...this.unsaved];
			const done = await this.triedVersions();
			await this.saveJson(TRIED_KEY, [...done]);
			for (const key of pending) this.unsaved.delete(key);
		});
	}
	private locked<T>(work: () => Promise<T>): Promise<T> {
		const next = this.ledger.then(work, work);
		this.ledger = next.catch(() => {});
		return next;
	}
	/** Kept in settings, so a version the person rolled back stays skipped after a restart. */
	private async triedVersions(): Promise<Set<string>> {
		const keys = await this.readJson(TRIED_KEY);
		return new Set([
			...(Array.isArray(keys) ? keys.map(String) : []),
			...this.unsaved,
		]);
	}
	/** When each failed download may be tried again; kept so a restart doesn't retry early. */
	private async retries(): Promise<Record<string, number>> {
		const value = await this.readJson(RETRY_KEY);
		return value && typeof value === "object" && !Array.isArray(value)
			? Object.fromEntries(
					Object.entries(value).filter(
						(entry): entry is [string, number] => typeof entry[1] === "number",
					),
				)
			: {};
	}
	private async readJson(key: string): Promise<unknown> {
		const row = await this.db().setting.findUnique({ where: { key } });
		try {
			return row ? JSON.parse(row.value) : null;
		} catch {
			return null;
		}
	}
	private async saveJson(key: string, data: unknown) {
		const value = JSON.stringify(data);
		await this.db().setting.upsert({
			where: { key },
			update: { value, type: "json" },
			create: { key, value, type: "json", category: "general" },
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
		if (current && !current.saved)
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
				if (
					!installed &&
					(tooNew ||
						[
							"stale",
							"qualification",
							"integrity",
							"version",
							"archive",
						].includes(code ?? ""))
				) {
					// Keyed on the release that failed, so a pair's other half stays eligible.
					const release = (error instanceof AgentInstallError &&
						error.release) || {
						component,
						version,
					};
					const halves = this.components(agent);
					const target =
						release.component === halves.adapter ? "adapter" : "cli";
					attempt.refused = `${agent}:${target}@${release.version}`;
				}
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
		await this.settle(attempt, result).catch(() => {});
		attempt.saved = true;
		this.settled.next(attempt.outcome);
	}
}
