// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A project's own settings and the repositories in its folder. An absent value follows the app's. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { SignChoiceSchema } from "./project-sign.js";
import { ProjectPlaceSchema, WorkInSchema } from "./repository.js";
import { RunWorkspaceSettingsSchema } from "./run-workspace.js";
import { FolderAppIdSchema } from "./thread-context.js";

export const ProjectValuesSchema = /* @__PURE__ */ lazySchema(() =>
	RunWorkspaceSettingsSchema.pick({
		location: true,
		setup: true,
		teardown: true,
		copyIn: true,
		submodules: true,
		branchPrefix: true,
	}).extend({ workIn: WorkInSchema }),
);
export type ProjectValues = z.infer<typeof ProjectValuesSchema>;
export type ProjectSettingKey = keyof ProjectValues;

/** Sparse: an empty value is the project's own choice, an absent one is the app's. */
export const ProjectOverrideSchema = /* @__PURE__ */ lazySchema(() =>
	ProjectValuesSchema.partial(),
);
export type ProjectOverride = z.infer<typeof ProjectOverrideSchema>;

/** The exceptions one repository of a project may have. */
export const MemberOverrideSchema = /* @__PURE__ */ lazySchema(() =>
	ProjectValuesSchema.pick({
		setup: true,
		teardown: true,
		copyIn: true,
	}).partial(),
);
export type MemberOverride = z.infer<typeof MemberOverrideSchema>;

/** Each value alone: the repository's, else the project's, else the app's. */
export function resolveProjectValues(
	app: ProjectValues,
	project: ProjectOverride = {},
	member: MemberOverride = {},
): ProjectValues {
	const own = (o: object) =>
		Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
	return { ...app, ...own(project), ...own(member) };
}

export const ProjectMemberSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		path: z.string(),
		/** Below the project's folder, with `/`; empty is the folder itself, null is outside it. */
		relative: z.string().nullable(),
		/** Added by a person, so a scan never offers it again once removed. */
		added: z.boolean(),
		ignored: z.boolean(),
		missing: z.boolean(),
		/** Where its worktree goes inside a thread's folder; fixed once chosen. */
		destination: z.string(),
		override: MemberOverrideSchema,
		/** Its saved values that can't be read; absent when all can. */
		unreadable: z.array(MemberOverrideSchema.keyof()).optional(),
		place: ProjectPlaceSchema.optional(),
	}),
);
export type ProjectMember = z.infer<typeof ProjectMemberSchema>;

export const ProjectSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		/** Sent back with a change; a stale one is refused, so two editors never overwrite each other. */
		revision: z.number().int(),
		override: ProjectOverrideSchema,
		/** The saved values that can't be read, each kept as it was saved; absent when all can. */
		unreadable: z.array(ProjectValuesSchema.keyof()).optional(),
		/** The names of saved scripts that can't be read, each once; absent when all can. */
		unreadableScripts: z.array(z.string()).optional(),
		/** The app's own values now: what Reset goes back to. */
		app: ProjectValuesSchema,
		effective: ProjectValuesSchema,
		/** What a null worktree folder means. */
		defaultLocation: z.string(),
		/** The project's folder was not on disk when last looked for. */
		missing: z.boolean(),
		members: z.array(ProjectMemberSchema),
		/** It opens repositories as a set: one besides its own folder. Absent, like `lastRoots`, while choosing them is off. */
		grouped: z.boolean().optional(),
		/** The repositories the person's last thread here opened, in order; null before the first. */
		lastRoots: z.array(z.string()).nullable().optional(),
		/** This scan could not read every folder, so the list may be short. */
		partial: z.boolean(),
		/** Only the owner: setup and teardown run commands on this computer. */
		canEdit: z.boolean(),
	}),
);
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

const id = { id: z.string().uuid() };
const member = { memberId: z.string().uuid() };

export const UpdateProjectSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		...id,
		revision: z.number().int(),
		set: ProjectOverrideSchema.optional(),
		/** Values that follow the app again. */
		reset: z.array(ProjectValuesSchema.keyof()).max(10).optional(),
	}),
);
export type UpdateProjectSettingsInput = z.infer<
	typeof UpdateProjectSettingsSchema
>;

export const UpdateProjectMemberSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		...id,
		...member,
		revision: z.number().int(),
		ignored: z.boolean().optional(),
		set: MemberOverrideSchema.optional(),
		/** Values that follow the project again. */
		reset: z.array(MemberOverrideSchema.keyof()).max(10).optional(),
	}),
);
export type UpdateProjectMemberInput = z.infer<
	typeof UpdateProjectMemberSchema
>;

const FolderSchema = z.string().trim().min(1).max(4096);

export const AddProjectMemberSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ ...id, path: FolderSchema }),
);
export const ProjectMemberParamSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ ...id, ...member }),
);

export const RemoveProjectMemberSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ ...id, ...member, revision: z.number().int() }),
);

/** A repository's local branches, to pick where a new thread's worktree starts. */
export const MemberBranchesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** What its checkout has now; null when detached. */
		current: z.string().nullable(),
		branches: z.array(z.string()),
		/** Uncommitted work in its checkout now, which My checkout starts from. */
		changes: z.object({
			staged: z.number().int(),
			unstaged: z.number().int(),
			untracked: z.number().int(),
		}),
	}),
);
export type MemberBranches = z.infer<typeof MemberBranchesSchema>;

export const LocateProjectSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		...id,
		/** One repository of the project; absent locates the project's own folder. */
		memberId: z.string().uuid().optional(),
		path: FolderSchema,
	}),
);

export const RenameProjectSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ ...id, name: z.string().trim().min(1).max(200) }),
);

export const SetProjectSignSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ ...id, sign: SignChoiceSchema }),
);

/** One of the project's folders, its own without `memberId`; without `editor`, in the saved default. */
export const OpenProjectFolderSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		...id,
		memberId: z.string().min(1).max(200).optional(),
		editor: z.union([FolderAppIdSchema, z.literal("system")]).optional(),
	}),
);
export type OpenProjectFolder = z.infer<typeof OpenProjectFolderSchema>;
