// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a person can do when a thread's repositories did not open, or its worktrees were deleted. */
import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import {
	InvestigationJobDataSchema,
	type RunWorkspaceRepo,
	type ThreadRoots,
} from "@prismalens/contracts";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { busyReason } from "../../infrastructure/dispatch/checkout-lease.js";
import {
	DispatchService,
	FollowUpRefused,
} from "../../infrastructure/dispatch/dispatch.service.js";
import {
	fromPerson,
	type OpeningJob,
	openingOrigin,
} from "../../infrastructure/dispatch/message-origin.js";
import { rootProgress } from "../../infrastructure/dispatch/root-progress.js";
import {
	keptWorktrees,
	parseWorkspace,
	takeLeases,
} from "../../infrastructure/dispatch/thread-worktrees.js";
import {
	missingWorktrees,
	recreatedNote,
	recreateFrom,
	unreachableReason,
} from "../../infrastructure/dispatch/worktree-gone.js";
import { readSkipped } from "./thread-roots.js";

/** Endings before any agent started, so the saved first message can run again as it was. */
const NOT_OPENED = ["repo_failed", "disk_full"];
const WITHOUT = "you started without it";

const conflict = (message: string) => new ORPCError("CONFLICT", { message });

const ROW = {
	status: true,
	endReason: true,
	workspace: true,
	scheduleId: true,
	repositoryId: true,
	roots: { orderBy: { position: "asc" } },
} as const;

@Injectable()
export class ThreadRootsService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly dispatch: DispatchService,
	) {}

	private async row(id: string) {
		const row = await this.prisma.investigation.findUnique({
			where: { id },
			select: ROW,
		});
		if (!row) throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
		return row;
	}

	async read(id: string): Promise<ThreadRoots> {
		const row = await this.row(id);
		const starting = rootProgress(id);
		const ws =
			row.endReason === "folder_gone" ? parseWorkspace(row.workspace) : null;
		const { gone, unreachable } = ws
			? await missingWorktrees(ws, () => keptWorktrees(this.prisma, id))
			: { gone: [], unreachable: [] };
		return {
			roots: row.roots.map((r) => ({
				memberId: r.memberId,
				name: r.name,
				path: r.path,
				skipped: readSkipped(r.skipped)?.reason ?? null,
				failure: r.failure,
				state: starting?.get(r.memberId) ?? null,
			})),
			gone: (await Promise.all(gone.map(startOf))).map(({ dir, ...from }) => ({
				...from,
				path: dir,
			})),
			unreachable: unreachable.map((r) => r.dir),
			canStartAgain: startable(row),
		};
	}

	/**
	 * The stored first message again, in the same thread. The compare-and-set on the failed row makes
	 * a second press, or a second tab, find it already started.
	 */
	async startAgain(id: string, without: string[] = []): Promise<{ ok: true }> {
		await this.dispatch.withAdmission(id, async () => {
			const row = await this.row(id);
			if (!startable(row))
				throw conflict("This thread is not waiting to start again.");
			const out = new Set(without);
			for (const m of out)
				if (!row.roots.some((r) => r.memberId === m))
					throw new ORPCError("BAD_REQUEST", {
						message: "That repository is not in this thread.",
					});
			// A dock left open in another tab may name one that has opened since.
			const fixed = row.roots.find((r) => out.has(r.memberId) && !r.failure);
			if (fixed)
				throw conflict(
					`${fixed.name} is not what stopped the last start. Look at this thread again.`,
				);
			await this.dispatch.waitForFinish(id);
			const job = await this.prisma.job.findUnique({
				where: { investigationId: id },
				select: { payload: true },
			});
			const saved = InvestigationJobDataSchema.safeParse(
				JSON.parse(job?.payload ?? "null"),
			).data;
			if (!saved?.thread || saved.resume)
				throw conflict(
					"This thread's first message is not stored any more. Send it in a new thread.",
				);
			const { turn: _, ...first } = saved;
			const repos = saved.thread.repos.filter(
				(r) => !r.root || !out.has(r.root.memberId),
			);
			if (!repos.length)
				throw new ORPCError("BAD_REQUEST", {
					message: "A thread needs at least one repository.",
				});
			const left = row.roots
				.filter((r) => out.has(r.memberId) && !r.skipped)
				.map((r) => ({
					memberId: r.memberId,
					skipped: { repo: r.name, reason: WITHOUT },
				}));
			const skipped = [
				...(saved.thread.skipped ?? []),
				...left.map((l) => l.skipped),
			];
			const data: OpeningJob = {
				...first,
				origin: openingOrigin(saved),
				thread: {
					...saved.thread,
					repos,
					...(skipped.length ? { skipped } : {}),
				},
			};
			const checkouts = repos.flatMap((r) =>
				r.root?.checkout ? [r.root.checkout] : [],
			);
			for (const path of checkouts) await this.dispatch.freeCheckout(path);
			await this.prisma
				.$transaction(async (tx) => {
					const { count } = await tx.investigation.updateMany({
						where: { id, status: "failed", endReason: row.endReason },
						data: {
							status: "pending",
							endReason: null,
							error: null,
							completedAt: null,
							stopRequestedAt: null,
						},
					});
					if (!count) throw conflict("This thread already started again.");
					const busy = await takeLeases(tx, checkouts, id);
					if (busy)
						throw conflict(`${busy}: ${await busyReason(tx, busy, id)}`);
					await tx.threadRoot.updateMany({
						where: { threadId: id },
						data: { failure: null },
					});
					for (const l of left)
						await tx.threadRoot.updateMany({
							where: { threadId: id, memberId: l.memberId },
							data: { skipped: JSON.stringify(l.skipped) },
						});
					await this.dispatch.enqueueThreadJob(data, tx);
				})
				.catch(asConflict);
		});
		this.dispatch.startAdmitted(id);
		return { ok: true };
	}

	/** Each deleted worktree again at its own path, from its branch or last commit. */
	async continueInNew(id: string): Promise<{ ok: true }> {
		const row = await this.row(id);
		const ws = parseWorkspace(row.workspace);
		if (row.endReason !== "folder_gone" || !ws)
			throw conflict("This thread's folder is not missing.");
		const { gone, unreachable } = await missingWorktrees(ws, () =>
			keptWorktrees(this.prisma, id),
		);
		if (unreachable.length) throw conflict(unreachableReason(unreachable));
		if (!gone.length) {
			await this.settle(id, "completed");
			return { ok: true };
		}
		const made = await Promise.all(gone.map(startOf));
		const admitted = await this.dispatch
			.resumeInvestigation(
				id,
				fromPerson("Continue in a new worktree."),
				"now",
				"chat",
				[],
				{},
				{ addendum: recreatedNote(made) },
				{
					recreate: made.map(({ dir, branch, head }) => ({
						dir,
						branch,
						head,
					})),
				},
			)
			.catch(asConflict);
		if (!admitted)
			throw conflict("This thread was stopped, or is already working.");
		return { ok: true };
	}

	async stopGone(id: string): Promise<{ ok: true }> {
		await this.row(id);
		await this.settle(id, "cancelled");
		return { ok: true };
	}

	private async settle(
		id: string,
		status: "completed" | "cancelled",
	): Promise<void> {
		await this.prisma.investigation.updateMany({
			where: { id, status: "failed", endReason: "folder_gone" },
			data: { status, endReason: null, error: null },
		});
	}
}

/** An unread repository is never taken for one with nothing to bring back. */
const startOf = (repo: RunWorkspaceRepo) =>
	recreateFrom(repo).catch(() => {
		throw conflict(
			`Git could not read ${repo.url}, so what ${repo.name} held is not known. Check that repository, then try again.`,
		);
	});

const asConflict = (e: unknown): never => {
	throw e instanceof FollowUpRefused ? conflict(e.message) : e;
};

/** A scheduled run starts again from its schedule, never from its thread. */
function startable(row: {
	status: string;
	endReason: string | null;
	workspace: string | null;
	scheduleId: string | null;
	roots: unknown[];
}): boolean {
	return (
		row.status === "failed" &&
		NOT_OPENED.includes(row.endReason ?? "") &&
		!row.workspace &&
		!row.scheduleId &&
		row.roots.length > 0
	);
}
