// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectActivity,
	ProjectMember,
	ProjectSettings,
	ProjectValues,
	Repository,
} from "@prismalens/wire";
import { type Found, FoundCard } from "@/components/projects/FoundCard";
import { FolderList } from "@/components/projects/ProjectFolders";
import { ProjectRow } from "@/components/projects/ProjectList";
import { ScriptList } from "@/components/projects/ProjectScripts";
import {
	MemberSettingsRows,
	ProjectSettingsRows,
} from "@/components/projects/ProjectSettings";
import { Button } from "@/components/ui/button";
import type { StoredScript } from "@/lib/script-moments";
import type { GallerySection } from "./gallery";

const noop = () => {};
const HOME = "/home/sam/code";
const idOf = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = idOf(161);
const github = (name: string) => ({
	host: "github.com",
	name,
	url: `https://github.com/${name}`,
});

const project = (n: number, p: Partial<Repository>): Repository => ({
	id: idOf(n),
	connectionId: null,
	sourceKind: "folder",
	fullName: "storefront",
	url: `${HOME}/${p.fullName ?? "storefront"}`,
	subPath: null,
	plain: false,
	description: null,
	language: null,
	defaultBranch: "main",
	isPrivate: false,
	metadata: null,
	syncBranch: null,
	syncHead: null,
	syncError: null,
	syncedAt: null,
	createdAt: "2026-01-05T09:00:00.000Z",
	updatedAt: "2026-01-05T09:00:00.000Z",
	sign: { kind: "letter", tone: n % 8 },
	place: { state: "here", branch: "main" },
	...p,
});
const active = (
	n: number,
	a: Partial<ProjectActivity> = {},
): ProjectActivity => ({
	repositoryId: idOf(n),
	lastUsedAt: "2026-01-05T09:00:00.000Z",
	waits: 0,
	works: 0,
	pulls: [],
	pullCount: 0,
	...a,
});
const pull = (number: number, tone: ProjectActivity["pulls"][number]["tone"]) =>
	({
		url: `https://github.com/northwind/storefront/pull/${number}`,
		number,
		title: "Keep the cart after signing in",
		tone,
	}) as const;

const ROWS: [Repository, ProjectActivity?][] = [
	[
		project(1, {
			place: {
				state: "here",
				branch: "main",
				remote: github("northwind/storefront"),
			},
		}),
		active(1, {
			waits: 1,
			works: 2,
			pulls: [pull(41, "open"), pull(38, "open")],
			pullCount: 2,
		}),
	],
	[
		project(2, { fullName: "platform", repositories: 4 }),
		active(2, { works: 1, pulls: [pull(12, "open")], pullCount: 1 }),
	],
	[
		project(3, {
			fullName: "notes",
			plain: true,
			sign: { kind: "emoji", tone: 3, emoji: "📓" },
		}),
		active(3),
	],
	[
		project(4, {
			fullName: "northwind/warehouse",
			sourceKind: "url",
			url: "https://github.com/northwind/warehouse",
			sign: { kind: "icon", tone: 4, icon: "database" },
			place: {
				state: "here",
				branch: null,
				remote: github("northwind/warehouse"),
			},
		}),
	],
	[
		project(5, {
			fullName: "field-reports",
			place: { state: "gone", branch: null },
		}),
	],
	[
		project(6, {
			fullName: "archive",
			url: "/media/backup/archive",
			place: { state: "away", branch: null },
		}),
	],
];

const app: ProjectValues = {
	location: null,
	setup: { posix: "pnpm install", windows: "pnpm install" },
	teardown: {},
	copyIn: [],
	submodules: "skip",
	branchPrefix: "",
	workIn: "worktree",
};
const override = { branchPrefix: "feat", copyIn: [".env"] };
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
const member = (
	n: number,
	relative: string,
	m: Partial<ProjectMember> = {},
): ProjectMember => ({
	id: idOf(n),
	path: `${HOME}/northwind/${relative}`,
	relative,
	added: false,
	ignored: false,
	missing: false,
	destination: relative,
	override: {},
	place: {
		state: "here",
		branch: "main",
		remote: github(`northwind/${relative.replace("/", "-")}`),
	},
	...m,
});
const edit = {
	add: async () => {},
	remove: noop,
	ignore: noop,
	pending: false,
	addError: null,
	error: null,
};
const northwind = project(161, { fullName: "northwind" });
const lane = "grid max-w-[42rem] gap-5";

const FOUND: Found[] = [
	{
		is: "repo",
		source: `${HOME}/storefront`,
		name: "storefront",
		adds: true,
		host: "github.com",
		repository: "northwind/storefront",
		branch: "main",
	},
	{
		is: "several",
		source: `${HOME}/platform`,
		name: "platform",
		adds: true,
		repositories: 4,
	},
	{ is: "plain", source: `${HOME}/notes`, name: "notes", adds: true },
	{
		is: "inside",
		source: `${HOME}/storefront/apps/web`,
		name: "web",
		adds: true,
		host: "github.com",
		repository: "northwind/storefront",
	},
	{
		is: "repo",
		source: `${HOME}/billing`,
		name: "billing",
		adds: false,
		already: ID,
	},
	{ is: "looking", source: `${HOME}/shop`, name: "shop", adds: false },
	{ is: "missing", source: `${HOME}/shpo`, name: "shpo", adds: false },
	{ is: "denied", source: "/root", name: "root", adds: false },
];

const script = (
	id: string,
	name: string,
	command: string,
	s: Partial<StoredScript> = {},
): StoredScript => ({
	id,
	name,
	command,
	line: command,
	runner: "custom",
	...s,
});
const SCRIPTS = [
	script("setup", "Setup", "pnpm install", {
		moments: ["worktree-made"],
		inherited: true,
	}),
	script(idOf(301), "Seed the database", "pnpm db:seed --size small", {
		moments: ["worktree-made"],
		folder: { memberId: idOf(1), path: "packages/db" },
	}),
	script(idOf(302), "Everything", "pnpm typecheck && pnpm test"),
	script(
		idOf(303),
		"Stop the containers this worktree started and drop its database",
		"docker compose --profile everything down --volumes --remove-orphans --timeout 30",
		{ moments: ["worktree-made", "worktree-removed"] },
	),
];

/** Projects (#1020): the list, a project's folders and settings, and what Add found. */
export const projectsGallery: GallerySection[] = [
	{
		id: "project-rows",
		title:
			"Projects: waiting, working, several repositories, no git, a git URL, gone, drive away",
		render: () => (
			<ul className="grid max-w-[42rem] gap-0.5">
				{ROWS.map(([p, activity]) => (
					<li key={p.id} className="min-w-0">
						<ProjectRow
							p={p}
							shown={p.fullName.split("/").pop() ?? p.fullName}
							activity={activity}
						/>
					</li>
				))}
			</ul>
		),
	},
	{
		id: "project-folders",
		title:
			"Folders: equal names, no commits, never pushed, one gone, one left out, a scan cut short",
		render: () => (
			<div className={lane}>
				<FolderList
					partial
					project={northwind}
					settings={{
						...settings,
						members: [
							member(1, "shop/api"),
							member(2, "billing/api", {
								place: { state: "here", branch: "main", empty: true },
							}),
							member(3, "mobile", {
								missing: true,
								place: { state: "gone", branch: null },
							}),
							member(4, "vendor/fork", { ignored: true }),
						],
					}}
					onAccess={noop}
					edit={edit}
				/>
			</div>
		),
	},
	{
		id: "project-folder-one",
		title: "One folder: signed out of its host, and one without git",
		render: () => (
			<div className={lane}>
				<FolderList
					partial={false}
					project={project(162, {
						place: {
							state: "here",
							branch: "main",
							remote: github("northwind/storefront"),
						},
					})}
					settings={settings}
					access={{
						state: "signed-out",
						host: "github.com",
						fix: "Sign in to push and open pull requests.",
					}}
					onAccess={noop}
					edit={edit}
				/>
				<FolderList
					partial={false}
					project={project(163, { fullName: "notes", plain: true })}
					settings={settings}
					onAccess={noop}
					edit={edit}
				/>
			</div>
		),
	},
	{
		id: "project-scripts",
		title:
			"Scripts: from the app, in a repository's folder, by a press only, long, one left out",
		render: () => (
			<div className={lane}>
				<ScriptList
					project={northwind}
					scripts={SCRIPTS}
					settings={{
						...settings,
						app: { ...app, teardown: { posix: "make clean" } },
						override: { ...override, teardown: {} },
						members: [member(1, "shop/api")],
					}}
				/>
			</div>
		),
	},
	{
		id: "project-scripts-read-only",
		title: "Scripts on a device that can't change them",
		render: () => (
			<div className={lane}>
				<ScriptList
					project={northwind}
					scripts={SCRIPTS.slice(0, 2)}
					settings={{ ...settings, canEdit: false }}
				/>
			</div>
		),
	},
	{
		id: "project-settings-rows",
		title: "New threads: from the app, and overrides with Reset",
		render: () => (
			<div className={lane}>
				<ProjectSettingsRows data={settings} kind="repo" />
			</div>
		),
	},
	{
		id: "project-unreadable",
		title: "Saved values and scripts that can't be read",
		render: () => {
			const unread: ProjectSettings = {
				...settings,
				override: { ...override, setup: {}, teardown: {} },
				unreadable: ["setup", "teardown", "submodules", "workIn"],
				unreadableScripts: ["Seed the database"],
			};
			return (
				<div className={lane}>
					<ScriptList
						project={northwind}
						scripts={SCRIPTS.slice(2, 3)}
						settings={unread}
					/>
					<ProjectSettingsRows data={unread} kind="repo" />
				</div>
			);
		},
	},
	{
		id: "project-settings-read-only",
		title: "New threads on a device that can't change them",
		render: () => (
			<div className={lane}>
				<ProjectSettingsRows
					data={{ ...settings, canEdit: false }}
					kind="remote"
				/>
			</div>
		),
	},
	{
		id: "project-repository-commands",
		title: "One repository's own commands over the project's",
		render: () => (
			<div className={lane}>
				<MemberSettingsRows
					data={settings}
					member={member(1, "shop/api", { override: { copyIn: [".env"] } })}
				/>
			</div>
		),
	},
	{
		id: "project-found",
		title: "Add project: what stands behind a pick, and a refusal",
		render: () => (
			<div className="grid max-w-[36rem] gap-2">
				{FOUND.map((f, i) => (
					<FoundCard
						key={f.source}
						found={f}
						tone={i % 8}
						error={null}
						act={<Button disabled={!f.adds}>Add project</Button>}
					/>
				))}
				<FoundCard
					found={FOUND[0] ?? null}
					tone={0}
					error="Git could not read this folder."
					act={<Button>Add project</Button>}
				/>
			</div>
		),
	},
];
