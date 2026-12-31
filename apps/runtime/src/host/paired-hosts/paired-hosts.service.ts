// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The computers this one is paired with, each as one of that computer's devices. A key is sent
 * only to the address its pairing link named, and only while the same PrismaLens answers there.
 */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { hostname } from "node:os";
import { ORPCError } from "@orpc/server";
import {
	DEVICE_KEY_HEADER,
	type HostState,
	type PairedHost,
} from "@prismalens/wire";
import { z } from "zod";
import type { CredentialsService } from "../../integrations/api/crypto/credentials.service.js";
import type { PairedHost as Row } from "../../store/generated/client.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import type { InstanceIdentity } from "../access/instance-identity.js";
import { deviceCookieName, OPERATE_SCOPE } from "../auth/index.js";
import * as clock from "../clock.js";
import { SERVER_API_VERSION } from "../config/index.js";
import { Logger } from "../logger/index.js";
import type { PreviewsService } from "../previews/previews.service.js";

const ASK_MS = 8_000;

const Instance = z.object({
	instanceId: z.string().uuid(),
	version: z.string(),
	apiVersion: z.number(),
});
/** A computer whose version gives no device key can't be used from here. */
const Redeemed = z.object({ deviceKey: z.string() });
const Whoami = z.object({
	via: z.string().nullable(),
	scopes: z.array(z.string()),
});

/** What a page is told when a paired computer can't be used, with the state it is in. */
const SAYS: Record<Exclude<HostState, "ready" | "unknown">, string> = {
	unreachable: "That computer can't be reached just now.",
	revoked: "That computer no longer lets this one in. Pair them again.",
	different: "Another PrismaLens answers at that computer's address.",
	version: "That computer runs a version this one can't talk to. Update both.",
};

export class HostError extends ORPCError<string, { hostState: HostState }> {
	constructor(readonly state: keyof typeof SAYS) {
		super(
			state === "unreachable" ? "SERVICE_UNAVAILABLE" : "PRECONDITION_FAILED",
			{
				message: SAYS[state],
				data: { hostState: state },
			},
		);
	}
}

/** What this computer signs in there with, as one of its devices. */
export interface HostKeys {
	token: string;
	deviceKey: string;
}

/** The headers of every request to a paired computer. */
export const signIn = (keys: HostKeys): Record<string, string> => ({
	authorization: `Bearer ${keys.token}`,
	[DEVICE_KEY_HEADER]: keys.deviceKey,
});

/** An open pairing: aborted when the computer is removed, paired again or the preview is turned off. */
export interface OpenHost {
	id: string;
	epoch: string;
	origin: string;
	keys: HostKeys;
	signal: AbortSignal;
}

interface Session {
	epoch: string;
	end: AbortController;
	/** The address was seen to be this computer; asked again after any failure. */
	known?: Promise<void>;
	state: HostState;
}

const noHost = () =>
	new ORPCError("NOT_FOUND", { message: "No such paired computer." });
const refusedLink = (message: string) =>
	new ORPCError("BAD_REQUEST", { message });

export class PairedHostsService {
	private readonly logger = new Logger(PairedHostsService.name);
	private readonly sessions = new Map<string, Session>();
	private on = false;
	/** `changed` when a computer is added, paired again or removed; `off` when the preview is. */
	readonly events = new EventEmitter().setMaxListeners(0);

	constructor(
		private readonly prisma: PrismaService,
		private readonly vault: CredentialsService,
		private readonly instance: InstanceIdentity,
		previews: PreviewsService,
	) {
		previews.follow("paired-hosts", {
			start: () => {
				this.on = true;
			},
			stop: () => {
				this.on = false;
				this.events.emit("off");
				for (const id of [...this.sessions.keys()]) this.end(id);
			},
		});
	}

	async list(): Promise<PairedHost[]> {
		const rows = await this.prisma.pairedHost.findMany({
			orderBy: { pairedAt: "asc" },
		});
		return rows.map((r) => this.shown(r));
	}

	/** Pairs with the computer that made `link`, or replaces this one's pairing with it. */
	async pair(link: string, name?: string): Promise<PairedHost> {
		let url: URL;
		try {
			url = new URL(link);
		} catch {
			throw refusedLink("That isn't a pairing link.");
		}
		const token = url.hash.slice(1);
		if (!/^https?:$/.test(url.protocol) || !token)
			throw refusedLink("That isn't a pairing link.");
		const { origin } = url;
		const about = await this.about(origin).catch((error: HostError) => {
			throw error.state === "different"
				? refusedLink("No PrismaLens answers at that link's address.")
				: error;
		});
		if (about.instanceId === this.instance.instanceId)
			throw refusedLink("That link is for this computer.");
		const res = await this.ask(origin, "/pairing/redeem", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ token, name: hostname().slice(0, 80) }),
		});
		const redeemed = Redeemed.safeParse(await res.json().catch(() => null));
		const own = `${deviceCookieName(about.instanceId)}=`;
		const cookie = res.headers.getSetCookie().find((c) => c.startsWith(own));
		if (!res.ok || !cookie)
			throw refusedLink(
				"That computer refused the link. It may be used or too old: make a new one there.",
			);
		if (!redeemed.success) throw new HostError("version");
		const keys: HostKeys = {
			token: decodeURIComponent(cookie.slice(own.length).split(";")[0] ?? ""),
			deviceKey: redeemed.data.deviceKey,
		};
		const scopes = await this.scopesOf(origin, keys);
		const now = clock.date();
		const facts = {
			origin,
			keyEnc: this.vault.encrypt(keys),
			epoch: randomUUID(),
			version: about.version,
			canStartRuns: scopes.includes(OPERATE_SCOPE),
			pairedAt: now,
			lastSeenAt: now,
		};
		const row = await this.prisma.pairedHost.upsert({
			where: { id: about.instanceId },
			create: { id: about.instanceId, name: name ?? url.hostname, ...facts },
			update: { ...(name ? { name } : {}), ...facts },
		});
		this.end(row.id);
		this.session(row).state = "ready";
		this.changed();
		return this.shown(row);
	}

	async rename(id: string, name: string): Promise<PairedHost> {
		await this.row(id);
		const row = await this.prisma.pairedHost.update({
			where: { id },
			data: { name },
		});
		this.changed();
		return this.shown(row);
	}

	async remove(id: string): Promise<void> {
		const { count } = await this.prisma.pairedHost.deleteMany({
			where: { id },
		});
		this.end(id);
		if (!count) throw noHost();
		this.changed();
	}

	/** Asks the computer how it is; a computer that can't be used is an answer, not an error. */
	async check(id: string): Promise<PairedHost> {
		const row = await this.row(id);
		const session = this.session(row);
		session.known = undefined;
		try {
			await this.open(id);
		} catch (error) {
			if (!(error instanceof HostError)) throw error;
		}
		return this.shown(await this.row(id));
	}

	/** The pairing to send a request with, once its address is known to be that computer. */
	async open(id: string): Promise<OpenHost> {
		const row = this.on ? await this.row(id) : null;
		if (!row) throw noHost();
		const session = this.session(row);
		const keys = this.vault.decrypt<HostKeys>(row.keyEnc);
		session.known ??= this.recognise(row, keys);
		try {
			await session.known;
		} catch (error) {
			session.known = undefined;
			throw this.failed(id, row.epoch, error);
		}
		this.setState(id, row.epoch, "ready");
		return {
			id,
			epoch: row.epoch,
			origin: row.origin,
			keys,
			signal: session.end.signal,
		};
	}

	/** Records why a request to `id` failed, so the next one looks at the address again. */
	failed(id: string, epoch: string, error: unknown): HostError {
		const known =
			error instanceof HostError ? error : new HostError("unreachable");
		if (known !== error) this.logger.debug(`Paired computer ${id}: ${error}`);
		const session = this.sessions.get(id);
		if (session?.epoch === epoch) session.known = undefined;
		this.setState(id, epoch, known.state);
		return known;
	}

	private async recognise(row: Row, keys: HostKeys): Promise<void> {
		const about = await this.about(row.origin);
		// The id is public: this catches an address that moved on, and proves nothing about who answers.
		if (about.instanceId !== row.id) throw new HostError("different");
		const scopes = await this.scopesOf(row.origin, keys);
		await this.prisma.pairedHost.updateMany({
			where: { id: row.id, epoch: row.epoch },
			data: {
				version: about.version,
				canStartRuns: scopes.includes(OPERATE_SCOPE),
				lastSeenAt: clock.date(),
			},
		});
	}

	private async about(origin: string): Promise<z.infer<typeof Instance>> {
		const about = Instance.safeParse(await this.read(origin, "/instance"));
		if (!about.success) throw new HostError("different");
		if (about.data.apiVersion !== SERVER_API_VERSION)
			throw new HostError("version");
		return about.data;
	}

	private async scopesOf(origin: string, keys: HostKeys): Promise<string[]> {
		const who = Whoami.safeParse(
			await this.read(origin, "/operator/whoami", keys),
		);
		if (!who.success) throw new HostError("different");
		if (!who.data.via) throw new HostError("revoked");
		return who.data.scopes;
	}

	private async read(origin: string, path: string, keys?: HostKeys) {
		const res = await this.ask(origin, path, {
			headers: keys ? signIn(keys) : {},
		});
		if (res.status === 401) throw new HostError("revoked");
		if (!res.ok) throw new HostError("unreachable");
		return res.json().catch(() => null);
	}

	/** Never follows a redirect: the key goes to the address the link named, or nowhere. */
	private async ask(origin: string, path: string, init: RequestInit) {
		try {
			return await fetch(`${origin}/api${path}`, {
				...init,
				redirect: "manual",
				signal: AbortSignal.timeout(ASK_MS),
			});
		} catch {
			throw new HostError("unreachable");
		}
	}

	private async row(id: string): Promise<Row> {
		const row = await this.prisma.pairedHost.findUnique({ where: { id } });
		if (!row) throw noHost();
		return row;
	}

	private session(row: Pick<Row, "id" | "epoch">): Session {
		let session = this.sessions.get(row.id);
		if (session?.epoch !== row.epoch) {
			session?.end.abort();
			session = {
				epoch: row.epoch,
				end: new AbortController(),
				state: "unknown",
			};
			this.sessions.set(row.id, session);
		}
		return session;
	}

	private end(id: string): void {
		this.sessions.get(id)?.end.abort();
		this.sessions.delete(id);
	}

	private setState(id: string, epoch: string, state: HostState): void {
		const session = this.sessions.get(id);
		if (session?.epoch !== epoch || session.state === state) return;
		session.state = state;
	}

	private changed(): void {
		this.events.emit("changed");
		liveChanges.noteTopic("hosts");
	}

	private shown(row: Row): PairedHost {
		const session = this.sessions.get(row.id);
		return {
			id: row.id,
			name: row.name,
			epoch: row.epoch,
			base: `/api/hosts/${row.id}`,
			address: row.origin,
			state: session?.epoch === row.epoch ? session.state : "unknown",
			version: row.version,
			canStartRuns: row.canStartRuns,
			pairedAt: row.pairedAt.toISOString(),
			lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
		};
	}
}
