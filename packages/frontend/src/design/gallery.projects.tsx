// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectSettings, ProjectValues } from "@prismalens/contracts";
import { ProjectGone } from "@/components/projects/ProjectGone";
import { RepositoryList } from "@/components/projects/ProjectRepositories";
import {
	MemberSettingsRows,
	ProjectSettingsRows,
} from "@/components/projects/ProjectSettings";
import type { GallerySection } from "./gallery";

const noop = () => {};
const ID = "00000000-0000-4000-8000-0000000000a1";

const app: ProjectValues = {
	location: null,
	setup: { posix: "pnpm install", windows: "pnpm install" },
	teardown: {},
	copyIn: [],
	submodules: "skip",
	branchPrefix: "",
	workIn: "worktree",
};
const override = { branchPrefix: "feat", setup: {} };
const settings: ProjectSettings = {
	id: ID,
	revision: 3,
	override,
	app,
	effective: { ...app, ...override },
	defaultLocation: "/home/sam/.prismalens/worktrees",
	missing: false,
	members: [],
	grouped: false,
	lastRoots: null,
	partial: false,
	canEdit: true,
};

const member = (n: number, relative: string, missing = false) => ({
	id: `00000000-0000-4000-8000-00000000000${n}`,
	path: `/home/sam/code/northwind/${relative}`,
	relative,
	added: false,
	ignored: false,
	missing,
	destination: relative,
	override: {},
});

/** A project's page (1c.1): its settings over the app's, repositories and a gone folder. */
export const projectsGallery: GallerySection[] = [
	{
		id: "project-settings-rows",
		title: "Project settings: from the app, and overrides with Reset",
		render: () => (
			<div className="grid max-w-[42rem] gap-5">
				<ProjectSettingsRows data={settings} kind="repo" />
			</div>
		),
	},
	{
		id: "project-settings-read-only",
		title: "Project settings on a device that can't change them",
		render: () => (
			<div className="grid max-w-[42rem] gap-5">
				<ProjectSettingsRows
					data={{ ...settings, canEdit: false }}
					kind="remote"
				/>
			</div>
		),
	},
	{
		id: "project-repositories",
		title:
			"Repositories: equal names, own commands, one gone, one ignored, a scan cut short",
		render: () => (
			<div className="grid max-w-[42rem] gap-5">
				<RepositoryList
					partial
					settings={settings}
					edit={{
						add: async () => {},
						remove: noop,
						ignore: noop,
						locate: async () => {},
						pending: false,
						addError: null,
						locateError: () => null,
						error: null,
					}}
					members={[
						{ ...member(1, "shop/api"), override: { copyIn: [".env"] } },
						member(2, "billing/api"),
						member(3, "mobile", true),
						{ ...member(4, "vendor/fork"), ignored: true },
					]}
				/>
			</div>
		),
	},
	{
		id: "project-repository-commands",
		title: "One repository's own commands over the project's",
		render: () => (
			<div className="grid max-w-[42rem] gap-5">
				<MemberSettingsRows
					data={settings}
					member={{ ...member(1, "shop/api"), override: { copyIn: [".env"] } }}
				/>
			</div>
		),
	},
	{
		id: "project-gone",
		title: "A project whose folder is gone",
		render: () => (
			<div className="grid max-w-[42rem] gap-5">
				<ProjectGone
					id={ID}
					path="/home/sam/code/northwind"
					canLocate
					onRemove={noop}
				/>
			</div>
		),
	},
];
