// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type Dirent, existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { AgentInstanceIdSchema } from "@prismalens/wire";
import {
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { rmSync } from "../../host/config/held-files.js";
import { homePaths } from "../../host/config/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";

/** What a run, schedule or check names: a harness, and an isolated instance of it or none. */
export interface InstanceRef {
	harness: HarnessId;
	instance?: string | null;
}

/**
 * The one instance a launch, check, session and binding use (#1398). `key` keys per-instance
 * state: an isolated instance's id, else the harness id, which is its external login's.
 */
export interface ResolvedInstance extends InstanceSetup {
	key: string;
	harness: HarnessId;
	id: string | null;
	/** Its own folder; null for the external login, which keeps the user's own. */
	home: string | null;
}

/** What the person set for one instance alone; absent is not set. */
export interface InstanceSetup {
	command?: string;
	/** The folder they picked, in place of the one PrismaLens makes. */
	configDir?: string;
	launchArgs?: string[];
	/** Each value a base64 ciphertext. */
	env?: Record<string, string>;
}

export interface AgentInstanceRow extends ResolvedInstance {
	id: string;
	label: string;
	home: string;
	createdAt: Date;
}

type StoredInstance = {
	id: string;
	harness: string;
	label: string;
	command: string | null;
	configDir: string | null;
	launchArgs: string | null;
	env: string | null;
	createdAt: Date;
};

/** A stored row as a launch reads it; null for an agent this build doesn't know. */
export function instanceOf(row: StoredInstance): AgentInstanceRow | null {
	if (!Object.hasOwn(HARNESS_REGISTRY, row.harness)) return null;
	return {
		key: row.id,
		id: row.id,
		harness: row.harness as HarnessId,
		label: row.label,
		home: row.configDir ?? ownHomeOf(row.id),
		...(row.command ? { command: row.command } : {}),
		...(row.configDir ? { configDir: row.configDir } : {}),
		...(row.launchArgs
			? { launchArgs: JSON.parse(row.launchArgs) as string[] }
			: {}),
		...(row.env ? { env: JSON.parse(row.env) as Record<string, string> } : {}),
		createdAt: row.createdAt,
	};
}

export function externalInstance(harness: HarnessId): ResolvedInstance {
	return { key: harness, harness, id: null, home: null };
}

/** The harness whose state `key` holds: an external login's key is its harness id. */
export function instanceKeyOf(ref: InstanceRef): string {
	return ref.instance ?? ref.harness;
}

export class AgentInstanceService {
	constructor(private readonly prisma: PrismaService) {}

	/** An explicit id that is missing or of another harness is refused, never replaced by Auto (#1398). */
	async resolve(ref: InstanceRef): Promise<ResolvedInstance> {
		if (!ref.instance) return externalInstance(ref.harness);
		const row = await this.find(ref.instance);
		if (row.harness !== ref.harness)
			throw new HarnessSettingsError(
				`Agent instance ${ref.instance} is not a ${HARNESS_REGISTRY[ref.harness].label} instance.`,
			);
		if (row.configDir) return row;
		// The vendor CLI may not create its own config folder.
		await mkdir(row.home, { recursive: true, mode: 0o700 });
		// A reset that deleted the row while the folder was being made already swept: undo the folder.
		if (
			!(await this.prisma.agentInstance.findUnique({ where: { id: row.id } }))
		) {
			removeInstanceDir(row.id);
			throw gone(row.id);
		}
		return row;
	}

	async find(id: string): Promise<AgentInstanceRow> {
		const row = await this.prisma.agentInstance.findUnique({ where: { id } });
		const found = row && instanceOf(row);
		if (!found) throw gone(id);
		return found;
	}

	/** Saves `setup` whole: what it leaves out is no longer set. */
	async update(
		id: string,
		label: string,
		setup: InstanceSetup,
	): Promise<AgentInstanceRow> {
		const { count } = await this.prisma.agentInstance.updateMany({
			where: { id },
			data: {
				label,
				command: setup.command ?? null,
				configDir: setup.configDir ?? null,
				launchArgs: setup.launchArgs?.length
					? JSON.stringify(setup.launchArgs)
					: null,
				env:
					setup.env && Object.keys(setup.env).length
						? JSON.stringify(setup.env)
						: null,
			},
		});
		if (!count) throw gone(id);
		return this.find(id);
	}

	async list(): Promise<AgentInstanceRow[]> {
		const rows = await this.prisma.agentInstance.findMany({
			orderBy: { createdAt: "asc" },
		});
		return rows.map(instanceOf).filter((r) => r !== null);
	}

	async create(harness: HarnessId, label: string): Promise<AgentInstanceRow> {
		if (!HARNESS_REGISTRY[harness].instanceHome)
			throw new HarnessSettingsError(
				`${HARNESS_REGISTRY[harness].label} has no isolated instances yet: only its own login runs here.`,
			);
		const row = await this.prisma.agentInstance.create({
			data: { harness, label },
		});
		return this.find(row.id);
	}

	/**
	 * Deletes an added login's row and the folder PrismaLens made for it in one transaction: a run, schedule, wake or queued
	 * follow-up committed first refuses it, and a folder that cannot be deleted keeps the row.
	 * With no row, a retry only deletes a folder left without one.
	 */
	async remove(id: string): Promise<void> {
		const dir = homePaths().agentInstance(id);
		const removed = await this.prisma.$transaction(
			async (tx) => {
				const row = await tx.agentInstance.findUnique({ where: { id } });
				if (!row) return false;
				const named = `"agentInstance":${JSON.stringify(id)}`;
				const [runs, schedules, sessions, queued] = await Promise.all([
					tx.thread.findMany({
						where: {
							agentInstance: id,
							status: { in: ["pending", "running"] },
						},
						select: { id: true, title: true },
					}),
					tx.schedule.findMany({
						where: { agentInstance: id },
						select: { name: true },
					}),
					tx.thread.findMany({
						where: {
							agentInstance: id,
							status: { notIn: ["pending", "running"] },
							wakes: { some: { state: "pending" } },
						},
						select: { id: true, title: true },
					}),
					// A follow-up switching to this login names it only in its job until the worker starts it.
					tx.job.findMany({
						where: {
							status: { in: ["pending", "running"] },
							payload: { contains: named },
						},
						select: { threadId: true },
					}),
				]);
				const counted = new Set(runs.map((r) => r.id));
				const switching = await tx.thread.findMany({
					where: {
						id: {
							in: queued.map((j) => j.threadId).filter((i) => !counted.has(i)),
						},
					},
					select: { id: true, title: true },
				});
				const users = [
					...[...runs, ...switching].map((r) => `run “${r.title ?? r.id}”`),
					...schedules.map((s) => `schedule “${s.name}”`),
					...sessions.map((r) => `live session “${r.title ?? r.id}”`),
				];
				if (users.length) throw new InstanceInUseError(row.label, users);
				await tx.agentInstance.delete({ where: { id } });
				deleteFolder(id, dir, ", so the login is kept");
				return true;
			},
			{ timeout: 60_000 },
		);
		if (removed) return;
		if (!existsSync(dir)) throw gone(id);
		deleteFolder(id, dir, "");
	}
}

/**
 * Deletes an instance's own folder. A row that is not an instance id, or whose folder would
 * not sit directly under the instances folder, is left alone: a recursive delete never leaves it.
 */
export function removeInstanceDir(id: string): boolean {
	if (!AgentInstanceIdSchema.safeParse(id).success) return false;
	const dir = resolve(homePaths().agentInstance(id));
	if (dirname(dir) !== resolve(homePaths().agentInstance(""))) return false;
	rmSync(dir, { recursive: true, force: true });
	return true;
}

/** Removes every instance folder on disk, not a row snapshot, so a reset that failed part-way finishes on retry. */
export function removeInstanceDirs(): void {
	const root = homePaths().agentInstance("");
	let entries: Dirent[];
	try {
		entries = readdirSync(root, { withFileTypes: true });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
		throw err;
	}
	for (const e of entries) if (e.isDirectory()) removeInstanceDir(e.name);
}

/** Something still names the login; each user is listed by name. */
export class InstanceInUseError extends Error {
	constructor(
		label: string,
		readonly users: string[],
	) {
		super(
			`${label} is in use by ${users.join(", ")}. Stop or change ${users.length > 1 ? "them" : "it"}, then remove the login again.`,
		);
	}
}

function deleteFolder(id: string, dir: string, kept: string): void {
	try {
		removeInstanceDir(id);
	} catch (err) {
		throw new HarnessSettingsError(
			`Its folder ${dir} could not be deleted (${(err as Error).message})${kept}. Close anything using it, then remove it again.`,
		);
	}
}

/** The refusal for a login that no longer exists, or null; read inside a write transaction it fences removal. */
export async function missingInstance(
	db: {
		agentInstance: {
			findUnique(args: {
				where: { id: string };
				select: { id: true };
			}): Promise<{ id: string } | null>;
		};
	},
	id: string | null | undefined,
): Promise<string | null> {
	if (!id) return null;
	return (await db.agentInstance.findUnique({
		where: { id },
		select: { id: true },
	}))
		? null
		: gone(id).message;
}

function gone(id: string): HarnessSettingsError {
	return new HarnessSettingsError(
		`Agent instance ${id} does not exist. Choose another agent in Settings → Agents.`,
	);
}

/** Only ever called with an id read back from the database, never a request's string. */
function ownHomeOf(id: string): string {
	return join(homePaths().agentInstance(id), "home");
}
