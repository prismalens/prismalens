// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The folder a thread works in, read from disk as it is now: one folder, a search, one file. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { RepoPathSchema } from "./evidence-blob.js";

/** Above this a file is named, not sent. */
export const THREAD_FILE_MAX_BYTES = 1024 * 1024;
/** The best matches a search answers with. */
export const THREAD_FILES_FOUND_MAX = 500;

const at = {
	id: z.string().uuid(),
	/** A name `threadFolders` gives. */
	root: z.string().min(1),
	/** A `stamp` from an earlier answer: unchanged since then answers `same`. */
	since: z.string().optional(),
};

/**
 * `gone`: not on disk. `outside`: a link that leads out of the thread's folder, never followed.
 * `unreadable`: on disk, and the system does not let PrismaLens read it.
 */
const why = ["gone", "outside", "unreadable"] as const;

export const ListThreadFolderSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ ...at, path: RepoPathSchema.optional() }),
);

export const ThreadFolderSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("state", [
		z.object({
			state: z.literal("ok"),
			folders: z.array(z.string()),
			files: z.array(z.string()),
			/** Null when the folder changed too recently for its time to tell the next change apart. */
			stamp: z.string().nullable(),
		}),
		z.object({ state: z.literal("same") }),
		z.object({ state: z.literal("unavailable"), reason: z.enum(why) }),
	]),
);
export type ThreadFolder = z.infer<typeof ThreadFolderSchema>;

export const ReadThreadFileSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ ...at, path: RepoPathSchema }),
);

export const ThreadFileSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("state", [
		z.object({
			state: z.literal("ok"),
			contents: z.string(),
			stamp: z.string().nullable(),
		}),
		z.object({ state: z.literal("same") }),
		z.object({
			state: z.literal("unavailable"),
			reason: z.enum([...why, "not-a-file", "binary", "too-large"]),
		}),
	]),
);
export type ThreadFile = z.infer<typeof ThreadFileSchema>;

export const SearchThreadFilesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string().uuid(), q: z.string().trim().min(1).max(200) }),
);

export const ThreadFilesFoundSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Best first. */
		files: z.array(z.object({ root: z.string(), path: z.string() })),
		/** Every match, those past THREAD_FILES_FOUND_MAX included. */
		total: z.number().int().nonnegative(),
	}),
);
export type ThreadFilesFound = z.infer<typeof ThreadFilesFoundSchema>;

/** Files the agent's own edits made or changed, for a folder with no git history to compare. */
export const ThreadFilesEditedSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		files: z.array(
			z.object({
				root: z.string(),
				path: z.string(),
				how: z.enum(["added", "modified"]),
			}),
		),
	}),
);
export type ThreadFilesEdited = z.infer<typeof ThreadFilesEditedSchema>;
