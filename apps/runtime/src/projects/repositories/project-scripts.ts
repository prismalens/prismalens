// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
/**
 * The scripts a project's folder declares (#1024 decision 6), read only:
 * package.json scripts with the runner its lockfile names, Makefile targets and
 * justfile recipes. Nothing here runs anything.
 */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
	isSavedCommand,
	type MomentScripts,
	type OsCommands,
	type ProjectScript,
	type ProjectScriptInput,
	ProjectScriptInputSchema,
	type RunWorkspaceSettings,
	SAVED_COMMAND_SCRIPTS,
	type SavedCommandId,
} from "@prismalens/wire";
import {
	readMemberOverride,
	readProjectOverride,
} from "../run-workspaces/project-overrides.js";

/** A manifest bigger than this is skipped rather than read. */
const MAX_BYTES = 256 * 1024;
/** Scripts listed per source; a generated Makefile can declare thousands. */
const MAX_PER_SOURCE = 100;

async function readSmall(path: string): Promise<string | null> {
	try {
		const s = await stat(path);
		if (!s.isFile() || s.size > MAX_BYTES) return null;
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
}

async function exists(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

/** The package manager a lockfile names; npm when there is none. */
async function runnerOf(dir: string): Promise<"npm" | "pnpm" | "yarn" | "bun"> {
	if (await exists(join(dir, "pnpm-lock.yaml"))) return "pnpm";
	if (await exists(join(dir, "yarn.lock"))) return "yarn";
	if (
		(await exists(join(dir, "bun.lockb"))) ||
		(await exists(join(dir, "bun.lock")))
	)
		return "bun";
	return "npm";
}

const NAME = /^[\w:.@/-]{1,100}$/;

export function packageScripts(
	text: string,
	runner: "npm" | "pnpm" | "yarn" | "bun",
): ProjectScript[] {
	let pkg: unknown;
	try {
		pkg = JSON.parse(text);
	} catch {
		return [];
	}
	const scripts = (pkg as { scripts?: unknown })?.scripts;
	if (!scripts || typeof scripts !== "object") return [];
	return Object.entries(scripts as Record<string, unknown>)
		.filter(([name, cmd]) => NAME.test(name) && typeof cmd === "string")
		.slice(0, MAX_PER_SOURCE)
		.map(([name]) => ({ runner, name, command: `${runner} run ${name}` }));
}

/** Explicit targets only: no pattern rules, no `.PHONY`-style specials, no variables. */
export function makeTargets(text: string): ProjectScript[] {
	const out: ProjectScript[] = [];
	const seen = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		const m =
			/^([A-Za-z0-9][\w.-]*(?:\s+[A-Za-z0-9][\w.-]*)*)\s*:(?![=:])/.exec(line);
		if (!m?.[1]) continue;
		for (const name of m[1].split(/\s+/)) {
			if (seen.has(name)) continue;
			seen.add(name);
			out.push({ runner: "make", name, command: `make ${name}` });
		}
		if (out.length >= MAX_PER_SOURCE) break;
	}
	return out.slice(0, MAX_PER_SOURCE);
}

/** Recipe headers at column 0; settings, aliases and private `_` recipes are skipped. */
export function justRecipes(text: string): ProjectScript[] {
	const out: ProjectScript[] = [];
	for (const line of text.split(/\r?\n/)) {
		const m = /^@?([A-Za-z][\w-]*)(?:\s+[^:]*)?:(?!=)/.exec(line);
		const name = m?.[1];
		if (!name || ["set", "alias", "export", "import", "mod"].includes(name))
			continue;
		if (out.some((s) => s.name === name)) continue;
		out.push({ runner: "just", name, command: `just ${name}` });
		if (out.length >= MAX_PER_SOURCE) break;
	}
	return out;
}

export async function detectScripts(dir: string): Promise<ProjectScript[]> {
	const out: ProjectScript[] = [];
	const pkg = await readSmall(join(dir, "package.json"));
	if (pkg) out.push(...packageScripts(pkg, await runnerOf(dir)));
	const make =
		(await readSmall(join(dir, "Makefile"))) ??
		(await readSmall(join(dir, "makefile")));
	if (make) out.push(...makeTargets(make));
	const just =
		(await readSmall(join(dir, "justfile"))) ??
		(await readSmall(join(dir, "Justfile"))) ??
		(await readSmall(join(dir, ".justfile")));
	if (just) out.push(...justRecipes(just));
	return out;
}

type Stored = ProjectScriptInput & { id: string };

function metaOf(metadata: string | null | undefined): Record<string, unknown> {
	try {
		const v: unknown = JSON.parse(metadata ?? "{}");
		return v && typeof v === "object" && !Array.isArray(v)
			? (v as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

/** What `metadata.scripts` holds, in the person's order; a malformed entry is skipped. */
function readStored(metadata: string | null | undefined): Stored[] {
	const list = metaOf(metadata).scripts;
	return (Array.isArray(list) ? list : []).flatMap((s: unknown): Stored[] => {
		const id = (s as { id?: unknown } | null)?.id;
		const { data } = ProjectScriptInputSchema.safeParse(s);
		return data && typeof id === "string" ? [{ ...data, id }] : [];
	});
}

const WINDOWS = process.platform === "win32";

/** The project's Setup and Cleanup commands as scripts; one it follows from the app says so. */
function savedCommands(
	overrides: string | null | undefined,
	app: Pick<RunWorkspaceSettings, SavedCommandId> | null,
): ProjectScript[] {
	const own = readProjectOverride(overrides ?? null);
	return (Object.keys(SAVED_COMMAND_SCRIPTS) as SavedCommandId[]).flatMap(
		(id) => {
			const { posix, windows } = own[id] ?? app?.[id] ?? {};
			const command = posix?.trim() ? posix : windows;
			if (!command?.trim()) return [];
			const line = WINDOWS ? windows : posix;
			const { name, moment } = SAVED_COMMAND_SCRIPTS[id];
			return [
				{
					runner: "custom",
					id,
					name,
					command,
					...(windows?.trim() && windows !== command ? { windows } : {}),
					moments: [moment],
					...(line?.trim() ? { line } : {}),
					...(own[id] ? {} : { inherited: true }),
				},
			];
		},
	);
}

type ScriptsOf = {
	metadata?: string | null;
	overrides?: string | null;
};

/** Every script a person saved for the project: its Setup and Cleanup commands, then its own list. */
export function storedScripts(
	project: ScriptsOf,
	app: Pick<RunWorkspaceSettings, SavedCommandId> | null = null,
): ProjectScript[] {
	return [
		...savedCommands(project.overrides, app),
		...readStored(project.metadata).map((s) => ({
			runner: "custom" as const,
			...s,
			line: (WINDOWS && s.windows) || s.command,
		})),
	];
}

const inside = (...parts: (string | null | undefined)[]) =>
	parts.filter(Boolean).join("/") || undefined;

/**
 * The scripts one checkout runs at each moment. One with no folder runs in every checkout, except
 * where the repository has a command of its own for that moment, which replaces the project's.
 */
export function momentScripts(
	project: ScriptsOf & { subPath?: string | null },
	member?: { id: string; overrides: string | null } | null,
): MomentScripts {
	const stored = readStored(project.metadata);
	const own = readMemberOverride(member?.overrides ?? null);
	const at = (id: SavedCommandId) =>
		stored
			.filter((s) => {
				if (!s.moments?.includes(SAVED_COMMAND_SCRIPTS[id].moment))
					return false;
				return s.folder?.memberId
					? s.folder.memberId === member?.id
					: own[id] === undefined;
			})
			.map((s) => {
				const dir = s.folder?.memberId
					? s.folder.path
					: inside(project.subPath, s.folder?.path);
				return {
					name: s.name,
					posix: s.command,
					windows: s.windows ?? s.command,
					...(dir ? { in: dir } : {}),
				};
			});
	return { "worktree-made": at("setup"), "worktree-removed": at("teardown") };
}

export type ScriptEdit =
	| ({ op: "add" } & ProjectScriptInput)
	| ({ op: "update"; scriptId: string; to?: number } & ProjectScriptInput)
	| { op: "remove"; scriptId: string };

type Kept = { metadata: string | null; overrides: string | null };

/** Blank, not absent: the app's own command must not take its place. */
const NONE = {};

/** A saved command only its text changed in stays where it is; any other change makes it a script. */
const sameButText = (id: SavedCommandId, s: ProjectScriptInput) =>
	s.name === SAVED_COMMAND_SCRIPTS[id].name &&
	!s.folder?.memberId &&
	!s.folder?.path &&
	s.moments?.length === 1 &&
	s.moments[0] === SAVED_COMMAND_SCRIPTS[id].moment;

/** The project with one edit to its scripts, every other value kept; null when the id is unknown or the list is full. */
export function writeScripts(now: Kept, edit: ScriptEdit): Kept | null {
	const list = readStored(now.metadata);
	const save = (scripts: Stored[], overrides = now.overrides): Kept => ({
		metadata: JSON.stringify({ ...metaOf(now.metadata), scripts }),
		overrides,
	});
	const command = (id: SavedCommandId, value: OsCommands) =>
		JSON.stringify({ ...metaOf(now.overrides), [id]: value });
	if (edit.op !== "add" && isSavedCommand(edit.scriptId)) {
		const { scriptId: id } = edit;
		if (edit.op === "remove") return { ...now, overrides: command(id, NONE) };
		const { op: _, scriptId: __, to: ___, ...script } = edit;
		if (sameButText(id, script))
			return {
				...now,
				overrides: command(id, {
					posix: script.command,
					windows: script.windows ?? script.command,
				}),
			};
		// First, where the saved command ran.
		return save([{ id: randomUUID(), ...script }, ...list], command(id, NONE));
	}
	if (edit.op === "add") {
		const { op: _, ...script } = edit;
		return save([...list, { id: randomUUID(), ...script }]);
	}
	const i = list.findIndex((s) => s.id === edit.scriptId);
	if (i < 0) return null;
	if (edit.op === "remove") return save(list.filter((_, n) => n !== i));
	const { op: _, scriptId: id, to = i, ...script } = edit;
	return save(
		list.filter((_, n) => n !== i).toSpliced(to, 0, { id, ...script }),
	);
}

/** What one removal took: a stored script and its place, or what a saved command was set to here. */
export type RemovedScript =
	| { script: Stored; at: number }
	| { command: SavedCommandId; was: unknown };

/** What `remove` of `scriptId` takes from the project as it is now. */
export function takenScript(now: Kept, scriptId: string): RemovedScript | null {
	if (isSavedCommand(scriptId))
		return { command: scriptId, was: metaOf(now.overrides)[scriptId] };
	const list = readStored(now.metadata);
	const at = list.findIndex((s) => s.id === scriptId);
	const script = list[at];
	return script ? { script, at } : null;
}

/** The project with the removal taken back; null when the saved command was set again since. */
export function restoreScript(now: Kept, taken: RemovedScript): Kept | null {
	if ("script" in taken) {
		const scripts = readStored(now.metadata).toSpliced(
			taken.at,
			0,
			taken.script,
		);
		return {
			metadata: JSON.stringify({ ...metaOf(now.metadata), scripts }),
			overrides: now.overrides,
		};
	}
	const { [taken.command]: current, ...others } = metaOf(now.overrides);
	if (JSON.stringify(current) !== JSON.stringify(NONE)) return null;
	const overrides =
		taken.was === undefined
			? others
			: { ...others, [taken.command]: taken.was };
	return {
		metadata: now.metadata,
		overrides: Object.keys(overrides).length
			? JSON.stringify(overrides)
			: null,
	};
}

/** A project's scripts: the ones it stores, then the ones its folder declares; a git URL has no folder here. */
export async function projectScripts(
	repo: {
		sourceKind: string;
		url: string;
		subPath: string | null;
		metadata?: string | null;
		overrides?: string | null;
	},
	app: Pick<RunWorkspaceSettings, SavedCommandId> | null = null,
): Promise<ProjectScript[]> {
	const stored = storedScripts(repo, app);
	if (repo.sourceKind !== "folder") return stored;
	const dir = repo.subPath ? join(repo.url, repo.subPath) : repo.url;
	return [...stored, ...(await detectScripts(dir))];
}
