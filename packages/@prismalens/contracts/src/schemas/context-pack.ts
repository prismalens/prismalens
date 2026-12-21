// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The CONTEXT PACK — host-assembled facts the rented harness cannot
 * reach by iterating over logs, metrics, and the repo in its cwd. Computed
 * app-side BEFORE dispatch, pulled on demand,
 * and injected as ORDERED EVIDENCE.
 *
 * SECURITY (#207): every free-text field here may be attacker-controllable, so
 * each is hard-capped and the engine renders the whole pack inside a fenced
 * DATA-ONLY block.
 *
 * NOT the same object as `Overlay` (./overlay.ts): that one is POST-report
 * enrichment keyed on report hypotheses. This one is PRE-dispatch input.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DependencyCriticalitySchema } from "./common.js";

/** A service one dependency-graph hop from the affected service. */
export const NeighborServiceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string().min(1).max(120),
		/** "dependent": the neighbour calls the affected service; "dependency": the affected service calls it. */
		relation: z.enum(["dependent", "dependency"]),
		/**
		 * Edge criticality as recorded in the service graph, when set.
		 *
		 * Reuses `DependencyCriticalitySchema` — the vocabulary this package already
		 * exports and that `ServiceDependency.criticality` already stores. An earlier
		 * revision declared a free `z.string().max(40)` here, duplicating a controlled
		 * vocabulary from its own package: the host would have had to invent a mapping,
		 * and the two shapes would have drifted the moment either changed.
		 */
		criticality: DependencyCriticalitySchema.nullable(),
	}),
);
export type NeighborService = z.infer<typeof NeighborServiceSchema>;

export const UnavailableFamilySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		family: z.enum(["neighbors"]),
		/** Why — "provider timeout", "no active connection", "credential rejected". */
		reason: z.string().max(200),
	}),
);
export type UnavailableFamily = z.infer<typeof UnavailableFamilySchema>;

export const ContextPackSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The correlation window these facts were scoped to (ISO). */
		window: z.object({
			start: z.iso.datetime({ offset: true }).max(40),
			end: z.iso.datetime({ offset: true }).max(40),
		}),
		/** One-hop dependency neighbourhood in both directions, dependents first. */
		neighbors: z.array(NeighborServiceSchema).max(20),
		/** Families the host could not fill. Empty array = everything succeeded. */
		unavailable: z.array(UnavailableFamilySchema).max(3),
		/** When the host assembled this (ISO). */
		assembledAt: z.iso.datetime({ offset: true }).max(40),
	}),
);
export type ContextPack = z.infer<typeof ContextPackSchema>;
