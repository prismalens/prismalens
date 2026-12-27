// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ProposalIdSchema,
	ProposalSchema,
	SubagentsPageSchema,
	SubagentsQuerySchema,
	ThreadLinksSchema,
	ThreadTreeIdSchema,
} from "../schemas/index.js";
/**
 * Threads that start threads (#1101 cat 10): who started a thread and what it started,
 * and the cards an agent proposes.
 */
import { oc } from "./access.js";

const OWNER = {
	access: "owner",
	refusal: "Only the owner can change what agents may run.",
} as const;

export const threadTreeContract = {
	/**
	 * Who started a thread and the threads it started (#1101 cat 10)
	 * GET /threads/:id/links
	 */
	links: oc
		.route({
			method: "GET",
			path: "/threads/{id}/links",
			summary: "Read a thread's start links",
			tags: ["threads"],
		})
		.input(ThreadTreeIdSchema)
		.output(ThreadLinksSchema),

	/**
	 * Every sub-agent the thread's agent ever ran, one parent and one page at a time
	 * GET /threads/:id/subagents
	 */
	subagents: oc
		.route({
			method: "GET",
			path: "/threads/{id}/subagents",
			summary: "Read a thread's sub-agents by parent",
			tags: ["threads"],
		})
		.input(SubagentsQuerySchema)
		.output(SubagentsPageSchema),

	/**
	 * Apply what the agent proposed, through the normal API for its kind. Host only.
	 * POST /threads/:id/proposals/:pid/apply
	 */
	applyProposal: oc
		.route({
			method: "POST",
			path: "/threads/{id}/proposals/{pid}/apply",
			summary: "Apply an agent's proposal",
			tags: ["threads"],
		})
		.meta(OWNER)
		.input(ProposalIdSchema)
		.output(ProposalSchema),

	/**
	 * POST /threads/:id/proposals/:pid/dismiss
	 */
	dismissProposal: oc
		.route({
			method: "POST",
			path: "/threads/{id}/proposals/{pid}/dismiss",
			summary: "Dismiss an agent's proposal",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ProposalIdSchema)
		.output(ProposalSchema),

};
