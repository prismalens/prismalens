// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Importing projects from the coding agents' local history (#1239). */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";

/** Whether this client may scan (the host's own session), and whether the first-run card was put away. */
export const ProjectImportAvailabilitySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		available: z.boolean(),
		dismissed: z.boolean(),
		/** Every agent with a history reader, by its registry name; the card lists the installed ones. */
		agents: z.array(z.object({ id: z.string(), name: z.string() })),
	}),
);
export type ProjectImportAvailability = z.infer<
	typeof ProjectImportAvailabilitySchema
>;

export const ProjectImportDismissSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ dismissed: z.boolean() }),
);

export const IMPORT_AGENT_STATES = [
	"found",
	"none",
	"not-installed",
	"partial",
	"unreadable",
	"unknown-format",
] as const;
export type ImportAgentState = (typeof IMPORT_AGENT_STATES)[number];

/** One agent's line under the list: what its reader found, or why it could not read. */
export const ImportAgentLineSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		agent: z.string(),
		name: z.string(),
		state: z.enum(IMPORT_AGENT_STATES),
		/** An error code or a short cause; never a path. */
		reason: z.string().optional(),
		/** Folders it named that became candidates. */
		found: z.number().int(),
		/** Cut short at the deadline. */
		cutShort: z.boolean(),
	}),
);
export type ImportAgentLine = z.infer<typeof ImportAgentLineSchema>;

export const ImportCandidateAgentSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		agent: z.string(),
		lastUsed: z.number().nullable(),
		sessions: z.number().int(),
	}),
);

/** A folder the agents worked in, collapsed to its main checkout or top folder. */
export const ImportCandidateSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The folder as the disk names it. */
		path: z.string(),
		/** `path` with the home folder as `~`. */
		shownPath: z.string(),
		name: z.string(),
		/** `origin`, else the first remote, with no secret; null when none or refused. */
		remote: z.string().nullable(),
		/** No `.git` up to the mount root. */
		plain: z.boolean(),
		/** Epoch ms, the newest of its agents; null when no agent keeps a time. */
		lastUsed: z.number().nullable(),
		agents: z.array(ImportCandidateAgentSchema),
		/** Pre-checked: used within 30 days, at most the 10 newest. */
		checked: z.boolean(),
		/** Already a project: shown under Already added and never checkable. */
		alreadyAdded: z.boolean(),
	}),
);
export type ImportCandidate = z.infer<typeof ImportCandidateSchema>;

export const ProjectImportScanSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		candidates: z.array(ImportCandidateSchema),
		agents: z.array(ImportAgentLineSchema),
		dropped: z.object({
			/** On a drive or mount not classified local: never opened. */
			otherDrives: z.number().int(),
			/** Not classified and read by the deadline, or a probe timed out. */
			notInTime: z.number().int(),
			/** Past the 200 newest. */
			overLimit: z.number().int(),
		}),
	}),
);
export type ProjectImportScan = z.infer<typeof ProjectImportScanSchema>;

export const ProjectImportCommitSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ paths: z.array(z.string().min(1)).min(1).max(200) }),
);

export const IMPORT_OUTCOMES = ["added", "already-added", "failed"] as const;

export const ProjectImportResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		results: z.array(
			z.object({
				path: z.string(),
				outcome: z.enum(IMPORT_OUTCOMES),
				/** The project the row ended with: the new one, or the one it matched. */
				repositoryId: z.string().nullable(),
				reason: z.string().optional(),
			}),
		),
	}),
);
export type ProjectImportResult = z.infer<typeof ProjectImportResultSchema>;
