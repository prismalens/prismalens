// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Which models the picker suggests per harness (#639). The harness's own list
 * wins: the models it offered at its last readiness check. Otherwise the model
 * catalogue: the bundled one, or `<workspace>/model-catalogue.json` when the
 * operator dropped in a newer one (by its `updatedAt`). Suggestions only; the
 * operator's typed id is never checked against either.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type AccountStop,
	annotateModel,
	catalogueModels,
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
	instanceVersionRefusal,
	type ModelCatalogue,
	modelMakerId,
	namingModelId,
	pickModelCatalogue,
	preferredModel,
} from "@prismalens/wire/config/harness";
import {
	AccountStopSchema,
	type HarnessStatus,
	HarnessStatusSchema,
	type ModelOptions,
	ModelOptionsSchema,
} from "@prismalens/wire/schemas";
import { z } from "zod";
import * as clock from "../../host/clock.js";
import { getAppDataDir } from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";
import { modelFactsOf } from "../engine/index.js";
import { configStamp } from "./agent-config.js";
import type { ResolvedInstance } from "./agent-instance.service.js";

export const OPERATOR_CATALOGUE_FILE = "model-catalogue.json";

type Check = NonNullable<HarnessStatus["checked"]>;
type OfferedModel = { id: string; name: string; description?: string };
/** `config` stamps the agent's model config files as the probe that read this list started. */
type Offered = {
	at: string;
	models: OfferedModel[];
	config?: string;
	/** Why the list may not be what the agent's endpoint serves. */
	note?: string;
	/** A config file changed since: kept, but no longer what the agent offers for sure. */
	stale?: boolean;
};
type Versions = { version: string | null; companionVersion: string | null };

const KeptModelOptionsSchema = z.object({
	...ModelOptionsSchema.shape,
	at: z.string(),
	/** The agent and the CLI behind its adapter that listed these. */
	version: z.string().nullable(),
	companionVersion: z.string().nullable(),
	/** False once the agent, its adapter or its settings changed since `at`. */
	confirmed: z.boolean(),
	/** Stamps the agent's model config files as the check that read these started. */
	config: z.string().optional(),
});
export type KeptModelOptions = z.infer<typeof KeptModelOptionsSchema>;

const KeptStopSchema = z.object({
	...AccountStopSchema.shape,
	at: z.string(),
	/** The host env key it billed, by name: another agent reading that key meets the same stop. */
	hostKey: z.string().nullable(),
	/** The login's account when it stopped (`accountKey`): another account there does not meet it. */
	account: z.string(),
});
export type KeptStop = z.infer<typeof KeptStopSchema>;

/** The Setting row HARNESS_CHECKS (#1171): each agent's last check, the runtime it ran, and its models. */
export const ChecksSnapshotSchema = z.object({
	v: z.literal(1),
	agents: z.record(
		z.string(),
		z.object({
			check: HarnessStatusSchema.shape.checked.unwrap().unwrap(),
			runtime: z.string(),
			offered: z
				.object({
					at: z.string(),
					models: z.array(
						z.object({
							id: z.string(),
							name: z.string(),
							description: z.string().optional(),
						}),
					),
					config: z.string().optional(),
					note: z.string().optional(),
				})
				.nullable(),
		}),
	),
	/** By instance key, then model id. Apart from `agents`: these outlive the check that read them. */
	modelOptions: z
		.record(z.string(), z.record(z.string(), KeptModelOptionsSchema))
		.optional(),
	/** By instance key: provider accounts that stopped the last run on them. */
	accountStops: z.record(z.string(), z.array(KeptStopSchema)).optional(),
});
export type ChecksSnapshot = z.infer<typeof ChecksSnapshotSchema>;

/** An agent that reported no version says nothing about a change. */
const differs = (kept: string | null, now: string | null) =>
	kept !== null && now !== null && kept !== now;

export class HarnessModelsService {
	private readonly logger = new Logger(HarnessModelsService.name);
	/** Keyed by instance key (#1398): an isolated instance's id, else the harness id. */
	private readonly offered = new Map<string, Offered>();
	/** By instance key, then model id. */
	private readonly options = new Map<string, Map<string, KeptModelOptions>>();
	/** By instance key, the config stamp of the newest check. */
	private readonly configs = new Map<string, string>();
	/** By instance key, the stamp a status read last saw change and how many changes it has seen. */
	private readonly seen = new Map<string, { gen: number; config: string }>();
	/** By instance key. */
	private readonly stops = new Map<string, KeptStop[]>();
	private lastWarning: string | undefined;

	/** Where the operator's drop-in lives; a field so a test can point it elsewhere. */
	workspaceDir: () => string = getAppDataDir;

	private readonly checks = new Map<
		string,
		NonNullable<HarnessStatus["checked"]>
	>();
	/** The runtime key each kept check ran under (#1171). */
	private readonly runtimes = new Map<string, string>();

	/** Remember what a readiness check saw the harness offer; an empty list is kept as empty, an unread one changes nothing. */
	remember(
		id: string,
		models: OfferedModel[] | undefined,
		config?: string,
		note?: string,
	) {
		if (!models) return;
		this.offered.set(id, {
			at: clock.date().toISOString(),
			models,
			...(note ? { note } : {}),
			...(config === undefined ? {} : { config }),
		});
	}

	/**
	 * True when a config file changed since the probe that read the offered list or a confirmed
	 * model's options: that list is marked stale and those options are unconfirmed.
	 */
	async configChanged(id: string, paths: string[]): Promise<boolean> {
		const list = this.offered.get(id);
		const options = [...(this.options.get(id) ?? [])].filter(
			([, entry]) => entry.confirmed && entry.config !== undefined,
		);
		if (list?.config === undefined && !options.length) return false;
		const before = this.configs.get(id);
		const now = await configStamp(paths);
		// What a probe published during the stat is newer than `now`, so only what was read before it counts.
		const listChanged =
			!list?.stale &&
			list?.config !== undefined &&
			list.config !== now &&
			this.offered.get(id) === list;
		if (listChanged && list) this.offered.set(id, { ...list, stale: true });
		const kept = this.options.get(id);
		const stale = options.filter(
			([model, entry]) => entry.config !== now && kept?.get(model) === entry,
		);
		for (const [model, entry] of stale)
			kept?.set(model, { ...entry, confirmed: false });
		const changed = listChanged || stale.length > 0;
		if (changed) {
			this.seen.set(id, { gen: this.configGeneration(id) + 1, config: now });
			if (this.configs.get(id) === before) this.configs.set(id, now);
		}
		return changed;
	}

	/** Taken before a check stamps the config, so `staleConfig` can tell it started before a seen edit. */
	configGeneration(id: string): number {
		return this.seen.get(id)?.gen ?? 0;
	}

	/** A check that started before a status read saw an edit, and stamped another config, publishes no config or list. */
	staleConfig(id: string, config: string, gen: number): boolean {
		const seen = this.seen.get(id);
		return seen !== undefined && gen < seen.gen && config !== seen.config;
	}

	/** The newest check started under this config stamp: options read under another are unconfirmed. */
	rememberConfig(id: string, config: string): void {
		this.configs.set(id, config);
		this.unconfirmOptions(id, { config });
	}

	/** Keeps what a check read for each model it selected; every other model's options stay. */
	rememberOptions(
		id: string,
		read: Record<string, ModelOptions>,
		from: Versions & { config?: string },
	): void {
		const kept = this.options.get(id) ?? new Map<string, KeptModelOptions>();
		for (const [model, offered] of Object.entries(read))
			kept.set(model, {
				...offered,
				...from,
				at: clock.date().toISOString(),
				confirmed: true,
			});
		this.options.set(id, kept);
		// A slower check can finish after one that already met a newer version or config.
		const latest = this.checks.get(id);
		if (latest) this.unconfirmOptions(id, latest);
		const config = this.configs.get(id);
		if (config !== undefined) this.unconfirmOptions(id, { config });
	}

	accountStops(): ReadonlyMap<string, readonly KeptStop[]> {
		return this.stops;
	}

	rememberStop(id: string, stop: Omit<KeptStop, "at">): void {
		this.stops.set(id, [
			...(this.stops.get(id) ?? []).filter((s) => s.provider !== stop.provider),
			{ ...stop, at: clock.date().toISOString() },
		]);
	}

	/** Drops the stops `match` picks; true when any went. */
	dropStops(match: (id: string, stop: KeptStop) => boolean): boolean {
		let dropped = false;
		for (const [id, kept] of this.stops) {
			const left = kept.filter((s) => !match(id, s));
			if (left.length === kept.length) continue;
			dropped = true;
			if (left.length) this.stops.set(id, left);
			else this.stops.delete(id);
		}
		return dropped;
	}

	/** Null until a check selected `model` on this login. */
	modelOptions(id: string, model: string): KeptModelOptions | null {
		return this.options.get(id)?.get(model) ?? null;
	}

	/** What each checked model offers on this login, under the version and config in force. */
	factsOf(id: string, harness: HarnessId): HarnessStatus["modelFacts"] {
		const kept = [...(this.options.get(id) ?? [])].filter(
			([, entry]) => entry.confirmed,
		);
		if (!kept.length) return undefined;
		return Object.fromEntries(
			kept.map(([model, { options }]) => [model, modelFactsOf(options)]),
		);
	}

	/** Marks kept options unconfirmed: all of them, one model's, or those another version or config listed. */
	unconfirmOptions(
		id: string,
		only?: Versions | { model: string } | { config: string },
	): void {
		const kept = this.options.get(id);
		for (const [model, entry] of kept ?? []) {
			const hit =
				!only ||
				("model" in only
					? only.model === model
					: "config" in only
						? entry.config !== undefined && entry.config !== only.config
						: differs(entry.version, only.version) ||
							differs(entry.companionVersion, only.companionVersion));
			if (hit && entry.confirmed)
				kept?.set(model, { ...entry, confirmed: false });
		}
	}

	/** What the check read from the harness itself: its current model, effort option and image capability. */
	rememberCheck(
		id: string,
		facts: Omit<
			Check,
			| "at"
			| "modes"
			| "efforts"
			| "sandbox"
			| "version"
			| "companionVersion"
			| "account"
			| "signInMethods"
			| "providers"
			| "lastTry"
		> &
			Partial<
				Pick<
					Check,
					| "modes"
					| "efforts"
					| "sandbox"
					| "version"
					| "companionVersion"
					| "account"
					| "signInMethods"
					| "providers"
				>
			>,
		runtime = "",
	) {
		this.checks.set(id, {
			at: clock.date().toISOString(),
			version: null,
			companionVersion: null,
			modes: null,
			efforts: null,
			sandbox: null,
			account: null,
			...facts,
			lastTry: null,
		});
		this.runtimes.set(id, runtime);
		this.unconfirmOptions(id, {
			version: facts.version ?? null,
			companionVersion: facts.companionVersion ?? null,
		});
	}

	/** A later check that did not answer: the pass stands, with the try beside it. */
	keepWithTry(id: string, lastTry: NonNullable<Check["lastTry"]>): void {
		const kept = this.checks.get(id);
		if (kept) this.checks.set(id, { ...kept, lastTry });
	}

	/**
	 * Drops what the last check saw, after a runtime field changed what the next run starts (#907).
	 * Each model's options stay, unconfirmed; account stops stay too, since a new program bills the same account.
	 */
	forget(id: string): void {
		this.unconfirmOptions(id);
		this.offered.delete(id);
		this.configs.delete(id);
		this.checks.delete(id);
		this.runtimes.delete(id);
	}

	/** Drops everything kept for a removed login, its model options included. */
	drop(id: string): void {
		this.forget(id);
		this.stops.delete(id);
		this.options.delete(id);
	}

	/** Every kept check with its runtime and offered models, for the HARNESS_CHECKS row. */
	snapshot(): ChecksSnapshot {
		const agents: ChecksSnapshot["agents"] = {};
		for (const [id, check] of this.checks) {
			// A stale list stays in memory only: an older build would read it as current.
			const offered = this.offered.get(id);
			agents[id] = {
				check,
				runtime: this.runtimes.get(id) ?? "",
				offered: offered && !offered.stale ? offered : null,
			};
		}
		return {
			v: 1,
			agents,
			modelOptions: Object.fromEntries(
				[...this.options].map(([id, kept]) => [id, Object.fromEntries(kept)]),
			),
			accountStops: Object.fromEntries(this.stops),
		};
	}

	/**
	 * Loads a snapshot, keeping only the checks whose runtime is still the agent's current one.
	 * Options of a live login always load, unconfirmed when its check did not.
	 */
	restore(
		snapshot: ChecksSnapshot,
		/** Null for a key that is neither a harness nor a live instance: its entry is dropped. */
		currentRuntime: (key: string) => string | null,
		/** The key's account now (`accountKey`); a stop met on another one is dropped. */
		currentAccount: (key: string) => string | null = () => null,
	): void {
		for (const [key, entry] of Object.entries(snapshot.agents)) {
			if (currentRuntime(key) !== entry.runtime) continue;
			this.checks.set(key, entry.check);
			this.runtimes.set(key, entry.runtime);
			if (entry.offered) this.offered.set(key, entry.offered);
		}
		for (const [key, kept] of Object.entries(snapshot.modelOptions ?? {})) {
			const runtime = currentRuntime(key);
			if (runtime === null) continue;
			this.options.set(key, new Map(Object.entries(kept)));
			if (snapshot.agents[key]?.runtime !== runtime) this.unconfirmOptions(key);
		}
		for (const [key, kept] of Object.entries(snapshot.accountStops ?? {})) {
			const account = currentAccount(key);
			const held = kept.filter((s) => s.account === account);
			if (held.length) this.stops.set(key, held);
		}
	}

	/** Null until a readiness check has answered for this instance key. */
	checked(id: string, runtime?: string): HarnessStatus["checked"] {
		const previous = this.runtimes.get(id);
		if (runtime && previous && previous !== runtime) this.forget(id);
		return this.checks.get(id) ?? null;
	}

	runModel(
		id: HarnessId,
		key: string = id,
		stops: readonly AccountStop[] = [],
	): string | null {
		const offered = this.offered.get(key);
		return preferredModel(
			id,
			this.checked(key),
			offered && !offered.stale ? offered.models : [],
			stops,
		);
	}

	/** An instance with its own program is judged by its own check; one on the agent's program by either's newest. */
	versionRefusal({
		key,
		harness,
		command,
	}: Pick<ResolvedInstance, "key" | "harness" | "command">): string | null {
		const newest = [this.checked(key), command ? null : this.checked(harness)]
			.filter((check) => !!check?.version)
			.sort(
				(left, right) =>
					Date.parse(right?.at ?? "") - Date.parse(left?.at ?? ""),
			)[0];
		return instanceVersionRefusal(HARNESS_REGISTRY[harness], newest?.version);
	}

	/** Read per call, so an edited drop-in applies without a restart. */
	catalogue(): ModelCatalogue {
		const path = join(this.workspaceDir(), OPERATOR_CATALOGUE_FILE);
		let candidate: unknown;
		if (existsSync(path)) {
			try {
				candidate = JSON.parse(readFileSync(path, "utf8"));
			} catch (err) {
				candidate = `unreadable: ${(err as Error).message}`;
			}
		}
		const picked = pickModelCatalogue(candidate);
		if (picked.warning && picked.warning !== this.lastWarning)
			this.logger.warn(`${path}: ${picked.warning}`);
		this.lastWarning = picked.warning;
		return picked.catalogue;
	}

	offeredModels(
		id: HarnessId,
		key: string,
		catalogue: ModelCatalogue,
	): HarnessStatus["models"] | undefined {
		const offered = this.offered.get(key);
		const vendor = HARNESS_REGISTRY[id].vendor;
		if (!offered) return undefined;
		const namingId = namingModelId(
			catalogue,
			id,
			offered.models.map((m) => m.id),
		);
		return {
			source: "harness",
			state: offered.stale
				? "stale"
				: offered.models.length
					? "confirmed"
					: "empty",
			asOf: offered.at,
			...(offered.note ? { note: offered.note } : {}),
			entries: offered.models.map((m) => {
				const note = annotateModel(catalogue, id, m.id);
				return {
					...m,
					status: note.known ? note.entry.status : null,
					training: note.known && note.entry.training === true,
					maker: modelMakerId(catalogue, id, m.id, vendor),
					...(m.id === namingId ? { naming: true } : {}),
				};
			}),
		};
	}

	/** The agent's own list once it has offered one, else the bundled catalogue. */
	modelsFor(
		id: HarnessId,
		catalogue = this.catalogue(),
	): HarnessStatus["models"] {
		const vendor = HARNESS_REGISTRY[id].vendor;
		return (
			this.offeredModels(id, id, catalogue) ?? {
				source: "catalogue",
				state: "unknown",
				asOf: catalogue.updatedAt,
				...(this.checks.get(id)?.outcome === "sign-in-needed"
					? {
							note: `${HARNESS_REGISTRY[id].label} is signed out, so it listed no models; these are bundled suggestions.`,
						}
					: {}),
				entries: catalogueModels(catalogue, id).map((m) => ({
					id: m.id,
					name: m.name,
					status: m.status,
					training: m.training === true,
					maker: m.maker ?? vendor ?? null,
				})),
			}
		);
	}
}
