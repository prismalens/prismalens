// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a permission ask would do, as facts the card draws. A fact PrismaLens does not know
 * is left out, never sent as zero, so the card can tell "no checks" from "checks not read".
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { PrHostSchema, PrReviewerSchema } from "./pull-request.js";
import { prHostTerms, prLabel } from "./pull-request-values.js";

/** Files and failing checks an ask names; the totals beside them count every one. */
export const ASK_ACTION_FILES_MAX = 50;
export const ASK_ACTION_FAILING_MAX = 20;

const count = () => z.number().int().nonnegative();

export const AskActionChangesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Every file changed; `files` lists the first ones. */
		total: count().optional(),
		additions: count().optional(),
		deletions: count().optional(),
		files: z
			.array(
				z.object({
					/** Starts with the repository's name when the thread has several. */
					path: z.string().max(1000),
					/** Absent for a binary file, or one whose diff the host left out. */
					additions: count().optional(),
					deletions: count().optional(),
				}),
			)
			.max(ASK_ACTION_FILES_MAX),
	}),
);
export type AskActionChanges = z.infer<typeof AskActionChangesSchema>;

export const AskActionChecksSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Includes skipped, cancelled and neutral checks, which are in no other count. */
		total: count(),
		failed: count(),
		running: count(),
		/** Absent when there are too many checks to have kept each one. */
		passed: count().optional(),
		/** The failed checks' names. */
		failing: z.array(z.string().max(300)).max(ASK_ACTION_FAILING_MAX),
	}),
);
export type AskActionChecks = z.infer<typeof AskActionChecksSchema>;

const branch = () => z.string().max(300);
const work = () => ({
	/** The git host; `prHostTerms(host)` has its own words. */
	host: PrHostSchema,
	/** `owner/repo`, or a GitLab project's full path. */
	repository: z.string().max(1000),
	repositoryUrl: z.string().url().max(2000).optional(),
	head: branch().optional(),
	commits: count().optional(),
	changes: AskActionChangesSchema.optional(),
});
const request = () => ({
	...work(),
	number: z.number().int().positive(),
	url: z.string().url().max(2000),
	title: z.string().max(1000).optional(),
	base: branch(),
	checks: AskActionChecksSchema.optional(),
	/** Empty when nobody has reviewed or been asked to. */
	reviews: z
		.array(PrReviewerSchema.pick({ login: true, state: true }))
		.max(50)
		.optional(),
});
const method = () => z.enum(["merge", "squash", "rebase"]);

export const AskActionSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("merge"), ...request(), method: method() }),
		z.object({
			kind: z.literal("auto_merge_on"),
			...request(),
			method: method(),
		}),
		z.object({ kind: z.literal("auto_merge_off"), ...request() }),
		z.object({ kind: z.literal("mark_ready"), ...request() }),
		z.object({
			kind: z.literal("open_pr"),
			...work(),
			title: z.string().max(1000),
			base: branch(),
		}),
		z.object({
			kind: z.literal("commit"),
			head: branch().optional(),
			/** The commit's first line. */
			message: z.string().max(1000).optional(),
			changes: AskActionChangesSchema.optional(),
		}),
		z.object({ kind: z.literal("push"), ...work(), base: branch().optional() }),
		z.object({
			kind: z.literal("undo_turn"),
			/** The turn's number in the Changes panel. */
			turn: z.number().int().positive().optional(),
			/** The turn's id in that panel's address, so the card opens its diff alone. */
			seq: z.number().int().nonnegative().optional(),
			changes: AskActionChangesSchema.optional(),
		}),
	]),
);
export type AskAction = z.infer<typeof AskActionSchema>;

/** The action in one plain line, for the CLI, a notification and a client that draws no card for it. */
export function askActionTitle(a: AskAction): string {
	switch (a.kind) {
		case "merge":
			return `Merge ${prLabel(a.host, a.number)}`;
		case "auto_merge_on":
			return `Turn on auto-merge for ${prLabel(a.host, a.number)}`;
		case "auto_merge_off":
			return `Turn off auto-merge for ${prLabel(a.host, a.number)}`;
		case "mark_ready":
			return `Mark ${prLabel(a.host, a.number)} ready for review`;
		case "open_pr":
			return `Open ${prHostTerms(a.host).short}: ${a.title}`;
		case "commit":
			return a.head ? `Commit on ${a.head}` : "Commit";
		case "push":
			return a.head ? `Push ${a.head}` : "Push commits";
		case "undo_turn":
			return a.turn ? `Undo turn ${a.turn}` : "Undo a turn";
	}
}

/** The action as it reads after "You approved" or "You declined". */
export function askActionDoing(a: AskAction): string {
	switch (a.kind) {
		case "merge":
			return `merging ${prLabel(a.host, a.number)}`;
		case "auto_merge_on":
			return `turning on auto-merge for ${prLabel(a.host, a.number)}`;
		case "auto_merge_off":
			return `turning off auto-merge for ${prLabel(a.host, a.number)}`;
		case "mark_ready":
			return `marking ${prLabel(a.host, a.number)} ready for review`;
		case "open_pr":
			return `opening ${prHostTerms(a.host).short}: ${a.title}`;
		case "commit":
			return a.head ? `committing on ${a.head}` : "committing";
		case "push":
			return a.head ? `pushing ${a.head}` : "pushing commits";
		case "undo_turn":
			return a.turn ? `undoing turn ${a.turn}` : "undoing a turn";
	}
}
