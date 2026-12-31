// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Issues linked to a thread, their state read from GitHub or GitLab. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";

export const ISSUE_LINK_STATES = ["open", "closed", "unknown"] as const;
export const IssueLinkStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(ISSUE_LINK_STATES),
);

/** Why an issue closed, in the host's word; GitLab gives none. */
export const IssueLinkReasonSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["completed", "not_planned", "duplicate"]),
);
export type IssueLinkReason = z.infer<typeof IssueLinkReasonSchema>;

/** Why the last read gave no state: no sign-in that may read it, not found, or moved to another repository. */
export const IssueLinkProblemSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["signin", "gone", "moved"]),
);
export type IssueLinkProblem = z.infer<typeof IssueLinkProblemSchema>;

export const IssueLinkSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		url: z.string(),
		host: z.enum(["github", "gitlab"]),
		repositoryId: z.string().optional(),
		/** `owner/repo`, or a GitLab project path with its groups. */
		repo: z.string(),
		number: z.number().int().positive(),
		/** Null until the host has answered. */
		title: z.string().nullable(),
		state: IssueLinkStateSchema,
		stateReason: IssueLinkReasonSchema.nullable(),
		problem: IssueLinkProblemSchema.nullable(),
		/** The host did not answer the last read, so this is what it said before. */
		stale: z.boolean(),
		source: z.enum(["user", "agent"]),
		fetchedAt: DateStringSchema.nullable(),
	}),
);
export type IssueLink = z.infer<typeof IssueLinkSchema>;

export const ThreadIssuesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		issues: z.array(IssueLinkSchema),
		/** Settings → Pull requests → "Follow pull requests"; off means no host is called. */
		statusEnabled: z.boolean(),
	}),
);
export type ThreadIssues = z.infer<typeof ThreadIssuesSchema>;

export const LinkIssueSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		url: z.string().trim().url().max(2000),
	}),
);

export const UnlinkIssueSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		issueId: z.string().uuid(),
	}),
);
