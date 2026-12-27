// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ThreadBatchCount,
	ThreadBatchResult,
	ThreadFeed,
} from "@prismalens/wire";
import type { Prisma } from "../../../src/store/index.js";
import type { ScenarioApp } from "./scenario-app.js";

export type ThreadData = Partial<Prisma.ThreadUncheckedCreateInput>;

/** The batch routes and stored-thread fixtures the thread batch specs share (#1334 L16). */
export function batchHelpers(pl: ScenarioApp) {
	const db = () => pl.prisma();

	const send = async (path: string, body: unknown) => {
		const res = await pl.fetchAs("POST", path, body);
		return {
			status: res.status,
			body: (await res.json()) as { message?: string },
		};
	};
	const ok = async <T>(path: string, body: unknown = {}): Promise<T> => {
		const res = await send(path, body);
		if (res.status !== 200)
			throw new Error(
				`POST ${path} → ${res.status}: ${JSON.stringify(res.body)}`,
			);
		return res.body as T;
	};

	const count = (action: string, target: { ids?: string[]; filter?: object }) =>
		ok<ThreadBatchCount>("/threads/batch/count", { action, ...target });
	const apply = (batchId: string) =>
		ok<ThreadBatchResult>(`/threads/batch/${batchId}/apply`);
	const undo = (batchId: string) =>
		ok<{ batchId: string; restored: number }>(`/threads/batch/${batchId}/undo`);
	const run = async (action: string, ids: string[]) =>
		apply((await count(action, { ids })).batchId);

	/** A stored thread with no run behind it. */
	const thread = async (data: ThreadData = {}) =>
		(await db()).thread.create({
			data: {
				status: "completed",
				title: "A thread",
				harness: "claude-code",
				lastTurnOutcome: "answered",
				...data,
			},
		});
	const row = async (id: string) =>
		(await db()).thread.findUnique({ where: { id } });
	const feedIds = async () =>
		(await pl.api<ThreadFeed>("/threads/feed?limit=100")).units
			.flatMap((u) => u.threads)
			.map((t) => t.id)
			.sort();

	const clear = async () => {
		const prisma = await db();
		await prisma.threadBatch.deleteMany();
		await prisma.threadMessage.deleteMany();
		await prisma.pendingAction.deleteMany();
		await prisma.treeAllowance.deleteMany();
		await prisma.toolAsk.deleteMany();
		await prisma.job.deleteMany();
		await prisma.attachment.deleteMany();
		await prisma.composerDraft.deleteMany();
		await prisma.setting.deleteMany({ where: { key: "threads.tree" } });
		await prisma.thread.updateMany({ data: { parentId: null } });
		await prisma.thread.deleteMany();
	};

	return { db, send, ok, count, apply, undo, run, thread, row, feedIds, clear };
}

/** Outcomes keyed by thread id, without titles. */
export const outcomes = (result: ThreadBatchResult) =>
	Object.fromEntries(
		result.outcomes.map((o) => [
			o.id,
			o.reason === undefined ? o.outcome : `${o.outcome}: ${o.reason}`,
		]),
	);
