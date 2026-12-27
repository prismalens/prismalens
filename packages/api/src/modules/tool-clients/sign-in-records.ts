// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { ACCESS_LEVELS } from "@prismalens/agent-host";
import {
	type ToolClientKind,
	ToolClientKindSchema,
} from "@prismalens/contracts";
import type { Prisma } from "@prismalens/database";
import { type Adapter, type AdapterPayload, errors } from "oidc-provider";
import { z } from "zod";
import { date } from "../../core/clock.js";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { unusedAt } from "./grant.js";
import { MinuteLimit } from "./minute-limit.js";
import type {
	ToolClientLimits,
	ToolClientsService,
	Tx,
} from "./tool-clients.service.js";

export type SignInAddress = "local" | "https";

/** How long a request waits for the person, and an answer for the app to collect it. */
export const REQUEST_SECONDS = 5 * 60;
export const REQUESTS_MAX = 10;
/** Registrations no one has allowed yet. */
export const UNUSED_REGISTRATIONS_MAX = 100;
export const UNUSED_REGISTRATION_SECONDS = 60 * 60;
/** Codes and tokens we never gave out, looked up a minute. */
const UNKNOWN_LOOKUPS_PER_MINUTE = 300;
const KNOWN_MAX = 2_000;

/** What the person allowed, held until the app collects it. Not one of the library's kinds. */
const ALLOWED = "Allowed";
const AllowedSchema = z.object({
	clientId: z.string(),
	claimedName: z.string(),
	kind: ToolClientKindSchema,
	scope: z.enum(["view", "work"]),
	level: z.enum(ACCESS_LEVELS),
	projects: z.array(z.string()).nullable(),
});

export interface Allowed {
	/** The app's registration. */
	clientId: string;
	claimedName: string;
	kind: ToolClientKind;
	limits: ToolClientLimits;
}

const hashOf = (id: string): string =>
	createHash("sha256").update(id).digest("hex");

const inSeconds = (seconds: number): Date =>
	new Date(date().getTime() + seconds * 1000);

const TOKENS = new Set(["AuthorizationCode", "AccessToken", "RefreshToken"]);
/** Work once; seen again, they were copied. */
const ONCE = new Set(["AuthorizationCode", "RefreshToken"]);

/**
 * The sign-in server's records of one address. Stored are only hashes of codes and tokens, and a
 * token is never written for a sign-in that is off: the check and the write are one transaction.
 */
export class SignInRecords {
	/** Hashes of codes and tokens we gave out, so a flood of made-up ones never holds up a real app. */
	private readonly known = new Set<string>();
	private readonly unknownLookups = new MinuteLimit(UNKNOWN_LOOKUPS_PER_MINUTE);

	constructor(
		private readonly address: SignInAddress,
		private readonly prisma: PrismaService,
		private readonly clients: ToolClientsService,
		/** Told once the app has its sign-in. */
		private readonly collected: (signInId: string) => void = () => {},
	) {}

	readonly adapter = (kind: string): Adapter => ({
		upsert: (id, payload, seconds) => this.upsert(kind, id, payload, seconds),
		find: (id) => this.find(kind, id),
		consume: (id) => this.consume(kind, id),
		destroy: async (id) => {
			await this.prisma.toolClientRecord.deleteMany({
				where: { address: this.address, kind, hash: hashOf(id) },
			});
		},
		// Only an app giving its own sign-in back gets here; reuse is dealt with in `find`.
		revokeByGrantId: async (signInId) => {
			await this.clients.endSignIn(signInId, "disconnected", "app");
		},
		// Asked only for a sign-in tied to a browser session, or for device codes. We have neither.
		findByUid: async () => undefined,
		findByUserCode: async () => undefined,
	});

	/** The person's yes, for the app to collect. `signInId` is the library's grant, saved before. */
	async allow(signInId: string, allowed: Allowed): Promise<void> {
		const { limits, ...app } = allowed;
		await this.prisma.toolClientRecord.create({
			data: {
				...this.key(ALLOWED, signInId),
				signInId,
				payload: JSON.stringify({ ...app, ...limits }),
				expiresAt: inSeconds(REQUEST_SECONDS),
			},
		});
	}

	private key(kind: string, id: string) {
		return { address: this.address, kind, hash: hashOf(id) };
	}

	private remember(id: string): void {
		const hash = hashOf(id);
		this.known.delete(hash);
		this.known.add(hash);
		if (this.known.size > KNOWN_MAX)
			for (const oldest of this.known) {
				this.known.delete(oldest);
				break;
			}
	}

	private async upsert(
		kind: string,
		id: string,
		payload: AdapterPayload,
		seconds: number | undefined,
	): Promise<void> {
		const row = {
			payload: JSON.stringify(withoutOwnId(kind, id, payload)),
			expiresAt: seconds === undefined ? null : inSeconds(seconds),
		};
		const key = this.key(kind, id);
		const put = (
			tx: Tx,
			more: Partial<Prisma.ToolClientRecordUncheckedCreateInput> = {},
		) =>
			tx.toolClientRecord.upsert({
				where: { address_kind_hash: key },
				create: { ...key, ...row, ...more },
				update: { ...row, ...more },
			});
		await this.prisma.$transaction(async (tx) => {
			if (kind === "Client") {
				await this.makeRoom(tx);
				await put(tx, { expiresAt: inSeconds(UNUSED_REGISTRATION_SECONDS) });
			} else if (kind === "Interaction") {
				await this.refuseTooMany(tx, key.hash);
				await put(tx);
			} else if (kind === "Session") {
				await put(tx);
			} else if (kind === "Grant") {
				// It outlives its first minutes only when the app collects it.
				await put(tx, { signInId: id, expiresAt: inSeconds(REQUEST_SECONDS) });
			} else if (kind === "AuthorizationCode") {
				const signInId = payload.grantId ?? "";
				if (!(await this.allowed(tx, signInId))) throw ended();
				await put(tx, { signInId });
			} else if (TOKENS.has(kind)) {
				const signInId = payload.grantId ?? "";
				const client = await live(tx, signInId);
				if (!client) throw ended();
				await put(tx, { signInId, toolClientId: client.id });
			} else throw new Error(`The sign-in server keeps no ${kind}`);
		});
		if (TOKENS.has(kind)) this.remember(id);
	}

	private async find(
		kind: string,
		id: string,
	): Promise<AdapterPayload | undefined> {
		const key = this.key(kind, id);
		if (
			TOKENS.has(kind) &&
			!this.known.has(key.hash) &&
			!this.unknownLookups.take()
		)
			throw tooMany();
		const row = await this.prisma.toolClientRecord.findUnique({
			where: { address_kind_hash: key },
		});
		if (!row || (row.expiresAt && row.expiresAt <= date())) return undefined;
		if (row.usedAt) {
			if (row.signInId) await this.reused(row.signInId);
			return undefined;
		}
		if (TOKENS.has(kind)) this.remember(id);
		return withOwnId(kind, id, JSON.parse(row.payload) as AdapterPayload);
	}

	/** One of two that arrive at once gets through; the other ends the sign-in for both. */
	private async consume(kind: string, id: string): Promise<void> {
		if (!ONCE.has(kind)) throw new Error(`A ${kind} is not used up`);
		const key = this.key(kind, id);
		const got = await this.prisma.$transaction(async (tx) => {
			const row = await tx.toolClientRecord.findUnique({
				where: { address_kind_hash: key },
			});
			if (!row?.signInId) return { ok: false, signInId: null };
			const { signInId } = row;
			const { count } = await tx.toolClientRecord.updateMany({
				where: { ...key, usedAt: null },
				data: { usedAt: date() },
			});
			if (count === 0) return { ok: false, signInId };
			if (kind === "AuthorizationCode") {
				const collected = await this.collect(tx, signInId);
				return collected
					? { ok: true, signInId, replaced: collected.replaced }
					: { ok: false, signInId: null };
			}
			const client = await live(tx, signInId);
			if (!client) return { ok: false, signInId: null };
			await tx.toolClient.update({
				where: { id: client.id },
				data: { lastUsedAt: date() },
			});
			return { ok: true, signInId };
		});
		if (got.ok) {
			if (got.replaced)
				await this.clients.noteEnded(got.replaced, "disconnected");
			if (kind === "AuthorizationCode" && got.signInId)
				this.collected(got.signInId);
			return;
		}
		if (got.signInId) await this.reused(got.signInId);
		throw ended();
	}

	private async reused(signInId: string): Promise<void> {
		await this.clients.endSignIn(signInId, "token_reused", "prismalens");
	}

	private async allowed(tx: Tx, signInId: string) {
		const row = await tx.toolClientRecord.findUnique({
			where: { address_kind_hash: this.key(ALLOWED, signInId) },
		});
		if (!row?.expiresAt || row.expiresAt <= date()) return null;
		return AllowedSchema.parse(JSON.parse(row.payload));
	}

	/** The app is connected from here on, with what the person allowed. */
	private async collect(
		tx: Tx,
		signInId: string,
	): Promise<{ replaced: string | null } | null> {
		const allowed = await this.allowed(tx, signInId);
		if (!allowed) return null;
		const registration = this.key("Client", allowed.clientId);
		const app = await tx.toolClientRecord.findUnique({
			where: { address_kind_hash: registration },
		});
		if (!app) return null;
		const earlier = app.toolClientId
			? await tx.toolClient.findUnique({
					where: { id: app.toolClientId },
					select: { signInId: true },
				})
			: null;
		const client = await this.clients.connectIn(tx, {
			id: app.toolClientId,
			claimedName: allowed.claimedName,
			kind: allowed.kind,
			address: this.address,
			limits: {
				scope: allowed.scope,
				level: allowed.level,
				projects: allowed.projects,
			},
			signInId,
		});
		const toolClientId = client.id;
		await tx.toolClientRecord.update({
			where: { address_kind_hash: registration },
			data: { toolClientId, expiresAt: null },
		});
		await tx.toolClientRecord.update({
			where: { address_kind_hash: this.key("Grant", signInId) },
			data: { toolClientId, expiresAt: null },
		});
		await tx.toolClientRecord.updateMany({
			where: { signInId, toolClientId: null },
			data: { toolClientId },
		});
		await tx.toolClientRecord.delete({
			where: { address_kind_hash: this.key(ALLOWED, signInId) },
		});
		return { replaced: earlier?.signInId ?? null };
	}

	/** The connected app a registration belongs to, if it ever was one. */
	async clientOf(registration: string): Promise<string | null> {
		const row = await this.prisma.toolClientRecord.findUnique({
			where: { address_kind_hash: this.key("Client", registration) },
			select: { toolClientId: true },
		});
		return row?.toolClientId ?? null;
	}

	/** The oldest registration nobody allowed goes, so a flood can't shut out the next real app. */
	private async makeRoom(tx: Tx): Promise<void> {
		// Allowed and not yet collected: its app is about to come back for it.
		const approved = await tx.toolClientRecord.findMany({
			where: {
				address: this.address,
				kind: ALLOWED,
				expiresAt: { gt: date() },
			},
			select: { payload: true },
		});
		const unused = await tx.toolClientRecord.findMany({
			where: {
				address: this.address,
				kind: "Client",
				toolClientId: null,
				hash: {
					notIn: approved.map((r) =>
						hashOf(AllowedSchema.parse(JSON.parse(r.payload)).clientId),
					),
				},
			},
			orderBy: { createdAt: "desc" },
			skip: UNUSED_REGISTRATIONS_MAX - 1,
			select: { hash: true },
		});
		await tx.toolClientRecord.deleteMany({
			where: {
				address: this.address,
				kind: "Client",
				hash: { in: unused.map((r) => r.hash) },
			},
		});
	}

	private async refuseTooMany(tx: Tx, hash: string): Promise<void> {
		const waiting = await tx.toolClientRecord.count({
			where: {
				kind: "Interaction",
				hash: { not: hash },
				expiresAt: { gt: date() },
			},
		});
		if (waiting >= REQUESTS_MAX) throw tooMany();
	}
}

/** The app a sign-in belongs to, if it may still get tokens. */
async function live(tx: Tx, signInId: string) {
	const client = await tx.toolClient.findFirst({
		where: { signInId, offAt: null },
	});
	return client && unusedAt(client) > date() ? client : null;
}

const ended = () => new errors.InvalidGrant("this sign-in has ended");

function tooMany() {
	const error = new errors.CustomOIDCProviderError(
		"temporarily_unavailable",
		"too many requests, try again in a minute",
	);
	return Object.assign(error, { status: 429, statusCode: 429 });
}

/** The library puts a record's own id inside it, and the browser session's id inside a request. */
function withoutOwnId(
	kind: string,
	id: string,
	{ jti: _jti, ...payload }: AdapterPayload,
): object {
	if (kind !== "Interaction") return payload;
	const { returnTo, session, ...rest } = payload;
	const { cookie: _cookie, ...keep } = (session ?? {}) as {
		cookie?: string;
	};
	return {
		...rest,
		...(session ? { session: keep } : {}),
		returnTo: returnTo?.endsWith(id) ? returnTo.slice(0, -id.length) : "",
	};
}

function withOwnId(
	kind: string,
	id: string,
	payload: AdapterPayload,
): AdapterPayload {
	if (kind === "Client") return payload;
	if (kind !== "Interaction") return { ...payload, jti: id };
	return { ...payload, jti: id, returnTo: `${payload.returnTo}${id}` };
}

/** Drops what has run out, on every address. A used token stays until then, to know it again. */
export async function dropExpired(prisma: PrismaService): Promise<void> {
	await prisma.toolClientRecord.deleteMany({
		where: { expiresAt: { lte: date() } },
	});
}
