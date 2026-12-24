// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Starts and sends of a connected app against the whole app, and what they leave in its database. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../../test/scenarios/support/scenario-app.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { AccessLevel } from "@prismalens/agent-host";
import { date } from "../../../core/clock.js";
import type {
	Admitted,
	NotAdmitted,
	SendArgs,
	StartArgs,
} from "../../thread-tools/caller.js";
import { OutsideAdmission } from "../outside-admission.service.js";
import type { ToolClientLimits } from "../tool-clients.service.js";
import { LIMITS, prisma } from "./outside-apps.js";
import { api, connected, here, pl } from "./owner.js";

export interface Caller {
	clientId: string;
	signInId: string;
}

export type Answered = Admitted | NotAdmitted;

export function resolved<T>(token: unknown): T {
	const found = pl.resolve<T>(token);
	if (!found) throw new Error("the app does not provide it");
	return found;
}

export const admission = () => resolved<OutsideAdmission>(OutsideAdmission);

/** A connected app that may work everywhere, at Auto unless said. */
export async function caller(
	limits: Partial<ToolClientLimits> = {},
	name = "Claude Code",
): Promise<Caller> {
	const { rowId } = await connected(here, {
		limits: { ...LIMITS, ...limits },
		name,
	});
	const { signInId } = await prisma.toolClient.findUniqueOrThrow({
		where: { id: rowId },
	});
	if (!signInId) throw new Error("the app is not signed in");
	return { clientId: rowId, signInId };
}

export const startAs = (
	who: Caller,
	input: Partial<StartArgs> = {},
	requestId: string = randomUUID(),
): Promise<Answered> =>
	admission().start(
		who,
		{ projectId: null, text: "Look at the pool", ...input },
		requestId,
	);

export const sendAs = (
	who: Caller,
	threadId: string,
	input: Partial<SendArgs> = {},
	requestId: string = randomUUID(),
): Promise<Answered> =>
	admission().send(
		who,
		{ text: "Also check the queue", ...input, threadId },
		requestId,
	);

/** The thread an admitted call answers with; throws the refusal of one that wasn't. */
export function threadOf(answer: Answered): string {
	if (!("state" in answer))
		throw new Error(`not admitted: ${JSON.stringify(answer)}`);
	return answer.threadId;
}

export const setLimits = async (
	who: Caller,
	limits: Partial<ToolClientLimits>,
): Promise<void> => {
	const answer = await api("PATCH", `/tool-clients/apps/${who.clientId}`, {
		limits: { ...LIMITS, ...limits },
	});
	if (answer.status !== 200)
		throw new Error(`limits answered ${JSON.stringify(answer)}`);
};

/** The apps a file connected once, as if just connected: nothing running, no request or activity, their first limits. */
export async function asNew(...apps: Caller[]): Promise<void> {
	const turns = { status: { in: ["pending", "running"] } };
	await prisma.job.updateMany({ where: turns, data: { status: "cancelled" } });
	await prisma.investigation.updateMany({
		where: turns,
		data: { status: "cancelled", liveTurn: null, completedAt: date() },
	});
	await prisma.checkoutLease.deleteMany({});
	await prisma.toolClientRequest.deleteMany({});
	for (const app of apps) await setLimits(app, {});
	await prisma.toolClientEvent.deleteMany({});
}

/** A thread whose last turn has ended, at the given stored level. */
export async function restingThread(
	accessLevel: AccessLevel | string | null = "supervised",
	repositoryId: string | null = null,
): Promise<string> {
	const row = await prisma.investigation.create({
		data: {
			kind: "chat",
			status: "completed",
			title: "The person's thread",
			harness: "claude-code",
			triggerType: "manual",
			completedAt: date(),
			accessLevel,
			repositoryId,
			workspace: JSON.stringify({
				layout: "unmapped",
				cwd: tmpdir(),
				repos: [],
			}),
		},
	});
	return row.id;
}

/** What the app's activity says it did or was refused, oldest first. */
export async function activityOf(who: Caller) {
	const rows = await prisma.toolClientEvent.findMany({
		where: {
			toolClientId: who.clientId,
			what: { in: ["started", "sent", "denied"] },
		},
		orderBy: { at: "asc" },
	});
	return rows.map((r) => ({
		what: r.what,
		threadId: r.threadId,
		reason: r.reason,
		count: r.count,
	}));
}

/** Every thread, turn, request and `started`/`sent` line there is: equal before and after a call that left nothing. */
export async function everything() {
	const [threads, jobs, requests, lines] = await Promise.all([
		prisma.investigation.findMany({
			orderBy: { id: "asc" },
			select: {
				id: true,
				status: true,
				liveTurn: true,
				accessLevel: true,
				toolClientId: true,
				completedAt: true,
				settledAt: true,
				teardownAt: true,
			},
		}),
		prisma.job.findMany({
			orderBy: { id: "asc" },
			select: { investigationId: true, status: true, payload: true },
		}),
		prisma.toolClientRequest.findMany({ orderBy: { id: "asc" } }),
		prisma.toolClientEvent.findMany({
			where: { what: { in: ["started", "sent"] } },
			orderBy: { id: "asc" },
		}),
	]);
	return { threads, jobs, requests, lines };
}

/** The turn waiting for an agent in a thread, or null. */
export async function queuedTurn(threadId: string) {
	const job = await prisma.job.findUnique({
		where: { investigationId: threadId },
	});
	return job?.status === "pending"
		? (JSON.parse(job.payload) as {
				accessLevel?: string;
				chat?: { text: string };
				resume?: { text: string };
			})
		: null;
}
