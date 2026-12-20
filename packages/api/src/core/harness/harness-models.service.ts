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
import { Injectable, Logger } from "@nestjs/common";
import { getAppDataDir } from "@prismalens/config";
import {
	annotateModel,
	catalogueModels,
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
	instanceVersionRefusal,
	type ModelCatalogue,
	modelMakerId,
	pickModelCatalogue,
	preferredModel,
} from "@prismalens/config/harness";
import {
	type HarnessStatus,
	HarnessStatusSchema,
} from "@prismalens/contracts/schemas";
import { z } from "zod";
import * as clock from "../clock.js";
import { configStamp } from "./agent-config.js";

export const OPERATOR_CATALOGUE_FILE = "model-catalogue.json";

type Check = NonNullable<HarnessStatus["checked"]>;
type OfferedModel = { id: string; name: string; description?: string };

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
				})
				.nullable(),
		}),
	),
});
export type ChecksSnapshot = z.infer<typeof ChecksSnapshotSchema>;

@Injectable()
export class HarnessModelsService {
	private readonly logger = new Logger(HarnessModelsService.name);
	/** Keyed by instance key (#1398): an isolated instance's id, else the harness id. */
	private readonly offered = new Map<
		string,
		{ at: string; models: OfferedModel[] }
	>();
	private lastWarning: string | undefined;

	/** Where the operator's drop-in lives; a field so a test can point it elsewhere. */
	workspaceDir: () => string = getAppDataDir;

	private readonly checks = new Map<
		string,
		NonNullable<HarnessStatus["checked"]>
	>();
	/** Each key's model config files as its last check started; see configChanged. */
	private readonly stamps = new Map<string, string>();
	/** The runtime key each kept check ran under (#1171). */
	private readonly runtimes = new Map<string, string>();

	/** Remember what a readiness check saw the harness offer. An empty list forgets. */
	remember(id: string, models: OfferedModel[] | undefined) {
		if (models?.length)
			this.offered.set(id, { at: clock.date().toISOString(), models });
		else this.offered.delete(id);
	}

	/** Notes the agent's model config files as a check starts, so a later edit is seen. */
	async stampConfig(id: string, paths: string[]): Promise<void> {
		this.stamps.set(id, await configStamp(paths));
	}

	/** True, and the offered list dropped, when a config file changed since the last check started. */
	async configChanged(id: string, paths: string[]): Promise<boolean> {
		const before = this.stamps.get(id);
		if (before === undefined || !this.offered.has(id)) return false;
		if ((await configStamp(paths)) === before) return false;
		this.offered.delete(id);
		this.stamps.delete(id);
		return true;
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
	}

	/** A later check that did not answer: the pass stands, with the try beside it. */
	keepWithTry(id: string, lastTry: NonNullable<Check["lastTry"]>): void {
		const kept = this.checks.get(id);
		if (kept) this.checks.set(id, { ...kept, lastTry });
	}

	/** Drops what the last check saw, after a runtime field changed what the next run starts (#907). */
	forget(id: string): void {
		this.offered.delete(id);
		this.checks.delete(id);
		this.runtimes.delete(id);
	}

	/** Every kept check with its runtime and offered models, for the HARNESS_CHECKS row. */
	snapshot(): ChecksSnapshot {
		const agents: ChecksSnapshot["agents"] = {};
		for (const [id, check] of this.checks)
			agents[id] = {
				check,
				runtime: this.runtimes.get(id) ?? "",
				offered: this.offered.get(id) ?? null,
			};
		return { v: 1, agents };
	}

	/** Loads a snapshot, keeping only the entries whose runtime is still the agent's current one. */
	restore(
		snapshot: ChecksSnapshot,
		/** Null for a key that is neither a harness nor a live instance: its entry is dropped. */
		currentRuntime: (key: string) => string | null,
	): void {
		for (const [key, entry] of Object.entries(snapshot.agents)) {
			if (currentRuntime(key) !== entry.runtime) continue;
			this.checks.set(key, entry.check);
			this.runtimes.set(key, entry.runtime);
			if (entry.offered) this.offered.set(key, entry.offered);
		}
	}

	/** Null until a readiness check has answered for this instance key. */
	checked(id: string, runtime?: string): HarnessStatus["checked"] {
		const previous = this.runtimes.get(id);
		if (runtime && previous && previous !== runtime) this.forget(id);
		return this.checks.get(id) ?? null;
	}

	runModel(id: HarnessId, key: string = id): string | null {
		return preferredModel(
			id,
			this.checked(key),
			this.offered.get(key)?.models ?? [],
		);
	}

	versionRefusal(harness: HarnessId, instance: string): string | null {
		const newest = [this.checked(instance), this.checked(harness)]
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
		return {
			source: "harness",
			asOf: offered.at,
			entries: offered.models.map((m) => {
				const note = annotateModel(catalogue, id, m.id);
				return {
					...m,
					status: note.known ? note.entry.status : null,
					training: note.known && note.entry.training === true,
					maker: modelMakerId(catalogue, id, m.id, vendor),
				};
			}),
		};
	}

	/** `endpointNote` marks the bundled entries only: the agent's own list is what its endpoint offers. */
	modelsFor(
		id: HarnessId,
		catalogue = this.catalogue(),
		endpointNote?: string | null,
	): HarnessStatus["models"] {
		const vendor = HARNESS_REGISTRY[id].vendor;
		return (
			this.offeredModels(id, id, catalogue) ?? {
				source: "catalogue",
				asOf: catalogue.updatedAt,
				...(endpointNote ? { endpointNote } : {}),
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
