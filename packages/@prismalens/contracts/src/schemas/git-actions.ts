// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";

const ref = z.string().trim().min(1).max(255);
export const CreatePrSchema = z.object({
	title: z.string().trim().min(1).max(255),
	body: z.string().max(65000).default(""),
	base: ref,
	head: ref,
	draft: z.boolean().optional(),
	labels: z.array(ref).max(50).default([]),
	repository: ref.optional(),
});
export type CreatePr = z.output<typeof CreatePrSchema>;
export const GitCommandSchema = z
	.discriminatedUnion("action", [
		z.object({
			action: z.literal("preview"),
			createPr: z.boolean().optional(),
			publish: z.boolean().optional(),
		}),
		z.object({
			action: z.literal("publish"),
			host: z.enum(["github.com", "gitlab.com"]),
			account: ref,
			name: ref.regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
			private: z.boolean().default(true),
			head: ref,
		}),
		z.object({
			action: z.literal("commit"),
			branch: ref.optional(),
			files: z.array(z.string()).min(1),
			revision: ref,
			message: z.string().trim().min(1).max(65000),
		}),
		z.object({ action: z.literal("branch"), branch: ref, push: z.boolean() }),
		z.object({ action: z.literal("push"), head: ref }),
		z.object({
			action: z.literal("markReady"),
			prId: ref.optional(),
			head: ref,
			number: z.number().int().positive(),
		}),
		z.object({
			action: z.literal("restore"),
			head: ref,
			upstream: ref.optional(),
		}),
		z.object({ action: z.literal("compare"), head: ref }),
		z.object({ action: z.literal("update"), head: ref, base: ref }),
		z.object({
			action: z.literal("abort"),
			head: ref,
			mergeHead: ref,
			mergeAttempt: ref,
		}),
		z.object({ action: z.literal("conflicts"), head: ref.optional() }),
		CreatePrSchema.extend({ action: z.literal("createPr") }),
	])
	.and(
		z.object({
			expectedHead: z.string().optional(),
			expectedDestination: z.string().optional(),
		}),
	);
export type GitCommand = z.output<typeof GitCommandSchema>;
export const GitResultSchema = z.object({
	message: z.string(),
	error: z.boolean().optional(),
	url: z.string().optional(),
	comparison: z
		.object({
			local: z.string(),
			remote: z.string(),
			commits: z.string(),
			files: z.array(z.string()),
		})
		.optional(),
	conflicts: z.array(z.string()).optional(),
	mergeHead: z.string().optional(),
	mergeAttempt: z.string().optional(),
	preview: z
		.object({
			files: z.array(z.string()),
			revision: z.string(),
			branch: z.string(),
			message: z.string(),
			head: z.string(),
			base: z.string(),
			title: z.string(),
			body: z.string(),
			host: z.string().optional(),
			destination: z.string(),
			prDraft: z.boolean().optional(),
			accounts: z
				.array(
					z.object({
						host: z.enum(["github.com", "gitlab.com"]),
						account: z.string(),
					}),
				)
				.optional(),
		})
		.optional(),
});
export type GitResult = z.output<typeof GitResultSchema>;
