// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_IDS } from "@prismalens/config/harness";
import { z } from "zod";
import { AgentInstanceIdSchema } from "../schemas/agent-instance.js";
import { HOST_BROWSER_ONLY, oc } from "./access.js";

const agent = z.enum(HARNESS_IDS);
const offer = z.object({
	version: z.string(),
	source: z.enum(["npm", "vendor"]),
	size: z.number().optional(),
});
const half = z.enum(["cli", "adapter"]);
const change = z.object({
	agent,
	/** The half `version` names; the agent's own program when absent. */
	target: half.optional(),
	version: z.string(),
	/** The other half's version, when the two change together. */
	pair: z.string().optional(),
});
const operation = change.extend({ id: z.string() });
const outcome = operation.extend({
	kind: z.literal("agent-install"),
	destination: z.literal("agent-settings"),
	occurredAt: z.string(),
	result: z.enum(["installed", "failed", "cancelled"]),
	reason: z.string().optional(),
});
const job = operation.extend({
	phase: z.enum([
		"downloading",
		"checking",
		"waiting",
		"cancelling",
		"finished",
	]),
	outcome: outcome.optional(),
});
export type AgentInstallOutcome = z.infer<typeof outcome>;
export type AgentInstallJob = z.infer<typeof job>;

const copy = z.object({
	active: z.string().nullable(),
	previous: z.string().nullable(),
	sizeOnDisk: z.number(),
});
const target = z.object({
	agent,
	target: half.optional(),
});
const swap = z.object({ active: z.string(), previous: z.string() });
const rollback = swap.extend({
	/** The other half, when it changes in the same step; null goes back to the built-in adapter. */
	pair: swap.extend({ previous: z.string().nullable() }).optional(),
});
const updateRow = z.object({
	agent,
	target: half,
	active: z.string(),
	update: z
		.object({
			version: z.string(),
			pair: z.string().optional(),
			/** Why PrismaLens supports this release only partly. */
			note: z.string().optional(),
		})
		.nullable(),
	/** A newest release that only a newer PrismaLens can run. */
	needsApp: z.string().nullable(),
	rollback: rollback.nullable(),
	/** The newer copy a rollback left on disk, when `update` doesn't offer it. */
	switchTo: rollback.optional(),
});
export type AgentUpdateRow = z.infer<typeof updateRow>;
const maintenance = (action: "rollback" | "repair" | "remove") =>
	oc
		.route({
			method: "POST",
			path: `/agents/managed/${action}`,
			summary: `Managed agent copy: ${action}`,
			tags: ["agents"],
		})
		.meta(HOST_BROWSER_ONLY);

export const agentsContract = {
	instances: {
		/** Deletes an added login's row, sign-in and history; refused while a run, queued follow-up, schedule or live session uses it. */
		remove: oc
			.route({
				method: "POST",
				path: "/agents/instances/remove",
				summary: "Remove an added agent login",
				tags: ["agents"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(z.object({ id: AgentInstanceIdSchema }))
			.output(z.object({})),
	},
	updates: {
		list: oc
			.route({
				method: "POST",
				path: "/agents/updates/list",
				summary: "List updates and rollbacks for installed agent copies",
				tags: ["agents"],
			})
			.meta(HOST_BROWSER_ONLY)
			.output(z.object({ rows: z.array(updateRow) })),
		apply: oc
			.route({
				method: "POST",
				path: "/agents/updates/apply",
				summary: "Update one installed agent copy",
				tags: ["agents"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(change)
			.output(operation),
	},
	managed: {
		program: oc
			.route({
				method: "POST",
				path: "/agents/managed/program",
				summary: "Read installed agent copies",
				tags: ["agents"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(z.object({ agent }))
			.output(z.object({ cli: copy, adapter: copy.nullable() })),
		rollback: maintenance("rollback")
			.input(
				target.extend({
					expected: rollback,
				}),
			)
			.output(z.object({})),
		repair: maintenance("repair").input(target).output(z.object({})),
		remove: maintenance("remove").input(target).output(z.object({})),
		status: oc
			.route({
				method: "POST",
				path: "/agents/managed/status",
				summary: "Read agent downloads and optionally check one offer",
				tags: ["agents"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(z.object({ agent: agent.optional() }))
			.output(z.object({ jobs: z.array(job), offer: offer.nullable() })),
		install: oc
			.route({
				method: "POST",
				path: "/agents/managed/install",
				summary: "Install an offered agent version",
				tags: ["agents"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(z.object({ agent, version: z.string() }))
			.output(operation),
		cancel: oc
			.route({
				method: "POST",
				path: "/agents/managed/cancel",
				summary: "Cancel this agent download",
				tags: ["agents"],
			})
			.meta(HOST_BROWSER_ONLY)
			.input(z.object({ agent, id: z.string() }))
			.output(z.object({})),
	},
};
