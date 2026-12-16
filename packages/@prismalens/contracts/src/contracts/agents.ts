// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { oc } from "@orpc/contract";
import { HARNESS_IDS } from "@prismalens/config/harness";
import { z } from "zod";

const agent = z.enum(HARNESS_IDS);
const offer = z.object({
	version: z.string(),
	source: z.enum(["npm", "vendor"]),
	size: z.number().optional(),
});
const operation = z.object({ agent, id: z.string(), version: z.string() });
const outcome = operation.extend({
	kind: z.literal("agent-install"),
	destination: z.literal("agent-settings"),
	occurredAt: z.string(),
	result: z.enum(["installed", "failed", "cancelled"]),
	reason: z.string().optional(),
});
const job = operation.extend({
	phase: z.enum(["downloading", "checking", "cancelling", "finished"]),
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
	target: z.enum(["cli", "adapter"]).optional(),
});
const maintenance = (action: "rollback" | "repair" | "remove") =>
	oc.route({
		method: "POST",
		path: `/agents/managed/${action}`,
		summary: `Managed agent copy: ${action}`,
		tags: ["agents"],
	});

export const agentsContract = {
	managed: {
		program: oc
			.route({
				method: "POST",
				path: "/agents/managed/program",
				summary: "Read installed agent copies",
				tags: ["agents"],
			})
			.input(z.object({ agent }))
			.output(z.object({ cli: copy, adapter: copy.nullable() })),
		rollback: maintenance("rollback")
			.input(
				target.extend({
					expected: z.object({ active: z.string(), previous: z.string() }),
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
			.input(z.object({ agent: agent.optional() }))
			.output(z.object({ jobs: z.array(job), offer: offer.nullable() })),
		install: oc
			.route({
				method: "POST",
				path: "/agents/managed/install",
				summary: "Install an offered agent version",
				tags: ["agents"],
			})
			.input(z.object({ agent, version: z.string() }))
			.output(operation),
		cancel: oc
			.route({
				method: "POST",
				path: "/agents/managed/cancel",
				summary: "Cancel this agent download",
				tags: ["agents"],
			})
			.input(z.object({ agent, id: z.string() }))
			.output(z.object({})),
	},
};
