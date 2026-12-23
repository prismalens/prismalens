// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import type { AccessLevel } from "@prismalens/agent-host";
import type { Prisma, ToolClient } from "@prismalens/database";
import { date } from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	may,
	type Refusal,
	type ToolClientAction,
	type ToolClientTarget,
	type Verdict,
} from "./grant.js";

export interface ToolClientLimits {
	scope: "view" | "work";
	level: AccessLevel;
	/** Null: every project, and threads with none. Empty: no project. */
	projects: string[] | null;
}

export type OffReason = "disconnected" | "unused" | "token_reused" | "reset";

export type ToolClientEventInput = {
	by: "app" | "person" | "prismalens";
	threadId?: string | null;
} & (
	| {
			what:
				| "connected"
				| "limits_changed"
				| "read"
				| "started"
				| "sent"
				| "stopped"
				| "organized";
	  }
	| { what: "disconnected"; reason: OffReason }
	| { what: "denied"; reason: Refusal }
);

type Tx = Prisma.TransactionClient;

export const CLIENT_NAME_MAX = 40;
export const EVENT_DAYS = 90;
export const EVENTS_PER_CLIENT = 5_000;
const HOUR_MS = 3_600_000;

/** One line of what an app calls itself: no control or direction-changing characters, never cut inside one. */
export function cleanName(raw: string): string {
	const line = raw
		.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
		.replace(/\p{C}/gu, "")
		.replace(/\s+/g, " ")
		.trim();
	const parts = [...new Intl.Segmenter().segment(line)].map((s) => s.segment);
	let name = "";
	for (const part of parts) {
		if (name.length + part.length > CLIENT_NAME_MAX) break;
		name += part;
	}
	return name.trim() || "Unnamed app";
}

/** The apps a person connected: what each may do, and the record of what it did. */
@Injectable()
export class ToolClientsService {
	constructor(private readonly prisma: PrismaService) {}

	/**
	 * An app collected a sign-in the person allowed. With `id` it takes that app's row over: the
	 * person's name for it stays, and every earlier sign-in of it ends.
	 */
	async connect(app: {
		id: string | null;
		claimedName: string;
		kind: "claude-code" | "codex" | "other";
		address: "local" | "https";
		limits: ToolClientLimits;
		signInId: string;
	}): Promise<ToolClient> {
		const now = date();
		const claimedName = cleanName(app.claimedName);
		return this.prisma.$transaction(async (tx) => {
			const fields = {
				...(await stored(tx, app.limits)),
				claimedName,
				kind: app.kind,
				address: app.address,
				signInId: app.signInId,
				allowedAt: now,
				lastUsedAt: null,
				offAt: null,
				offReason: null,
				removedAt: null,
			};
			if (app.id) await endSignIns(tx, app.id, app.signInId);
			const client = app.id
				? await tx.toolClient.update({ where: { id: app.id }, data: fields })
				: await tx.toolClient.create({
						data: { ...fields, name: claimedName },
					});
			await record(tx, client.id, { what: "connected", by: "person" }, now);
			return client;
		});
	}

	async rename(id: string, name: string): Promise<ToolClient> {
		return this.prisma.toolClient.update({
			where: { id },
			data: { name: cleanName(name) },
		});
	}

	async setLimits(id: string, limits: ToolClientLimits): Promise<ToolClient> {
		return this.prisma.$transaction(async (tx) => {
			const client = await tx.toolClient.update({
				where: { id },
				data: await stored(tx, limits),
			});
			await record(tx, id, { what: "limits_changed", by: "person" }, date());
			return client;
		});
	}

	/** Its next call is refused from the moment this commits. False: it was already off. */
	async turnOff(
		id: string,
		reason: OffReason,
		by: "person" | "prismalens",
	): Promise<boolean> {
		const now = date();
		return this.prisma.$transaction(async (tx) => {
			const { count } = await tx.toolClient.updateMany({
				where: { id, offAt: null },
				data: { offAt: now, offReason: reason, signInId: null },
			});
			if (count === 0) return false;
			await endSignIns(tx, id, null);
			await record(tx, id, { what: "disconnected", reason, by }, now);
			return true;
		});
	}

	/** Hides an app that is off, or shows it again. False: it is still connected, or not there. */
	async setRemoved(id: string, removed: boolean): Promise<boolean> {
		const { count } = await this.prisma.toolClient.updateMany({
			where: { id, offAt: { not: null } },
			data: { removedAt: removed ? date() : null },
		});
		return count > 0;
	}

	/** `may` with the grant as stored now; a refusal goes into the app's record. */
	async check(
		id: string,
		signInId: string,
		action: ToolClientAction,
		target: ToolClientTarget | null,
		threadId: string | null = null,
	): Promise<Verdict> {
		const now = date();
		return this.prisma.$transaction(async (tx) => {
			const grant = await tx.toolClient.findUnique({ where: { id } });
			if (!grant) return { ok: false, code: "off" };
			const verdict = may(grant, signInId, action, target, now);
			if (!verdict.ok) {
				// A thread it may not know of isn't named: the person would read that it reached one.
				const named = verdict.code === "not_found" ? null : threadId;
				await record(
					tx,
					id,
					{ what: "denied", reason: verdict.code, by: "app", threadId: named },
					now,
				);
			}
			return verdict;
		});
	}

	/** Drops what is past its age, and each app's oldest beyond its share. */
	async pruneEvents(): Promise<void> {
		const oldest = new Date(date().getTime() - EVENT_DAYS * 24 * HOUR_MS);
		await this.prisma.toolClientEvent.deleteMany({
			where: { at: { lt: oldest } },
		});
		const clients = await this.prisma.toolClient.findMany({
			select: { id: true },
		});
		for (const { id } of clients) {
			const over = await this.prisma.toolClientEvent.findMany({
				where: { toolClientId: id },
				orderBy: [{ at: "desc" }, { id: "desc" }],
				skip: EVENTS_PER_CLIENT,
				select: { id: true },
			});
			for (let i = 0; i < over.length; i += 500)
				await this.prisma.toolClientEvent.deleteMany({
					where: { id: { in: over.slice(i, i + 500).map((e) => e.id) } },
				});
		}
	}
}

/** The limits as columns; refused when a project is gone, so a typo never reads as a choice. */
async function stored(tx: Tx, { scope, level, projects }: ToolClientLimits) {
	const ids = projects && [...new Set(projects)];
	if (ids?.length) {
		const found = await tx.repository.count({
			where: { id: { in: ids }, removedAt: null },
		});
		if (found !== ids.length)
			throw new ORPCError("UNPROCESSABLE_CONTENT", {
				message: "One of these projects is gone",
			});
	}
	return { scope, level, projects: ids && JSON.stringify(ids) };
}

/** Its codes and tokens stop working; its registration, which holds no sign-in, stays. */
async function endSignIns(
	tx: Tx,
	toolClientId: string,
	except: string | null,
): Promise<void> {
	await tx.toolClientRecord.deleteMany({
		where: {
			toolClientId,
			signInId: except === null ? { not: null } : { notIn: [except] },
		},
	});
}

/**
 * Writes one line of an app's record. Call it in the transaction of the act itself. Reads of one
 * thread and equal refusals share a row for the hour, so a waiting app doesn't fill the record.
 */
export async function record(
	tx: Tx,
	toolClientId: string,
	event: ToolClientEventInput,
	at: Date,
): Promise<void> {
	const threadId = event.threadId ?? null;
	const reason = "reason" in event ? event.reason : null;
	const row = {
		toolClientId,
		at,
		by: event.by,
		what: event.what,
		threadId,
		reason,
	};
	if (event.what !== "read" && event.what !== "denied") {
		await tx.toolClientEvent.create({ data: row });
		return;
	}
	const hour = Math.floor(at.getTime() / HOUR_MS);
	const mergeKey = [hour, event.what, threadId ?? "", reason ?? ""].join("|");
	await tx.toolClientEvent.upsert({
		where: { toolClientId_mergeKey: { toolClientId, mergeKey } },
		create: { ...row, mergeKey },
		update: { at, count: { increment: 1 } },
	});
}
