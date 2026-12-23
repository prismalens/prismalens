// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type Dirent, existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Injectable } from "@nestjs/common";
import { homePaths } from "@prismalens/config";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import { rmSync } from "@prismalens/config/held-files";
import { AgentInstanceIdSchema } from "@prismalens/contracts";
import { PrismaService } from "../prisma/prisma.service.js";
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
export interface ResolvedInstance {
	key: string;
	harness: HarnessId;
	id: string | null;
	/** `H/agents/instances/<id>/home`; null for the external login, which keeps the user's own. */
	home: string | null;
}

export interface AgentInstanceRow {
	id: string;
	harness: HarnessId;
	label: string;
	home: string;
	createdAt: Date;
}

export function externalInstance(harness: HarnessId): ResolvedInstance {
	return { key: harness, harness, id: null, home: null };
}

/** The harness whose state `key` holds: an external login's key is its harness id. */
export function instanceKeyOf(ref: InstanceRef): string {
	return ref.instance ?? ref.harness;
}

@Injectable()
export class AgentInstanceService {
	constructor(private readonly prisma: PrismaService) {}

	/** An explicit id that is missing or of another harness is refused, never replaced by Auto (#1398). */
	async resolve(ref: InstanceRef): Promise<ResolvedInstance> {
		if (!ref.instance) return externalInstance(ref.harness);
		const row = await this.prisma.agentInstance.findUnique({
			where: { id: ref.instance },
		});
		if (!row) throw gone(ref.instance);
		if (row.harness !== ref.harness)
			throw new HarnessSettingsError(
				`Agent instance ${ref.instance} is not a ${HARNESS_REGISTRY[ref.harness].label} instance.`,
			);
		const resolved = this.resolved(row.id, ref.harness);
		// The vendor CLI may not create its own config folder.
		await mkdir(resolved.home as string, { recursive: true, mode: 0o700 });
		// A reset that deleted the row while the folder was being made already swept: undo the folder.
		if (
			!(await this.prisma.agentInstance.findUnique({ where: { id: row.id } }))
		) {
			removeInstanceDir(row.id);
			throw gone(row.id);
		}
		return resolved;
	}

	async list(): Promise<AgentInstanceRow[]> {
		const rows = await this.prisma.agentInstance.findMany({
			orderBy: { createdAt: "asc" },
		});
		return rows
			.filter((r): r is typeof r & { harness: HarnessId } =>
				Object.hasOwn(HARNESS_REGISTRY, r.harness),
			)
			.map((r) => ({
				id: r.id,
				harness: r.harness,
				label: r.label,
				home: homeOf(r.id),
				createdAt: r.createdAt,
			}));
	}

	async create(harness: HarnessId, label: string): Promise<AgentInstanceRow> {
		if (!HARNESS_REGISTRY[harness].instanceHome)
			throw new HarnessSettingsError(
				`${HARNESS_REGISTRY[harness].label} has no isolated instances yet: only its own login runs here.`,
			);
		const row = await this.prisma.agentInstance.create({
			data: { harness, label },
		});
		return {
			id: row.id,
			harness,
			label: row.label,
			home: homeOf(row.id),
			createdAt: row.createdAt,
		};
	}

	/**
	 * Deletes an added login's row and folder in one transaction: a run, schedule, wake or queued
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
					tx.investigation.findMany({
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
					tx.investigation.findMany({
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
						select: { investigationId: true },
					}),
				]);
				const counted = new Set(runs.map((r) => r.id));
				const switching = await tx.investigation.findMany({
					where: {
						id: {
							in: queued
								.map((j) => j.investigationId)
								.filter((i) => !counted.has(i)),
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

	private resolved(id: string, harness: HarnessId): ResolvedInstance {
		return { key: id, harness, id, home: homeOf(id) };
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
function homeOf(id: string): string {
	return join(homePaths().agentInstance(id), "home");
}
