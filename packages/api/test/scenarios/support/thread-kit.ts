// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prismalens/database";
import type { ScenarioApp } from "./scenario-app.js";
import { type ToolAnswer, toolClient } from "./tool-client.js";

const TS = "2026-12-01T10:00:00.000Z";

export interface Step {
	seq: number;
	text: string;
	path?: string[];
	toolCalls?: {
		toolCallId: string;
		name: string;
		args: Record<string, unknown>;
	}[];
	branchId?: string;
	foldedBy?: string;
}

/**
 * Threads written as a finished run leaves them, and the thread tools as an agent calls them: over
 * the run's own address, one lease per caller.
 */
export function threadKit(pl: ScenarioApp) {
	const clients = new Map<string, Awaited<ReturnType<typeof toolClient>>>();

	async function project(name: string): Promise<string> {
		const added = await pl.api<{ id: string }>("/repositories/source", {
			method: "POST",
			body: { source: pl.localRepo(`${name}-${randomUUID().slice(0, 6)}`) },
		});
		return added.id;
	}

	async function thread(
		title: string | null,
		data: Partial<Prisma.InvestigationUncheckedCreateInput> = {},
	): Promise<string> {
		const row = await (await pl.prisma()).investigation.create({
			data: {
				kind: "chat",
				status: "completed",
				title,
				harness: "claude-code",
				model: "opus",
				lastActivityAt: new Date(),
				...data,
			},
		});
		return row.id;
	}

	const set = async (
		id: string,
		data: Prisma.InvestigationUncheckedUpdateInput,
	) => (await pl.prisma()).investigation.update({ where: { id }, data });

	/** Events as the engine stores them, one per seq on a branch. */
	async function events(
		threadId: string,
		rows: {
			seq: number;
			branchId?: string;
			foldedBy?: string;
			event: object;
		}[],
	): Promise<void> {
		const db = await pl.prisma();
		for (const r of rows) {
			const branchId = r.branchId ?? "run";
			await db.investigationEvent.create({
				data: {
					investigationId: threadId,
					seq: r.seq,
					branchId,
					foldedBy: r.foldedBy ?? null,
					event: JSON.stringify({
						runId: threadId,
						branchId,
						path: [],
						seq: r.seq,
						ts: TS,
						...r.event,
					}),
				},
			});
		}
	}

	const steps = (threadId: string, rows: Step[]) =>
		events(
			threadId,
			rows.map(({ seq, branchId, foldedBy, text, path, toolCalls }) => ({
				seq,
				branchId,
				foldedBy,
				event: {
					kind: "agent_step",
					text,
					path: path ?? [],
					toolCalls: toolCalls ?? [],
				},
			})),
		);

	async function call(
		runId: string,
		name: string,
		args: Record<string, unknown> = {},
	): Promise<ToolAnswer> {
		const client = clients.get(runId) ?? (await toolClient(pl, runId));
		clients.set(runId, client);
		return client(name, args);
	}

	return { project, thread, set, events, steps, call };
}

/** The first 8 characters a thread goes by. */
export const short = (id: string) => id.slice(0, 8);
