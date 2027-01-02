// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Run workspaces (#925): where a local run's checkout lives, how it is made, and
 * what happens to it after the run. Global settings, overridden per service field by field.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { isSavedCommand } from "./project-script-values.js";
import { SCRIPT_RUN_STATUSES } from "./script-run-values.js";

export const RetentionSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("remove-unless-changed") }),
		z.object({ kind: z.literal("always-remove") }),
		z.object({
			kind: z.literal("keep-days"),
			days: z.number().int().min(1).max(365),
		}),
		z.object({ kind: z.literal("keep-until-resolved") }),
	]),
);
export type Retention = z.infer<typeof RetentionSchema>;

const Command = /* @__PURE__ */ lazySchema(() => z.string().max(4000));
export const OsCommandsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		posix: Command.optional(),
		windows: Command.optional(),
	}),
);
export type OsCommands = z.infer<typeof OsCommandsSchema>;

/** Inside the repository, so nothing it names can be outside its worktree. */
export const InsidePathSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.string()
		.trim()
		.min(1)
		.max(500)
		.refine(
			(p) =>
				!/^([\\/]|[A-Za-z]:)/.test(p) &&
				!p.split(/[\\/]/).some((s) => s === ".." || s === "." || s === ".git"),
			"A path inside the repository, without '..' or .git",
		),
);

/** Only what git accepts in any position, so a prefix and a slug always make a valid branch. Empty uses `pl`. */
export const BranchPrefixSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.string()
		.trim()
		.max(60)
		.transform((p) => p.replace(/^\/+|\/+$/g, ""))
		.refine(
			(p) =>
				!p ||
				p
					.split("/")
					.every(
						(s) =>
							/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s) &&
							!/\.\.|\.$|\.lock$/i.test(s),
					),
			"Letters, numbers, dots, dashes and slashes, as git allows in a branch name",
		),
);

const LocationSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.string()
		.trim()
		.max(1000)
		.refine(
			(p) => /^([\\/]|[A-Za-z]:[\\/]|~[\\/]?)/.test(p),
			"An absolute folder path",
		),
);

export const RunWorkspaceSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Of a local folder, or of the one copy a git URL is cloned into. */
		method: z.enum(["worktree", "clone"]),
		/** Null: `<app data>/worktrees`. */
		location: LocationSchema.nullable(),
		retention: RetentionSchema,
		setup: OsCommandsSchema,
		teardown: OsCommandsSchema,
		copyIn: z.array(InsidePathSchema).max(50),
		submodules: z.enum(["skip", "top-level", "recursive"]),
		branch: z.enum(["detached", "named"]),
		/** What a branch PrismaLens names starts with; empty is `pl`. */
		branchPrefix: BranchPrefixSchema,
	}),
);
export type RunWorkspaceSettings = z.infer<typeof RunWorkspaceSettingsSchema>;

export const DEFAULT_RUN_WORKSPACE_SETTINGS: RunWorkspaceSettings = {
	method: "worktree",
	location: null,
	retention: { kind: "keep-until-resolved" },
	setup: {},
	teardown: {},
	copyIn: [],
	submodules: "skip",
	branch: "detached",
	branchPrefix: "",
};

/** Where a project's script runs. */
export const ScriptFolderSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** One repository of the project; absent is the project's own folder. */
		memberId: z.string().uuid().optional(),
		/** Below it, with `/`. */
		path: InsidePathSchema.optional(),
	}),
);
export type ScriptFolder = z.infer<typeof ScriptFolderSchema>;

const MomentScriptSchema = /* @__PURE__ */ lazySchema(() =>
	OsCommandsSchema.extend({
		name: z.string(),
		/** Below the worktree; absent is the worktree itself. */
		in: InsidePathSchema.optional(),
	}),
);
/** The project's scripts for one checkout, in the order they run, after its setup or teardown command. */
export const MomentScriptsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		"worktree-made": z.array(MomentScriptSchema),
		"worktree-removed": z.array(MomentScriptSchema),
		/** The saved commands that could not be read: nothing runs for them, and the thread says so. */
		unread: z.array(z.enum(["setup", "teardown"])).optional(),
	}),
);
export type MomentScripts = z.infer<typeof MomentScriptsSchema>;

/**
 * Stored values, each read alone: one that can't be read is named and left out, so it falls back.
 * A command stays as an empty one instead, so no other command takes its place.
 */
export function readEach<S extends z.ZodRawShape>(
	shape: S,
	stored: unknown,
): { values: z.infer<z.ZodObject<S>>; unreadable: (keyof S & string)[] } {
	const all =
		stored && typeof stored === "object" && !Array.isArray(stored)
			? (stored as Record<string, unknown>)
			: null;
	const values: Record<string, unknown> = {};
	const unreadable: string[] = [];
	for (const [key, schema] of Object.entries(shape)) {
		if (all && all[key] === undefined) continue;
		const read = all ? z.safeParse(schema, all[key]) : null;
		if (read?.success) values[key] = read.data;
		else {
			unreadable.push(key);
			if (isSavedCommand(key)) values[key] = {};
		}
	}
	return { values: values as z.infer<z.ZodObject<S>>, unreadable };
}

const OverrideShape = /* @__PURE__ */ lazySchema(() =>
	RunWorkspaceSettingsSchema.partial().extend({
		scripts: MomentScriptsSchema.optional(),
	}),
);
export type RunWorkspaceOverride = z.infer<typeof OverrideShape>;

/** A project's own fields as they were saved, each read alone; an absent one reads "From global settings". */
export const RunWorkspaceOverrideSchema = /* @__PURE__ */ lazySchema(() =>
	z.unknown().transform((stored): RunWorkspaceOverride => {
		const { values, unreadable } = readEach(OverrideShape.shape, stored);
		// An unreadable list may have named a command left empty here; one that still reads, runs.
		const commands = (["setup", "teardown"] as const).filter(
			(id) =>
				unreadable.includes(id) ||
				(unreadable.includes("scripts") &&
					values[id] &&
					!values[id].posix &&
					!values[id].windows),
		);
		if (!commands.length) return values;
		const { unread = [], ...scripts } = values.scripts ?? {
			"worktree-made": [],
			"worktree-removed": [],
		};
		return {
			...values,
			scripts: { ...scripts, unread: [...new Set([...unread, ...commands])] },
		};
	}),
);

export const RUN_WORKSPACE_FIELDS = Object.keys(
	RunWorkspaceSettingsSchema.shape,
) as (keyof RunWorkspaceSettings)[];

export const RunWorkspaceGlobalSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		settings: RunWorkspaceSettingsSchema,
		/** `<app data>/worktrees`, what a null location means. */
		defaultLocation: z.string(),
		/** Where a git URL is cloned once (global only: one copy serves every service). */
		copies: z.object({
			location: LocationSchema.nullable(),
			/** `<app data>/repos`, what a null location means. */
			defaultLocation: z.string(),
			/** Folders named before that still hold a copy a workspace uses. */
			previous: z.array(z.string()),
		}),
		/** Only the host's own session edits these: they run commands on this computer. */
		canEdit: z.boolean(),
	}),
);
export type RunWorkspaceGlobal = z.infer<typeof RunWorkspaceGlobalSchema>;

export const UpdateRunWorkspaceCopiesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		location: LocationSchema.nullable(),
	}),
);

export const HookResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The script it was; absent for the saved setup or teardown command. */
		name: z.string().optional(),
		status: z.enum(SCRIPT_RUN_STATUSES),
		exitCode: z.number().nullable(),
		output: z.string(),
	}),
);

export const WorkspaceRemovalSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		runId: z.string().nullable(),
		dir: z.string(),
		removed: z.boolean(),
		reason: z.string(),
		/** What keeps it, in words, when the reason alone does not say. */
		detail: z.string().optional(),
		at: z.string(),
		/** The first command that did not end well, or the last one. */
		teardown: HookResultSchema.nullable(),
		/** The branch a removed folder was on; null is none, absent is not known. */
		branch: z.string().nullable().optional(),
	}),
);
export type WorkspaceRemoval = z.infer<typeof WorkspaceRemovalSchema>;

export const WorkspaceRemovalsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		removals: z.array(WorkspaceRemovalSchema),
	}),
);

export const KeptWorkspaceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		dir: z.string(),
		method: z.enum(["worktree", "clone"]),
		keptAt: z.string(),
		/** Why it is still here: "changed", "keep-days", "keep-until-resolved", ... */
		reason: z.string(),
		/** What keeps it, in words, when the reason alone does not say. */
		detail: z.string().optional(),
	}),
);
export type KeptWorkspace = z.infer<typeof KeptWorkspaceSchema>;

/** A run's workspace with what it holds on disk, for Free space (#1101 git.worktree-disk). */
export const DiskWorkspaceSchema = /* @__PURE__ */ lazySchema(() =>
	KeptWorkspaceSchema.extend({
		runId: z.string(),
		/** The thread it belongs to; null once that thread is gone. */
		title: z.string().nullable(),
		/** Its size; null when it could not be read. */
		bytes: z.number().int().nonnegative().nullable(),
		/** Its run still works in it, so it can't be removed now. */
		live: z.boolean(),
	}),
);
export type DiskWorkspace = z.infer<typeof DiskWorkspaceSchema>;

export const RunWorkspaceDiskSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Largest first. */
		workspaces: z.array(DiskWorkspaceSchema),
		/** Free space on the disk that holds the default workspace folder; null when unknown. */
		freeBytes: z.number().nonnegative().nullable(),
		canEdit: z.boolean(),
	}),
);
export type RunWorkspaceDisk = z.infer<typeof RunWorkspaceDiskSchema>;

export const RunWorkspacesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		workspaces: z.array(KeptWorkspaceSchema),
		canEdit: z.boolean(),
	}),
);

export const RunWorkspaceTargetSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		runId: z.string().uuid(),
		dir: z.string(),
	}),
);

export const RemoveWorkspaceResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		removed: z.boolean(),
		reason: z.string(),
		/** What keeps it, in words, when the reason alone does not say. */
		detail: z.string().optional(),
	}),
);

/** Field by field: the service's own value wins, else the global one (#925). */
export function resolveRunWorkspaceSettings(
	global: RunWorkspaceSettings,
	override: RunWorkspaceOverride = {},
): {
	effective: RunWorkspaceSettings & { scripts?: MomentScripts };
	inherited: (keyof RunWorkspaceSettings)[];
} {
	const effective = {
		...global,
		...(override.scripts ? { scripts: override.scripts } : {}),
	};
	const inherited: (keyof RunWorkspaceSettings)[] = [];
	for (const key of RUN_WORKSPACE_FIELDS) {
		const own = override[key];
		if (own === undefined) inherited.push(key);
		else (effective as Record<string, unknown>)[key] = own;
	}
	return { effective, inherited };
}
