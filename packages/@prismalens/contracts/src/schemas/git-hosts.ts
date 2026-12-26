// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Connecting a git host: its token draft, the checks run on it, and what the hosts page shows. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";

const hasUserinfo = (value: string): boolean => {
	try {
		const u = new URL(value);
		return !!u.username || !!u.password;
	} catch {
		return false;
	}
};

export const SourceDraftSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		type: z.literal("git-host-token"),
		/** No `user:pass@`, `?query` or `#fragment`: a credential goes in `credential`, not the address (#848). */
		url: z
			.string()
			.trim()
			.url()
			.refine((u) => !hasUserinfo(u), {
				message:
					"Credentials in the address are not supported. Put the token in its own field.",
			})
			.refine((u) => !/[?#]/.test(u), {
				message:
					"A query string or fragment in the address is not supported. Put the token in its own field.",
			}),
		credential: z.object({
			kind: z.literal("bearer"),
			token: z
				.string()
				.trim()
				.min(1)
				.regex(/^[^\r\n]*$/, "must be one line"),
		}),
		label: z.string().trim().min(1).optional(),
		/** `connect` saves without a probe, so the token reads "Not tested yet" (#848). */
		saveUntested: z.boolean().optional(),
		/** A code host's non-secret fields its scheme declares, such as a Bitbucket workspace. */
		fields: z.record(z.string(), z.string().trim()).optional(),
		/** A saved git host token this draft replaces in place, keeping its pins. */
		replaces: z.string().min(1).optional(),
	}),
);
export type SourceDraft = z.infer<typeof SourceDraftSchema>;

export const ProbeResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		capability: z.string(),
		need: z.enum(["required", "optional"]),
		why: z.string(),
		ok: z.boolean(),
		/** What it found, or why it failed, in PrismaLens's words. */
		detail: z.string(),
	}),
);
export type ProbeResult = z.infer<typeof ProbeResultSchema>;

export const ProbeReportSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		type: z.string(),
		/** The only host the credential is sent to. */
		host: z.string(),
		ok: z.boolean(),
		probes: z.array(ProbeResultSchema),
		discovered: z.object({
			/** How many repositories a git token's check listed on its first page. */
			repositories: z.number().int().nonnegative().optional(),
		}),
		/** A git token with no repository on its host to try: neither passed nor failed. */
		untested: z.boolean().optional(),
	}),
);
export type ProbeReport = z.infer<typeof ProbeReportSchema>;

/** `connectionId` is null when a required probe failed and nothing was saved. */
export const ConnectSourceResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		connectionId: z.string().nullable(),
		report: ProbeReportSchema,
	}),
);

const GitHostRepoSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		repositoryId: z.string(),
		url: z.string(),
	}),
);

export const GitAccessSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		state: z.enum([
			"ready",
			"signed-out",
			"read-only",
			"denied",
			"unknown",
			"local",
			"public",
		]),
		host: z.string().optional(),
		account: z.string().optional(),
		via: z.string().optional(),
		cli: z.enum(["gh", "glab", "twg"]).optional(),
		canRead: z.boolean().optional(),
		canPush: z.boolean().optional(),
		canOpenPr: z.boolean().optional(),
		fix: z.string().optional(),
	}),
);
export type GitAccess = z.infer<typeof GitAccessSchema>;

export const GitHostViewSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		host: z.string(),
		access: GitAccessSchema.optional(),
		/** The steps that apply on this host, in the order they are tried. */
		order: z.array(z.enum(["pin", "stored", "env", "machine"])),
		stored: z.array(
			z.object({
				connectionId: z.string(),
				label: z.string(),
				fingerprint: z.string(),
				status: z.string(),
				testedAt: z.string().nullable(),
				pinnedRepos: z.array(GitHostRepoSchema),
			}),
		),
		env: z.object({ variable: z.string(), fingerprint: z.string() }).nullable(),
		machine: z.object({ helper: z.string() }).nullable(),
		/** Two or more stored tokens and at least one repository that pins none. */
		ambiguous: z.boolean(),
		/** The repositories on this host that pin no token; the "Pick a token" remedy pins them. */
		unpinnedRepos: z.array(GitHostRepoSchema),
	}),
);
export type GitHostView = z.infer<typeof GitHostViewSchema>;

export const HostImagesToggleSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ enabled: z.boolean() }),
);

/** Add project → From GitHub, GitLab or Bitbucket (#1024 E): what the resolved credential can see. */
export const HostRepositoriesInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** A git host's name as `GET /sources/git-hosts` lists it, e.g. `github.com`. */
		host: z.string().trim().min(1).max(253),
		search: z.string().trim().max(200).optional(),
		page: z.coerce.number().int().min(1).max(100).optional(),
	}),
);

export const HostRepositorySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		fullName: z.string(),
		/** The https clone URL; a pick becomes the existing git-URL source. */
		url: z.string(),
		private: z.boolean(),
		pushedAt: z.string().nullable(),
		description: z.string().optional(),
		/** What the host's list answer already holds; absent where a host does not send it. */
		language: z.string().optional(),
		topics: z.array(z.string()).optional(),
		archived: z.boolean().optional(),
		ownerAvatarUrl: z.string().optional(),
	}),
);
export type HostRepository = z.infer<typeof HostRepositorySchema>;

export const HostRepositoriesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** `none`: no credential for the host; offer connect or a pasted URL. */
		credential: z.enum(["resolved", "none"]),
		repositories: z.array(HostRepositorySchema),
		hasMore: z.boolean(),
	}),
);
export type HostRepositories = z.infer<typeof HostRepositoriesSchema>;
