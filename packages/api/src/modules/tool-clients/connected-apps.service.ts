// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import type { AccessLevel } from "@prismalens/agent-host";
import type {
	SignInView,
	ToolClientEvent,
	ToolClientLimits,
	ToolClientList,
	ToolClient as ToolClientOut,
	ToolClientRequest,
} from "@prismalens/contracts";
import type { ToolClient } from "@prismalens/database";
import { Logger } from "@prismalens/logger";
import { HarnessService } from "../../core/harness/harness.service.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { projectsOf } from "./grant.js";
import { OutsideAdmission } from "./outside-admission.service.js";
import { OutsideAppsService } from "./outside-apps.service.js";
import { outsideApps } from "./outside-switch.js";
import { ENTRY } from "./registration.js";
import type { SignInAddress } from "./sign-in-records.js";
import type { SignInRequest } from "./sign-in-requests.js";

const logger = new Logger({ context: "ConnectedApps" });

/** Connected apps as the person's screens show them. */
@Injectable()
export class ConnectedAppsService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly apps: OutsideAppsService,
		private readonly harness: HarnessService,
		private readonly admission: OutsideAdmission,
	) {}

	async list(): Promise<ToolClientList> {
		const startLimits = await this.startLimits();
		const none = { state: "none" as const, url: null };
		if (!outsideApps.on)
			return {
				enabled: false,
				clients: [],
				requests: [],
				startLimits,
				addresses: { local: none, https: none },
			};
		const rows = await this.prisma.toolClient.findMany({
			where: { removedAt: null },
			orderBy: [{ allowedAt: "desc" }, { id: "asc" }],
		});
		const there = await this.projectsThere();
		return {
			enabled: true,
			clients: await Promise.all(rows.map((row) => this.shown(row, there))),
			requests: await Promise.all(
				this.apps.requests.open().map((r) => this.request(r, startLimits)),
			),
			startLimits,
			addresses: { local: this.door("local"), https: this.door("https") },
		};
	}

	async get(id: string): Promise<ToolClientOut | null> {
		const row = await this.prisma.toolClient.findUnique({ where: { id } });
		return row && this.shown(row, await this.projectsThere());
	}

	async activity(
		id: string,
		cursor: string | undefined,
		limit: number,
	): Promise<{ events: ToolClientEvent[]; next: string | null } | null> {
		const client = await this.prisma.toolClient.findUnique({
			where: { id },
			select: { id: true },
		});
		if (!client) return null;
		// A cursor names a row of this app, so another app's record can't be paged into.
		const from =
			cursor === undefined
				? null
				: await this.prisma.toolClientEvent.findFirst({
						where: { id: cursor, toolClientId: id },
						select: { at: true, id: true },
					});
		if (cursor !== undefined && !from) return { events: [], next: null };
		const rows = await this.prisma.toolClientEvent.findMany({
			where: {
				toolClientId: id,
				...(from
					? {
							OR: [
								{ at: { lt: from.at } },
								{ at: from.at, id: { lt: from.id } },
							],
						}
					: {}),
			},
			orderBy: [{ at: "desc" }, { id: "desc" }],
			take: limit + 1,
			include: { thread: { select: { id: true, title: true } } },
		});
		const page = rows.slice(0, limit);
		return {
			events: page.map((e) => ({
				id: e.id,
				at: e.at.toISOString(),
				by: e.by as ToolClientEvent["by"],
				what: e.what as ToolClientEvent["what"],
				thread: e.thread && { id: e.thread.id, title: e.thread.title ?? "" },
				count: e.count,
				reason: e.reason,
			})),
			next: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
		};
	}

	/** A request of this id, as the person's screens show it. */
	async requestOf(uid: string): Promise<ToolClientRequest | null> {
		const found = this.apps.requests.open().find((r) => r.uid === uid);
		return found ? this.request(found, await this.startLimits()) : null;
	}

	/** What the sign-in page shows in the browser that holds `secret`. */
	async view(
		address: SignInAddress,
		uid: string,
		secret: string | undefined,
		owner: boolean,
	): Promise<SignInView> {
		const request = this.apps.requests.seenBy(address, uid, secret);
		if (!request || request.ended) return { view: "ended" };
		const { name, kind, answer } = request;
		if (request.collected) return { view: "connected", name, kind };
		if (answer)
			return answer.allowed || !request.left
				? {
						view: "continue",
						name,
						kind,
						allowed: answer.allowed,
						continueTo: answer.continueTo,
					}
				: { view: "ended" };
		if (request.ownersBrowser !== owner)
			this.apps.requests.set(request, { ownersBrowser: owner });
		if (owner)
			return {
				view: "answer",
				request: await this.request(request, await this.startLimits()),
			};
		return {
			view: "wait",
			name,
			kind,
			code: request.code,
			expiresAt: request.expiresAt.toISOString(),
		};
	}

	/** What the person runs to add an app, and to sign one in again. Null: that address isn't open. */
	setup(
		kind: ToolClientOut["kind"],
		address: SignInAddress,
	): { url: string; add: string | null; signIn: string | null } | null {
		const url = this.apps.signIn(address)?.resource;
		if (!url) return null;
		if (kind === "claude-code") {
			const signIn = `claude mcp login ${ENTRY}`;
			return {
				url,
				add: `claude mcp add --scope user --transport http ${ENTRY} ${url}\n${signIn}`,
				signIn,
			};
		}
		// Its add signs in by itself; a login after it would ask the person twice.
		if (kind === "codex")
			return {
				url,
				add: `codex mcp add ${ENTRY} --url ${url}`,
				signIn: `codex mcp login ${ENTRY}`,
			};
		return { url, add: null, signIn: null };
	}

	/** The level the person's own next thread would get. Unknown reads as the lowest. */
	private async startLimits(): Promise<ToolClientLimits> {
		let level: AccessLevel = "supervised";
		try {
			const chosen = await this.harness.resolveSelection(
				{},
				{ personStarted: true },
			);
			if (chosen.runnable)
				level = (await this.harness.effectiveChoice(chosen.harness))
					.accessLevel;
		} catch (error) {
			logger.warn("Could not read the level new threads start at", error);
		}
		return { scope: "work", level, projects: null };
	}

	private async projectsThere(): Promise<ReadonlySet<string>> {
		const rows = await this.prisma.repository.findMany({
			where: { removedAt: null },
			select: { id: true },
		});
		return new Set(rows.map((r) => r.id));
	}

	private async shown(
		row: ToolClient,
		there: ReadonlySet<string>,
	): Promise<ToolClientOut> {
		return {
			id: row.id,
			name: row.name,
			kind: row.kind as ToolClientOut["kind"],
			state: row.offAt ? "off" : "connected",
			offReason: row.offReason as ToolClientOut["offReason"],
			offAt: row.offAt?.toISOString() ?? null,
			limits: limitsOf(row, there),
			address: row.address as SignInAddress,
			through: this.through(row.address as SignInAddress),
			allowedAt: row.allowedAt.toISOString(),
			lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
			running: (await this.admission.running(row.id)).length,
		};
	}

	private async request(
		r: SignInRequest,
		start: ToolClientLimits,
	): Promise<ToolClientRequest> {
		const clientId =
			(await this.apps.signIn(r.address)?.clientOf(r.registration)) ?? null;
		const before =
			clientId &&
			(await this.prisma.toolClient.findUnique({ where: { id: clientId } }));
		const name = before ? before.name : r.name;
		const same = await this.prisma.toolClient.count({
			where: {
				offAt: null,
				OR: [{ name }, { claimedName: r.name }],
				...(clientId ? { id: { not: clientId } } : {}),
			},
		});
		return {
			id: r.uid,
			name,
			kind: r.kind,
			state: r.answer ? "allowed" : "asking",
			clientId,
			limits: before ? limitsOf(before, await this.projectsThere()) : start,
			through: this.through(r.address),
			returnsTo: r.returnsTo,
			needsCode: !r.ownersBrowser,
			nameInUse: same > 0,
			askedAt: r.askedAt.toISOString(),
			expiresAt: r.expiresAt.toISOString(),
		};
	}

	private through(address: SignInAddress): string {
		const origin = this.apps.signIn(address)?.origin;
		return origin ? new URL(origin).host : "";
	}

	private door(address: SignInAddress) {
		const url = this.apps.signIn(address)?.resource ?? null;
		if (url) return { state: "open" as const, url };
		const taken = address === "local" && this.apps.state === "port_taken";
		return { state: taken ? ("port_taken" as const) : ("none" as const), url };
	}
}

/** Leaves out projects that are gone; none left means it reaches none, never all. */
function limitsOf(
	row: ToolClient,
	there: ReadonlySet<string>,
): ToolClientLimits {
	return {
		scope: row.scope as ToolClientLimits["scope"],
		level: row.level as AccessLevel,
		projects: projectsOf(row.projects)?.filter((id) => there.has(id)) ?? null,
	};
}
