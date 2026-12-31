// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Repository schemas
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";
import {
	PROJECT_SCRIPT_COMMAND_MAX,
	PROJECT_SCRIPT_NAME_MAX,
	PROJECT_SCRIPTS_MAX,
	SCRIPT_MOMENTS,
} from "./project-script-values.js";
import { ProjectSignSchema } from "./project-sign.js";
import { ScriptFolderSchema } from "./run-workspace.js";
import { runnableCommand } from "./terminal-values.js";

// =============================================================================
// REPOSITORY SCHEMAS
// =============================================================================

export const RepositorySourceKindSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["folder", "url"]),
);

const RunCredentialSourceSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["connection", "env", "machine", "none"]),
);

/** Which credential git uses for a repository (#673): pin, stored token, env token, the machine's git, public (#848). Never holds a secret. */
export const RunCredentialSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		source: RunCredentialSourceSchema,
		/** The `Code:` text: "machine git (gh, sumit)", "token A", "env GH_TOKEN", "public", "folder". */
		label: z.string(),
		/** The tooltip: the helper value, "ssh keys", the template id or the variable, plus "fp <8 hex>" for a token. */
		via: z.string(),
		connectionId: z.string().optional(),
		fingerprint: z.string().optional(),
		/** The environment variable an `env` credential came from. */
		envVar: z.string().optional(),
		/** Runs before #848 only: the machine's credential was refused and the one matching saved token was used. */
		fallback: z.literal(true).optional(),
		/** An unpinned credential got this refusal, so the next one in the order was used (#848). */
		fallbackFrom: z
			.object({
				source: RunCredentialSourceSchema,
				label: z.string(),
				code: z.string(),
			})
			.optional(),
	}),
);
export type RunCredential = z.infer<typeof RunCredentialSchema>;

export const GitCredentialCandidateSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		connectionId: z.string(),
		label: z.string(),
		fingerprint: z.string(),
	}),
);

/** A service row's credential: a run's, plus why the row cannot resolve by itself. */
export const GitCredentialDisplaySchema = /* @__PURE__ */ lazySchema(() =>
	RunCredentialSchema.extend({
		problem: z
			.object({
				code: z.enum([
					"ambiguous",
					"pinned-unusable",
					"probe-timeout",
					"legacy-link",
				]),
				message: z.string(),
				candidates: z.array(GitCredentialCandidateSchema).optional(),
			})
			.optional(),
	}),
);
export type GitCredentialDisplay = z.infer<typeof GitCredentialDisplaySchema>;

/** Where a project's logo came from (#1024 E), in the order they are tried. */
export const ICON_SOURCES = ["host", "repo", "owner", "monogram"] as const;
export const IconSourceSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(ICON_SOURCES),
);
export type IconSource = z.infer<typeof IconSourceSchema>;

/** Where a thread on a local repo works (#1024): the user's own checkout, or a new worktree. */
export const WORK_IN = ["checkout", "worktree"] as const;
export const WorkInSchema = /* @__PURE__ */ lazySchema(() => z.enum(WORK_IN));
export type WorkIn = z.infer<typeof WorkInSchema>;

/** Where a folder's new worktree starts: the default branch of its remote, fetched as it is made. */
export const WorktreeBaseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Null when it is the folder's own branch or commit. */
		remote: z.string().nullable(),
		branch: z.string().nullable(),
		/** Why it is not that branch as it is on the remote now; absent when it is. */
		fallback: z
			.enum([
				/** The repository has no remote. */
				"no_remote",
				/** Several remotes, and nothing says which one is meant. */
				"remote_unclear",
				/** The remote did not answer. */
				"remote_unreachable",
				/** The remote answered, but its branch could not be fetched. */
				"fetch_failed",
				/** The remote names no default branch with a commit. */
				"remote_has_no_default",
				/** A preview, which doesn't ask the remote. */
				"not_fetched",
			])
			.optional(),
	}),
);
export type WorktreeBase = z.infer<typeof WorktreeBaseSchema>;

/** What a new thread's copy starts from, in the thread panel's own words before Send (#1239). */
export const RunBaseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** `folder`: a plain folder, worked in place; `worktree`: a run copy. */
		workspace: z.enum(["worktree", "folder"]),
		/** Null on a detached HEAD or a plain folder. */
		branch: z.string().nullable(),
		/** The commit the copy starts at; empty for a plain folder or a mirror not yet fetched. */
		head: z.string(),
		/** Where a local git project's next worktree starts, as far as is known without asking its remote. */
		base: WorktreeBaseSchema.optional(),
		/** A local git project's other working trees, which a thread may work in instead. */
		worktrees: z
			.array(z.object({ path: z.string(), branch: z.string().nullable() }))
			.optional(),
		/** `git worktree list` failed, so `worktrees` is empty for now rather than known empty. */
		worktreesUnread: z.boolean().optional(),
		/** Where the project's next thread works when the composer picks nothing (#1024). */
		workIn: WorkInSchema.optional(),
	}),
);
export type RunBase = z.infer<typeof RunBaseSchema>;

/** What removing a project hides and stops; a hidden project comes back when its folder is added again. */
export const ProjectRemovalSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		threads: z.number().int().nonnegative(),
		running: z.number().int().nonnegative(),
		schedules: z.number().int().nonnegative(),
	}),
);
export type ProjectRemoval = z.infer<typeof ProjectRemovalSchema>;

export const RemoveProjectSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		/** Required when a thread is running: Remove stops it first. */
		stopRunning: z.boolean().optional(),
	}),
);

/** What stands behind a project or a repository on this computer, read from its folder's git files. */
export const PLACE_STATES = ["here", "gone", "away", "unknown"] as const;
export const ProjectPlaceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** `away`: the drive that holds it is not connected. `unknown`: it did not answer in time. */
		state: z.enum(PLACE_STATES),
		/** The branch checked out; null when detached, without git, or for a git URL. */
		branch: z.string().nullable(),
		/** Git without a first commit. */
		empty: z.boolean().optional(),
		/** `origin`, else the first remote, as `owner/repository` on its host; absent when never pushed. */
		remote: z
			.object({ host: z.string(), name: z.string(), url: z.string() })
			.optional(),
	}),
);
export type ProjectPlace = z.infer<typeof ProjectPlaceSchema>;

export const RepositorySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		/** Null for a folder or URL the operator typed; set when a VCS connection discovered it. */
		connectionId: z.string().uuid().nullable(),
		sourceKind: RepositorySourceKindSchema,
		fullName: z.string(),
		/** A git URL, or an absolute folder path when sourceKind is "folder". */
		url: z.string(),
		/** Where the project sits below its repository's top folder; null at the top. */
		subPath: z.string().nullable(),
		/** A folder with no git: threads run in it as it is (#1020). */
		plain: z.boolean(),
		/** Where the project's next thread works; null is a new worktree (#1024). */
		workIn: WorkInSchema.nullable().optional(),
		/** Its folder was not on disk when last looked for. */
		missing: z.boolean().optional(),
		description: z.string().nullable(),
		language: z.string().nullable(),
		defaultBranch: z.string(),
		isPrivate: z.boolean(),
		metadata: z.record(z.string(), z.unknown()).nullable(),
		syncBranch: z.string().nullable(),
		syncHead: z.string().nullable(),
		syncError: z.string().nullable(),
		syncedAt: DateStringSchema.nullable(),
		createdAt: DateStringSchema,
		updatedAt: DateStringSchema,
		/** The credential the next git call would use, worked out when the row is read (#673). */
		credential: GitCredentialDisplaySchema.optional(),
		/** The project's logo; absent means the monogram (#1024 E). */
		iconUrl: z.string().optional(),
		iconSource: IconSourceSchema.optional(),
		/** A GitHub repo's custom social preview, through the image proxy. */
		previewUrl: z.string().optional(),
		sign: ProjectSignSchema.optional(),
		place: ProjectPlaceSchema.optional(),
		/** How many repositories it opens as a set; absent for one repository or a plain folder. */
		repositories: z.number().int().optional(),
	}),
);

/** What a project is (#1020): a plain folder, a git repo on this computer, or a git URL. */
export const PROJECT_KINDS = ["folder", "repo", "remote"] as const;
export const ProjectKindSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(PROJECT_KINDS),
);
export type ProjectKind = z.infer<typeof ProjectKindSchema>;

export function projectKindOf(repo: {
	sourceKind: string;
	plain: boolean;
}): ProjectKind {
	if (repo.sourceKind !== "folder") return "remote";
	return repo.plain ? "folder" : "repo";
}

/** Folder listing for the Add project browser (#1020): folders only, never file names. */
export const FOLDER_LIST_MAX = 500;
export const FOLDER_READ_MS = 3000;

export const BrowseFoldersSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** An absolute folder; null lists the host's home. */
		path: z.string().trim().min(1).max(4096).nullable(),
	}),
);

export const FolderEntrySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string(),
		path: z.string(),
		hidden: z.boolean(),
		/** Holds a `.git`, so it adds as a Repo. */
		git: z.boolean(),
	}),
);
export type FolderEntry = z.infer<typeof FolderEntrySchema>;

export const FOLDER_ERRORS = [
	"denied",
	"missing",
	"timeout",
	"not-folder",
	"not-absolute",
	"link",
	"busy",
] as const;

export const BrowseFoldersResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("ok", [
		z.object({
			ok: z.literal(true),
			path: z.string(),
			parent: z.string().nullable(),
			git: z.boolean(),
			/** The repository around it, when that is a folder above. */
			root: z.string().optional(),
			/** Where the listed folder, or the repository around it, stands. */
			place: ProjectPlaceSchema.optional(),
			entries: z.array(FolderEntrySchema),
			/** More folders than FOLDER_LIST_MAX, or the read ran out of time part way. */
			truncated: z.boolean(),
		}),
		z.object({
			ok: z.literal(false),
			path: z.string(),
			error: z.enum(FOLDER_ERRORS),
		}),
	]),
);
export type BrowseFoldersResult = z.infer<typeof BrowseFoldersResultSchema>;

/** Whether this client may open the host's own folder dialog (#1216): the host's owner, with a dialog tool present. */
export const PickFolderAvailabilitySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ available: z.boolean() }),
);

export const PickFolderResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("status", [
		z.object({ status: z.literal("picked"), path: z.string() }),
		z.object({ status: z.literal("cancelled") }),
		z.object({ status: z.literal("unavailable") }),
	]),
);
export type PickFolderResult = z.infer<typeof PickFolderResultSchema>;

/** Relative to the repository root; the run joins it onto the snapshot, so it must stay inside. */
const SubPathSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.string()
		.trim()
		.min(1)
		.refine(
			(p) => !/^([\\/]|[A-Za-z]:)/.test(p) && !p.split(/[\\/]/).includes(".."),
			"Sub-path must be relative and must not contain '..'",
		),
);

/** A folder or git URL; save validates it, and it becomes a project (#1020). */
export const AddRepositorySourceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		source: z.string().trim().min(1),
		subPath: SubPathSchema.optional(),
	}),
);

/** Pin a saved token to a repository, or null for Auto. */
export const SetRepositoryCredentialSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		connectionId: z.string().uuid().nullable(),
	}),
);

/** A script the project stores (#1176): run by a person's press, and by itself at its moments. */
export const ProjectScriptInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string().trim().min(1).max(PROJECT_SCRIPT_NAME_MAX),
		command: z
			.string()
			.min(1)
			.max(PROJECT_SCRIPT_COMMAND_MAX)
			.refine(runnableCommand, "One line, with no control characters"),
		/** On Windows in place of `command`. */
		windows: z
			.string()
			.max(PROJECT_SCRIPT_COMMAND_MAX)
			.refine(runnableCommand, "One line, with no control characters")
			.optional(),
		folder: ScriptFolderSchema.optional(),
		moments: z.array(z.enum(SCRIPT_MOMENTS)).max(8).optional(),
	}),
);
export type ProjectScriptInput = z.infer<typeof ProjectScriptInputSchema>;
export const AddProjectScriptSchema = /* @__PURE__ */ lazySchema(() =>
	ProjectScriptInputSchema.extend({ id: z.string().uuid() }),
);
/** A stored script, or the saved Setup or Teardown command that is listed as one. */
const ScriptIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.union([z.string().uuid(), z.enum(["setup", "teardown"])]),
);
export const UpdateProjectScriptSchema = /* @__PURE__ */ lazySchema(() =>
	ProjectScriptInputSchema.extend({
		id: z.string().uuid(),
		scriptId: ScriptIdSchema,
		/** Its new place among the project's own scripts, from 0; those at one moment run in this order. */
		to: z.number().int().min(0).max(PROJECT_SCRIPTS_MAX).optional(),
	}),
);
export const RemoveProjectScriptSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string().uuid(), scriptId: ScriptIdSchema }),
);

// =============================================================================
// TYPE EXPORTS
// =============================================================================

export type Repository = z.infer<typeof RepositorySchema>;
export type RepositorySourceKind = z.infer<typeof RepositorySourceKindSchema>;
export type AddRepositorySourceInput = z.infer<
	typeof AddRepositorySourceSchema
>;
export type SetRepositoryCredentialInput = z.infer<
	typeof SetRepositoryCredentialSchema
>;
