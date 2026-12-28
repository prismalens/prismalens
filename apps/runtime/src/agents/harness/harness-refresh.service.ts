// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/wire/config/harness";
import type { HarnessProbeResult } from "@prismalens/wire/schemas";
import * as Effect from "effect/Effect";
/**
 * Background refresh and Check all (#1180 §1.4): every `Check every` minutes, check each
 * installed agent that is on, then read the limits of those whose read may run unasked. Only agents whose check runs isolated are
 * launched (R1); the others keep their last check and its date.
 */
import * as Semaphore from "effect/Semaphore";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import { checkIsolationOf } from "../engine/index.js";
import { every } from "../engine/wait.js";
import { readsInBackground } from "../usage/limit-reads.js";
import type { UsageService } from "../usage/usage.service.js";
import type { HarnessService } from "./harness.service.js";

export const REFRESH_MINUTES = [0, 5, 15, 30, 60] as const;
export type RefreshMinutes = (typeof REFRESH_MINUTES)[number];
/** Not shorter by default: a pass launches every agent, often on an always-on box. */
export const REFRESH_DEFAULT_MINUTES: RefreshMinutes = 15;
const TICK_MS = 60_000;

/** What a pass reads and starts; the host's harness and usage services supply it. */
export interface RefreshPort {
	/** Installed agents that are on, in the start order. */
	targets(): Promise<HarnessId[]>;
	minutes(): Promise<RefreshMinutes>;
	/** A check that throws `CheckNotIsolatedError` rather than launch un-isolated. */
	check(id: HarnessId): Promise<HarnessProbeResult>;
	readLimits(id: HarnessId): Promise<unknown>;
	/** The agent's check runs isolated, so a pass may start it. */
	safeCheck(id: HarnessId): boolean;
	/** A pass may read the agent's limits; others are read only when the person asks. */
	readsInBackground(id: HarnessId): boolean;
}

/** A background pass or Check all launches only these. */
export const checksInBackground = (id: HarnessId): boolean =>
	checkIsolationOf(id) !== null;

export class HarnessRefreshService {
	/** A pass and Check all take turns, so no agent is checked twice at once. */
	private readonly logger = new Logger({ context: "HarnessRefresh" });
	private readonly turn = Semaphore.makeUnsafe(1);
	private lastPassAt: number | null = null;

	constructor(private readonly port: RefreshPort) {}

	/**
	 * Looks each minute whether `Check every` has passed since the last pass began. A stop doesn't
	 * wait for a check: an agent can take long to answer, and the harness service keeps what it said.
	 */
	readonly lifetime = Effect.suspend(() => {
		if (process.env.NODE_ENV === "test") return Effect.void;
		this.lastPassAt = clock.now();
		return every(
			TICK_MS,
			() => this.tick(),
			(e) => this.logger.debug(`An agent check pass failed: ${String(e)}`),
			{ letGo: true },
		);
	});

	async tick(): Promise<void> {
		const minutes = await this.port
			.minutes()
			.catch(() => REFRESH_DEFAULT_MINUTES);
		if (minutes === 0) return;
		const since = clock.now() - (this.lastPassAt ?? 0);
		if (since < minutes * 60_000) return;
		await this.pass();
	}

	/** One pass: checks, then limit reads. */
	pass(): Promise<void> {
		this.lastPassAt = clock.now();
		return this.inTurn(async () => {
			const ids = await this.port.targets();
			await this.checkEach(ids);
			for (const id of ids)
				if (this.port.safeCheck(id) && this.port.readsInBackground(id))
					await this.port.readLimits(id).catch(() => undefined);
		});
	}

	/** Check all: one at a time in the start order; an agent with no safe check is not started. */
	checkAll(): Promise<HarnessProbeResult[]> {
		return this.inTurn(async () => this.checkEach(await this.port.targets()));
	}

	private inTurn<T>(work: () => Promise<T>): Promise<T> {
		return Effect.runPromise(this.turn.withPermit(Effect.promise(work)));
	}

	private async checkEach(ids: HarnessId[]): Promise<HarnessProbeResult[]> {
		const out: HarnessProbeResult[] = [];
		for (const id of ids) {
			if (!this.port.safeCheck(id)) continue;
			// A check that cannot run isolated this time, or fails, leaves the last one standing.
			const result = await this.port.check(id).catch(() => null);
			if (result) out.push(result);
		}
		return out;
	}
}

/** The port on a running host: Settings' agents, the probe and the usage reads. */
export function harnessRefreshPort(
	harness: Pick<HarnessService, "installedIds" | "getSettings" | "check">,
	usage: Pick<UsageService, "readLimits">,
): RefreshPort {
	return {
		async targets() {
			const off = new Set((await harness.getSettings()).off ?? []);
			return (await harness.installedIds()).filter((id) => !off.has(id));
		},
		minutes: async () =>
			(await harness.getSettings()).refreshMinutes ?? REFRESH_DEFAULT_MINUTES,
		check: (id) => harness.check(id, { requireIsolation: true }),
		readLimits: (id) => usage.readLimits(id),
		safeCheck: checksInBackground,
		readsInBackground,
	};
}
