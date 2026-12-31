// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a thread's right panel shows (#1024, surface D): one payload per kind of
 * thread, the typed targets prose links open, project scripts and editors.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { EDITOR_IDS, FOLDER_APP_IDS } from "./folder-app-values.js";
import { GitStateSchema } from "./git-state.js";
import { SCRIPT_MOMENTS } from "./project-script-values.js";
import { PullRequestSchema } from "./pull-request.js";
import { ScriptFolderSchema } from "./run-workspace.js";
import { RecurrenceSchema } from "./schedule.js";
import { RESOLVE_LINKS_MAX } from "./thread-context-values.js";
import {
	AgentPlanSchema,
	HelperPlaceSchema,
	RunUsageSchema,
	SessionOpeningSchema,
} from "./thread-run.js";
import { UsageTokensSchema } from "./usage.js";

export const ProjectScriptSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** npm | pnpm | yarn | bun for package.json, make or just; `custom` for one the project stores (#1176). */
		runner: z.enum(["npm", "pnpm", "yarn", "bun", "make", "just", "custom"]),
		/** A stored script's id; detected ones have none. */
		id: z.string().optional(),
		name: z.string(),
		/** What runs, e.g. `pnpm run test`; `windows` in its place there when it is set. */
		command: z.string(),
		windows: z.string().optional(),
		/** Absent: the project's own folder, and every worktree at a moment. */
		folder: ScriptFolderSchema.optional(),
		/** Absent or empty: only a person's press runs it. */
		moments: z.array(z.enum(SCRIPT_MOMENTS)).optional(),
		/** The line for the computer PrismaLens runs on. */
		line: z.string().optional(),
		/** A Setup or Cleanup command that comes from the app's Runs settings. */
		inherited: z.boolean().optional(),
	}),
);
export type ProjectScript = z.infer<typeof ProjectScriptSchema>;
export const ProjectScriptsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		scripts: z.array(ProjectScriptSchema),
	}),
);

const ContextRepoSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string(),
		branch: z.string().nullable(),
		head: z.string(),
		/** Live changes against `head`; null when they could not be read. */
		additions: z.number().int().nonnegative().nullable(),
		deletions: z.number().int().nonnegative().nullable(),
		/** Commits ahead of and behind the branch's upstream; null with no upstream or unread. */
		ahead: z.number().int().nonnegative().nullable().optional(),
		behind: z.number().int().nonnegative().nullable().optional(),
		/** The worktree's live commit, and whether it is on no branch (#1176 F2). */
		tip: z.string().optional(),
		detached: z.boolean().optional(),
		/** The branch a detached run copy was cut from. */
		from: z.string().optional(),
		/** A worktree of the user's folder whose one push URL is the project's remote. */
		pushable: z.boolean().optional(),
		dirty: z.boolean().optional(),
		/** Its folder is no longer on disk: only what was recorded is known. */
		missing: z.boolean().optional(),
		gitRepo: z.string().optional(),
		gitHost: z
			.enum(["github", "gitlab", "bitbucket", "other"])
			.nullable()
			.optional(),
	}),
);

export const ThreadLineageRunSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		harness: z.string().nullable(),
		model: z.string().nullable(),
		status: z.string(),
		/** answered | stopped | error for a follow-up, else the run's own end. */
		outcome: z.string().nullable(),
		at: z.string(),
	}),
);

const ContextBaseShape = {
	threadId: z.string(),
	title: z.string().nullable(),
	machine: z.object({
		hostName: z.string(),
		os: z.enum(["windows", "macos", "linux", "other"]),
		/** The viewer is the computer PrismaLens runs on: host-only actions show. */
		isHost: z.boolean(),
		/** The viewer is the owner, whose picks save as settings. */
		isOwner: z.boolean().optional(),
	}),
	agent: z.object({
		harness: z.string().nullable(),
		model: z.string().nullable(),
		effort: z.string().nullable(),
	}),
	workspace: z
		.object({
			layout: z.enum(["unmapped", "single", "multi", "folder", "in_place"]),
			cwd: z.string(),
			repos: z.array(ContextRepoSchema),
			/** A kept worktree of this thread's own the panel may discard; never the user's checkout. */
			kept: z.array(z.object({ dir: z.string() })),
			/** The branch a detached worktree would take: the run's own name (#1176 F2). */
			suggestedBranch: z.string().optional(),
		})
		.nullable(),
	/** A git state the worktree is stuck in; null when clean or unread (#1101 bar 15.1). */
	git: GitStateSchema.nullable().optional(),
	lineage: z.array(ThreadLineageRunSchema),
	plan: AgentPlanSchema.nullable(),
	/** Every kind may find one in the agent's text; a project also finds one from its branch. */
	pullRequests: z.array(PullRequestSchema),
	/** What the thread used, from stored usage (#1176 D10). */
	usage: z
		.object({
			context: RunUsageSchema.nullable(),
			turns: z.number().int().nonnegative(),
			tokens: UsageTokensSchema,
			costs: z
				.array(
					z.object({
						amount: z.number().nonnegative(),
						currency: z.string().min(1),
					}),
				)
				.max(10),
			unpricedTurns: z.number().int().nonnegative(),
		})
		.optional(),
	/** The newest session opening; null when none was recorded (#1176 D11). */
	session: SessionOpeningSchema.nullable().optional(),
	/** PRs whose branch this thread's workspace is on, so it may be asked to fix them (#1176 D5). */
	ownPrIds: z.array(z.string()).optional(),
};

export const ThreadContextSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("project"),
			...ContextBaseShape,
			project: z.object({ id: z.string(), name: z.string() }),
			scripts: z.array(ProjectScriptSchema),
		}),
		z.object({
			kind: z.literal("schedule"),
			...ContextBaseShape,
			schedule: z.object({
				id: z.string(),
				name: z.string(),
				recurrence: RecurrenceSchema.nullable(),
				nextRunAt: z.string().nullable(),
				lastRuns: z
					.array(
						z.object({
							id: z.string(),
							status: z.string(),
							at: z.string(),
						}),
					)
					.max(5),
			}),
		}),
		z.object({
			kind: z.literal("none"),
			...ContextBaseShape,
			helperPlace: HelperPlaceSchema.nullable(),
		}),
	]),
);
export type ThreadContext = z.infer<typeof ThreadContextSchema>;
export type ThreadContextKind = ThreadContext["kind"];

/** What a prose link opens (#1024 decision 4); only targets that exist come back. */
export const LinkTargetSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("type", [
		z.object({
			type: z.literal("file"),
			repo: z.string(),
			/** The commit the run recorded; empty for a folder run, whose file is the live one. */
			sha: z.string(),
			path: z.string(),
			line: z.number().int().positive().optional(),
			end: z.number().int().positive().optional(),
		}),
		z.object({ type: z.literal("diff"), path: z.string() }),
		z.object({ type: z.literal("url"), href: z.string().url() }),
		z.object({
			type: z.literal("pull_request"),
			pullRequest: PullRequestSchema,
		}),
		z.object({
			type: z.literal("thread"),
			id: z.string(),
			/** Threads have no number yet; `#` and links find them by id. */
			number: z.number().int().nullable(),
			title: z.string().nullable(),
			state: z.string(),
		}),
		z.object({
			type: z.literal("artifact"),
			id: z.string(),
			title: z.string(),
			/** The publishing event's `branch:seq`: ids like `a1` repeat across runs. */
			key: z.string().max(300).optional(),
		}),
		/** Reserved for in-session sub-agents (surface B). */
		z.object({
			type: z.literal("subagent"),
			sessionId: z.string(),
			title: z.string(),
		}),
	]),
);
export type LinkTarget = z.infer<typeof LinkTargetSchema>;

export const LINK_CANDIDATE_KINDS = [
	"path",
	"url",
	"thread",
	"artifact",
	"subagent",
] as const;
export const LinkCandidateSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		kind: z.enum(LINK_CANDIDATE_KINDS),
		/** The text as the agent wrote it: `src/a.ts:12-20`, a URL, `#42`, a thread id, an artifact title. */
		text: z.string().min(1).max(2000),
	}),
);
export type LinkCandidate = z.infer<typeof LinkCandidateSchema>;

export const ResolveLinksSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		candidates: z.array(LinkCandidateSchema).max(RESOLVE_LINKS_MAX),
	}),
);
export const ResolvedLinksSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Same order as the candidates; null where nothing exists to open. */
		targets: z.array(LinkTargetSchema.nullable()),
	}),
);
export type ResolvedLinks = z.infer<typeof ResolvedLinksSchema>;

export const EditorIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(EDITOR_IDS),
);
export const FolderAppIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(FOLDER_APP_IDS),
);
/** An editor or a terminal found on this computer. */
export const EditorSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: FolderAppIdSchema,
		label: z.string(),
		kind: z.enum(["editor", "terminal"]),
		/** The executable found. */
		command: z.string(),
	}),
);
export type Editor = z.infer<typeof EditorSchema>;
export const EditorsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ editors: z.array(EditorSchema) }),
);

export const OpenInEditorSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The run whose workspace holds the file. */
		id: z.string().uuid(),
		/** Relative to `root`, or to the workspace's cwd without one; absent opens that folder. */
		path: z.string().max(1000).optional(),
		/** A folder `threadFolders` names. */
		root: z.string().min(1).optional(),
		line: z.number().int().positive().optional(),
		/** Absent uses Settings → "Open files in". */
		editor: z.union([FolderAppIdSchema, z.literal("system")]).optional(),
	}),
);
export const OpenInEditorResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		opened: z.boolean(),
		editor: z.union([FolderAppIdSchema, z.literal("system")]),
	}),
);

/** Settings rows: Sources → "Follow pull requests", General → "Open files in". */
export const ThreadContextSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		prStatus: z.boolean(),
		prDraft: z.boolean().optional(),
		prSettle: z.boolean().optional(),
		prLinks: z.enum(["panel", "browser"]).optional(),
		prProjects: z
			.record(
				z.string(),
				z.object({
					prDraft: z.boolean().optional(),
					prSettle: z.boolean().optional(),
				}),
			)
			.optional(),
		editor: z.union([EditorIdSchema, z.literal("system")]),
		/** Settings → Pull requests → "Re-run checks from PrismaLens" (#1176 D9). */
		rerunChecks: z.boolean().default(false),
	}),
);
export type ThreadContextSettings = z.infer<typeof ThreadContextSettingsSchema>;
export const DEFAULT_THREAD_CONTEXT_SETTINGS: ThreadContextSettings = {
	prStatus: true,
	prDraft: false,
	prSettle: true,
	prLinks: "panel",
	prProjects: {},
	editor: "system",
	rerunChecks: false,
};
