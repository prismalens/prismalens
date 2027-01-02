// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The repositories a thread or a schedule opens, when its project holds more than its own folder.
 * They are chosen once and saved as they stood, so a later change to the project never moves them.
 */
import { basename, dirname } from "node:path";
import {
	type CheckoutSkipped,
	CheckoutSkippedSchema,
	FIRST_ROOTS_MAX,
	type RunWorkspaceOverride,
	RunWorkspaceOverrideSchema,
	resolveRunWorkspaceSettings,
	type ScheduledRun,
	THREAD_ROOTS_MAX,
	type ThreadRootChoice,
} from "@prismalens/wire";
import { settingsFor } from "../agents/harness/run-worktree.js";
import { momentScripts } from "../projects/repositories/project-scripts.js";
import {
	readMemberOverride,
	readProjectOverride,
} from "../projects/run-workspaces/project-overrides.js";
import type {
	Prisma,
	ProjectMember,
	Repository,
	ThreadRoot,
} from "../store/index.js";
import { sameCheckout } from "./dispatch/checkout-lease.js";

type Tx = Prisma.TransactionClient;
type JobRepo = ScheduledRun["repos"][number];
export type RootsProject = Pick<
	Repository,
	| "id"
	| "sourceKind"
	| "url"
	| "subPath"
	| "plain"
	| "metadata"
	| "overrides"
	| "lastRoots"
> & { members: ProjectMember[] };

/** What a root row holds, before it belongs to a thread or a schedule. */
export interface PickedRoot {
	memberId: string;
	name: string;
	path: string;
	gitDir: string;
	destination: string;
	baseRef: string | null;
	settings: RunWorkspaceOverride;
	skipped: CheckoutSkipped | null;
}

/** Why a start cannot use the repositories it named; `choose` lists them when the person has to pick. */
export class RootChoiceError extends Error {
	constructor(
		message: string,
		readonly choose?: { memberId: string; name: string }[],
	) {
		super(message);
	}
}

/** A project that opens repositories as a set: it holds one besides its own folder. */
export function isGrouped(
	project: Pick<RootsProject, "sourceKind" | "url"> & {
		members: readonly Pick<ProjectMember, "path" | "ignored">[];
	},
): boolean {
	return (
		project.sourceKind === "folder" &&
		project.members.some(
			(m) => !m.ignored && !sameCheckout(m.path, project.url),
		)
	);
}

/** Each repository's own folder name; two with the same one also say the folder they are in. */
export function rootNames(paths: readonly string[]): string[] {
	const names = paths.map((p) => basename(p) || p);
	return names.map((n, i) =>
		names.filter((x) => x.toLowerCase() === n.toLowerCase()).length > 1
			? `${basename(dirname(paths[i] as string))}/${n}`
			: n,
	);
}

const EVERY = "every";

/** What `lastRoots` keeps: every repository, also one added later, or this selection. */
export function lastRootsOf(
	project: RootsProject,
	asked: readonly ThreadRootChoice[],
): string {
	const ids = asked.map((a) => a.memberId);
	const all = project.members.every(
		(m) => m.ignored || m.missingAt || ids.includes(m.id),
	);
	return JSON.stringify(all ? EVERY : ids);
}

const readLast = (json: string | null): string[] | typeof EVERY | null => {
	try {
		const ids: unknown = JSON.parse(json ?? "null");
		if (ids === EVERY) return EVERY;
		return Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : null;
	} catch {
		return null;
	}
};

/** The members the last thread opened; null before the first one chose. */
export function lastRootIds(project: RootsProject): string[] | null {
	const saved = readLast(project.lastRoots);
	return saved === EVERY
		? project.members.filter((m) => !m.ignored).map((m) => m.id)
		: saved;
}

/**
 * The repositories to open, in order: those asked for, else the person's last selection here, else
 * all of them while there are few. One that is missing or past the limit is kept as skipped, so
 * the thread can name it; nothing joins a selection of some repositories by itself.
 */
export function pickRoots(
	project: RootsProject,
	asked?: readonly ThreadRootChoice[],
	opts: { keepMissing?: boolean } = {},
): PickedRoot[] {
	const usable = [...project.members]
		.filter((m) => !m.ignored)
		.sort((a, b) => a.position - b.position);
	const names = rootNames(usable.map((m) => m.path));
	const nameOf = new Map(usable.map((m, i) => [m.id, names[i] as string]));
	const byId = new Map(usable.map((m) => [m.id, m]));
	let chosen: ThreadRootChoice[];
	if (asked) {
		for (const { memberId } of asked)
			if (!byId.has(memberId))
				throw new RootChoiceError(
					"A repository you picked is not in this project any more. Choose again.",
				);
		const missing = asked.filter((a) => byId.get(a.memberId)?.missingAt);
		if (missing.length && !opts.keepMissing)
			throw new RootChoiceError(
				`${missing.map((a) => nameOf.get(a.memberId)).join(", ")} is not on this computer now. Locate it on the project's page, or start without it.`,
			);
		chosen = [...asked];
	} else {
		const saved = readLast(project.lastRoots);
		const last =
			saved === EVERY
				? usable.map((m) => m.id)
				: saved?.filter((id) => byId.has(id));
		const here = usable.filter((m) => !m.missingAt);
		const choose = () =>
			here.map((m) => ({ memberId: m.id, name: nameOf.get(m.id) as string }));
		if (saved?.length && !last?.length && here.length)
			throw new RootChoiceError(
				`None of the repositories you opened last is in this project now. Open ${here.length === 1 ? nameOf.get(here[0]?.id as string) : here.length > THREAD_ROOTS_MAX ? `the first ${THREAD_ROOTS_MAX}` : `the ${here.length} it has`}, or change the project.`,
				choose(),
			);
		if (!last?.length && here.length > FIRST_ROOTS_MAX)
			throw new RootChoiceError(
				`This project has ${here.length} repositories. ${here.length > THREAD_ROOTS_MAX ? `Open the first ${THREAD_ROOTS_MAX}` : "Open all of them"}, or ignore some in the project.`,
				choose(),
			);
		chosen = (last?.length ? last : usable.map((m) => m.id)).map(
			(memberId) => ({ memberId }),
		);
	}
	let open = 0;
	const picked = chosen.map(({ memberId, baseRef }): PickedRoot => {
		const m = byId.get(memberId) as ProjectMember;
		const name = nameOf.get(memberId) as string;
		const skipped: CheckoutSkipped | null = m.missingAt
			? { repo: name, reason: `${m.path} is gone` }
			: open >= THREAD_ROOTS_MAX
				? {
						repo: name,
						reason: `a thread opens at most ${THREAD_ROOTS_MAX} repositories`,
					}
				: null;
		if (!skipped) open++;
		return {
			memberId,
			name,
			path: m.path,
			gitDir: m.gitDir,
			destination: m.destination,
			baseRef: baseRef ?? null,
			settings: rootSettings(project, m),
			skipped,
		};
	});
	if (!open)
		throw new RootChoiceError(
			`None of this project's repositories is on this computer now: ${picked.map((r) => r.name).join(", ")}. Locate one on the project's page.`,
		);
	return picked;
}

/** The commands and files this repository uses now, saved with the thread. */
export function rootSettings(
	project: Pick<RootsProject, "metadata" | "overrides">,
	member: Pick<ProjectMember, "id" | "overrides">,
): RunWorkspaceOverride {
	const { workIn: _, ...own } = readProjectOverride(project.overrides);
	const { location, setup, teardown, copyIn, submodules, branchPrefix } =
		resolveRunWorkspaceSettings(settingsFor(null), {
			...own,
			...readMemberOverride(member.overrides),
		}).effective;
	return {
		location,
		setup,
		teardown,
		copyIn,
		submodules,
		branchPrefix,
		scripts: momentScripts(project, member),
	};
}

/** One repository alone, as a Fix thread opens it at its pull request. */
export function pickOne(project: RootsProject, memberId: string): PickedRoot[] {
	return pickRoots(project, [{ memberId }]);
}

/** The roots as a job carries them. `at` pins one to a commit; `checkout` is its own working tree. */
export function jobRepos(
	roots: readonly PickedRoot[],
	project: Pick<RootsProject, "url" | "subPath">,
	opts: {
		at?: (r: PickedRoot) => string | undefined;
		checkouts?: ReadonlyMap<string, string>;
	} = {},
): { repos: JobRepo[]; skipped?: CheckoutSkipped[] } {
	const skipped = roots.flatMap((r) => (r.skipped ? [r.skipped] : []));
	return {
		repos: roots
			.filter((r) => !r.skipped)
			.map((r) => {
				const at = opts.at?.(r) ?? r.baseRef ?? undefined;
				const checkout = opts.checkouts?.get(r.memberId);
				return {
					sourceKind: "folder",
					url: r.path,
					defaultBranch: null,
					subPath: sameCheckout(r.path, project.url) ? project.subPath : null,
					connectionId: null,
					...(at ? { at } : {}),
					root: {
						memberId: r.memberId,
						name: r.name,
						destination: r.destination,
						...(checkout ? { checkout } : {}),
					},
				};
			}),
		...(skipped.length ? { skipped } : {}),
	};
}

/** Saves the thread's repositories in the transaction that makes the thread. */
export async function saveThreadRoots(
	tx: Pick<Tx, "threadRoot">,
	threadId: string,
	roots: readonly PickedRoot[],
): Promise<void> {
	await tx.threadRoot.createMany({
		data: roots.map(({ settings, skipped, ...r }, position) => ({
			...r,
			threadId,
			position,
			settings: JSON.stringify(settings),
			skipped: skipped ? JSON.stringify(skipped) : null,
		})),
	});
}

/** Saves the schedule's repositories in place of the ones it had; each run picks their settings anew. */
export async function saveScheduleRoots(
	tx: Pick<Tx, "scheduleRoot">,
	scheduleId: string,
	roots: readonly PickedRoot[] | null,
): Promise<void> {
	await tx.scheduleRoot.deleteMany({ where: { scheduleId } });
	if (roots?.length)
		await tx.scheduleRoot.createMany({
			data: roots.map(({ settings: _s, skipped: _k, ...r }, position) => ({
				...r,
				scheduleId,
				position,
			})),
		});
}

export function readSkipped(json: string | null): CheckoutSkipped | null {
	try {
		return (
			CheckoutSkippedSchema.safeParse(JSON.parse(json ?? "null")).data ?? null
		);
	} catch {
		return null;
	}
}

export function readRootSettings(json: string): RunWorkspaceOverride {
	let saved: unknown = null;
	try {
		saved = JSON.parse(json);
	} catch {
		// Read as nothing readable.
	}
	return RunWorkspaceOverrideSchema.parse(saved);
}

/** The columns a pick needs. */
export const ROOTS_PROJECT = {
	id: true,
	sourceKind: true,
	url: true,
	subPath: true,
	plain: true,
	metadata: true,
	overrides: true,
	lastRoots: true,
	settingsRevision: true,
	members: true,
} satisfies Prisma.RepositorySelect;

/** A thread's repositories again, for a fork, a child or a side question of it. */
export function inherited(rows: readonly ThreadRoot[]): PickedRoot[] {
	return rows.map((r) => ({
		memberId: r.memberId,
		name: r.name,
		path: r.path,
		gitDir: r.gitDir,
		destination: r.destination,
		baseRef: r.baseRef,
		settings: readRootSettings(r.settings),
		skipped: readSkipped(r.skipped),
	}));
}
