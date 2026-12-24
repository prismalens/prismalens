// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The thread tools as a connected app calls them: over its own address, with its own token. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../../test/scenarios/support/scenario-app.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { Prisma } from "@prismalens/database";
import { DATA_NOTE, resultValue } from "@prismalens/integrations/harness";
import { date } from "../../../core/clock.js";
import type { ToolClientLimits } from "../tool-clients.service.js";
import { LIMITS, mcp, prisma, type Side } from "./outside-apps.js";
import { api, connected, here } from "./owner.js";

export type App = Awaited<ReturnType<typeof connected>>;

export const newApp = (
	limits: Partial<ToolClientLimits> = {},
	name?: string,
	side: Side = here,
) => connected(side, { limits: { ...LIMITS, ...limits }, name });

const rpc = (side: Side, access: string, method: string, params: object) =>
	mcp(
		side,
		access,
		{},
		JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
	);

export interface ListedTool {
	name: string;
	annotations?: { readOnlyHint?: boolean };
}

export async function toolsOf(app: App): Promise<ListedTool[]> {
	const reply = await rpc(app.side, app.access, "tools/list", {});
	return reply.json.result.tools;
}

/** The whole HTTP reply, for a call whose status is what matters. */
export const rawCall = (app: App, name: string, args: object = {}) =>
	rpc(app.side, app.access, "tools/call", { name, arguments: args });

export interface Told {
	isError: boolean;
	/** The answer without the note on where it came from. */
	text: string;
	/** The code of a refusal; null when the answer is no failure. */
	error: string | null;
}

/** What the app is told, in the three ways a test asks about it. */
export async function call(
	app: App,
	name: string,
	args: object = {},
): Promise<Told> {
	const reply = await rawCall(app, name, args);
	const result = reply.json?.result;
	if (!result)
		throw new Error(`${name} answered ${reply.status}: ${reply.text}`);
	const said: string = result.content[0].text;
	const text = said.replace(`${DATA_NOTE}\n`, "");
	let error: string | null = null;
	if (text.startsWith("{"))
		error = String(resultValue(said).error ?? "") || null;
	return { isError: result.isError === true, text, error };
}

export const newId = () => `req-${randomUUID()}`;

/** Changes the app's limits as the person does. */
export async function limit(
	app: App,
	limits: Partial<ToolClientLimits>,
): Promise<void> {
	const answer = await api("PATCH", `/tool-clients/apps/${app.rowId}`, {
		limits: { ...LIMITS, ...limits },
	});
	if (answer.status !== 200)
		throw new Error(`limits answered ${JSON.stringify(answer)}`);
}

/** A thread no agent works in: at rest unless the data says otherwise. */
export async function thread(
	title: string,
	data: Partial<Prisma.InvestigationUncheckedCreateInput> = {},
): Promise<string> {
	const row = await prisma.investigation.create({
		data: {
			kind: "chat",
			status: "completed",
			title,
			harness: "claude-code",
			triggerType: "manual",
			completedAt: date(),
			lastActivityAt: date(),
			accessLevel: "supervised",
			workspace: JSON.stringify({
				layout: "unmapped",
				cwd: tmpdir(),
				repos: [],
			}),
			...data,
		},
	});
	return row.id;
}

/** Names the turn a thread runs now; a second call gives it a newer one. */
export async function turn(id: string, turnId: string): Promise<void> {
	const payload = JSON.stringify({ investigationId: id, turn: { id: turnId } });
	await prisma.investigation.update({
		where: { id },
		data: { status: "running", completedAt: null },
	});
	await prisma.job.upsert({
		where: { investigationId: id },
		create: {
			investigationId: id,
			payload,
			status: "running",
			claimedAt: date(),
		},
		update: { payload, status: "running" },
	});
}

/** A thread whose turn runs with no agent behind it: a stop ends it at once. */
export async function runningThread(
	title: string,
	data: Partial<Prisma.InvestigationUncheckedCreateInput> = {},
): Promise<string> {
	const id = await thread(title, data);
	await turn(id, `turn-${id}`);
	return id;
}

export const statusOf = async (id: string) =>
	(await prisma.investigation.findUniqueOrThrow({ where: { id } })).status;

/** The whole ids of the threads an answer links to, in its order. */
export const linkedIn = (text: string) =>
	[...text.matchAll(/\/threads\/([0-9a-f-]{36})/g)].map((m) => m[1] as string);

/** The app's activity, oldest first, without how it was connected. */
export async function linesOf(app: App) {
	const rows = await prisma.toolClientEvent.findMany({
		where: {
			toolClientId: app.rowId,
			what: { in: ["read", "started", "sent", "stopped", "denied"] },
		},
		orderBy: [{ at: "asc" }, { id: "asc" }],
	});
	return rows.map(({ what, threadId, reason, count }) => ({
		what,
		threadId,
		reason,
		count,
	}));
}
