// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	AgentProposalChangeSchema,
	type Proposal,
	type ProposalChange,
} from "@prismalens/wire/schemas";
import { z } from "zod";
import {
	defineHarnessTool,
	type Failure,
	fail,
	type HarnessTool,
	registered,
} from "../../../integrations/harness/index.js";
import { ANYWHERE } from "./serves.js";

export interface ProposalsData {
	propose(
		runId: string,
		change: ProposalChange,
		why: string,
	): Promise<Proposal | { error: string; invalid?: true; failure?: Failure }>;
}

/** One card for any change an agent proposes; nothing changes until the user applies it (#1024). */
export function proposeTools(data: ProposalsData): HarnessTool[] {
	return [
		defineHarnessTool({
			...registered("pl_propose_action"),
			group: "record",
			serves: ANYWHERE,
			input: z.object({
				change: AgentProposalChangeSchema,
				why: z.string().trim().min(1).max(1_000),
			}),
			run: async ({ change, why }, ctx) => {
				const r = await data.propose(ctx.runId, change, why);
				if ("error" in r && r.invalid)
					return fail(
						"invalid_input",
						r.error,
						"Propose a value inside the setting's range, or none.",
					);
				if ("error" in r)
					return fail(
						"limit_reached",
						r.error,
						"Wait for the user to apply or dismiss the open cards before proposing more.",
					);
				return {
					value: {
						proposalId: r.id,
						state: r.state,
						next: "The user applies or dismisses it on the card; you hear nothing more unless they tell you.",
					},
				};
			},
		}),
		defineHarnessTool({
			...registered("pl_project_add"),
			group: "core",
			serves: ANYWHERE,
			input: z.object({
				source: z
					.string()
					.trim()
					.min(1)
					.max(1_000)
					.describe("The folder's full path, or the git address."),
				why: z
					.string()
					.trim()
					.min(1)
					.max(1_000)
					.describe("Shown to the user on the card."),
			}),
			run: async ({ source, why }, ctx) => {
				const r = await data.propose(
					ctx.runId,
					{ kind: "project_add", source },
					why,
				);
				if ("failure" in r && r.failure) return r.failure;
				if ("error" in r)
					return r.invalid
						? fail("invalid_input", r.error, "Name another folder or address.")
						: fail(
								"limit_reached",
								r.error,
								"Wait for the user to apply or dismiss the open cards before proposing more.",
							);
				return {
					value: {
						proposalId: r.id,
						state: r.state,
						next: "The project is added when the user clicks Apply on the card; you hear nothing more unless they tell you.",
					},
				};
			},
		}),
	];
}
