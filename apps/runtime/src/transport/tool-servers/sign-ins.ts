// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What PrismaLens holds for each of a person's HTTP tool servers: one encrypted settings row,
 * bound to the id the server got when it was added and to its approved definition.
 */
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AuthorizationServerMetadata } from "@modelcontextprotocol/client";
import { z } from "zod";
import * as clock from "../../host/clock.js";
import { rename } from "../../host/config/held-files.js";

const ROW = "TOOL_SERVER_SIGN_IN:";

const TokensSchema = z.looseObject({
	access_token: z.string(),
	token_type: z.string(),
	refresh_token: z.string().optional(),
});
export type Tokens = z.infer<typeof TokensSchema>;

const SignInSchema = z.object({
	id: z.string(),
	/** The ended list this sign-in was made beside; another list's sign-ins don't count. */
	list: z.string(),
	/** Counts renewals, so a late refusal of an older token renews nothing. */
	n: z.number().int(),
	scope: z.string().nullable(),
	/** The client the service knows PrismaLens as here. */
	client: z.looseObject({
		client_id: z.string(),
		client_secret: z.string().optional(),
	}),
	service: z.object({
		url: z.string(),
		metadata: z
			.custom<AuthorizationServerMetadata>(
				(v) => typeof v === "object" && v !== null,
			)
			.optional(),
		resource: z.string().nullable(),
	}),
	tokens: TokensSchema,
	/** The tokens before the last renewal: an answer to an older call can still repeat them. */
	before: z.array(z.string()).default([]),
	expiresAt: z.number().nullable(),
	/** How long the token was good for, in ms. */
	life: z.number().nullable().default(null),
});
export type SignIn = z.infer<typeof SignInSchema>;
export type NewSignIn = Pick<
	SignIn,
	"client" | "service" | "scope" | "tokens" | "expiresAt"
>;

export const SIGN_IN_PROBLEMS = [
	"no-answer",
	"name-not-found",
	"certificate",
	"proxy",
	"service-error",
	"unsafe-sign-in",
	"refused-by-person",
	"refused-by-service",
	"link-expired",
	"took-too-long",
	"network-not-allowed",
	"no-self-registration",
	"client-refused",
] as const;
export type SignInProblem = (typeof SIGN_IN_PROBLEMS)[number];

const KeptSchema = z.object({
	hash: z.string(),
	/** When what is held, or why it can't be used, last changed. */
	since: z.number().nullable().default(null),
	signIn: SignInSchema.nullable().default(null),
	/** The service ended the last sign-in, rather than the person. */
	ended: z.boolean().default(false),
	/** The service turns down what is held now: the key, or the sign-in right after a renewal. */
	refused: z.boolean().default(false),
	/** Why the last sign-in the person began didn't finish. */
	problem: z.enum(SIGN_IN_PROBLEMS).nullable().default(null),
	/** Its service said that it takes a sign-in. */
	signsIn: z.boolean().default(false),
	/** The host the person signs in at, as the service last named it. */
	signsInAt: z.string().nullable().default(null),
	/** The person's own client at the service. */
	client: z
		.object({ id: z.string(), secret: z.string().optional() })
		.nullable()
		.default(null),
	/** Access a tool asked for that this sign-in doesn't have. */
	needs: z
		.object({
			scope: z.string(),
			metadata: z.string().nullable(),
			tools: z.array(z.string()),
		})
		.nullable()
		.default(null),
	/** Whether the server was inside the network when first reached. */
	inside: z.boolean().nullable().default(null),
	allowed: z.array(z.string()).default([]),
	/** Addresses inside the network the person hasn't answered for yet. */
	asks: z
		.array(
			z.object({
				id: z.string(),
				host: z.string(),
				port: z.number().int(),
				address: z.string(),
				what: z.enum(["server", "sign-in"]),
			}),
		)
		.default([]),
});
export type Kept = z.infer<typeof KeptSchema>;

export interface ServerRef {
	id: string;
	hash: string;
}
/** The one table this needs, as the database client offers it. */
export interface SettingRows {
	findUnique(q: { where: { key: string } }): Promise<{ value: string } | null>;
	findMany(q: {
		where: { key: { startsWith: string } };
	}): Promise<{ key: string; value: string }[]>;
	upsert(q: {
		where: { key: string };
		update: { value: string; type: string };
		create: { key: string; value: string; type: string; category: string };
	}): Promise<unknown>;
	deleteMany(q: { where: { key: string } }): Promise<unknown>;
}
interface Seal {
	encryptToBase64(value: unknown): string;
	decryptFromBase64<T>(value: string): T;
}

const newId = () => randomBytes(12).toString("base64url");
const jsonOf = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

const EndedSchema = z.object({
	list: z.string().min(1),
	ended: z.array(z.string()),
});

/**
 * Ids of ended sign-ins, in a file apart from the database, so restoring an older database brings none
 * back. A lost or damaged file starts a new list, and sign-ins made beside the old one don't count.
 * One that can't be read right now is neither: the call fails, and the next one reads it again.
 */
class EndedList {
	private held: z.infer<typeof EndedSchema> = { list: "", ended: [] };
	private loading: Promise<void> | undefined;
	constructor(private readonly path: string) {}

	/** Read once; every other call needs it first. */
	load(): Promise<void> {
		this.loading ??= this.open().catch((e) => {
			this.loading = undefined;
			throw e;
		});
		return this.loading;
	}
	private async open(): Promise<void> {
		const text = await readFile(this.path, "utf8").catch((e) => {
			if (e.code === "ENOENT") return "";
			throw e;
		});
		const found = EndedSchema.safeParse(jsonOf(text));
		if (found.success) this.held = found.data;
		else await this.write({ list: newId(), ended: [] });
	}
	get id(): string {
		return this.held.list;
	}
	has(id: string): boolean {
		return this.held.ended.includes(id);
	}
	/** On disk before it returns: the database is changed only after. */
	async add(id: string): Promise<void> {
		if (this.has(id)) return;
		await this.write({ ...this.held, ended: [...this.held.ended, id] });
	}
	private async write(next: z.infer<typeof EndedSchema>): Promise<void> {
		await mkdir(dirname(this.path), { recursive: true });
		const tmp = `${this.path}.tmp`;
		const file = await open(tmp, "w", 0o600);
		try {
			await file.writeFile(JSON.stringify(next));
			await file.sync();
		} finally {
			await file.close();
		}
		await rename(tmp, this.path);
		this.held = next;
	}
}

const phase = (k: Kept) => [k.signIn?.id, k.ended, k.refused, k.problem];

export class SignIns {
	private readonly ended: EndedList;
	/** The newest press of Sign in for each server; a return counts only for that one. */
	private readonly presses = new Map<string, string>();
	private writes: Promise<unknown> = Promise.resolve();
	private readonly live = new Map<string, readonly string[]>();

	constructor(
		private readonly db: { setting: SettingRows },
		private readonly seal: Seal,
		endedFile: string,
		/** Called after each change to what the person sees of a server. */
		private readonly changed: () => void = () => undefined,
	) {
		this.ended = new EndedList(endedFile);
	}

	private serial<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.writes.then(fn, fn);
		this.writes = run.catch(() => undefined);
		return run;
	}

	/** Resolves once every write asked for so far has ended. */
	async idle(): Promise<void> {
		await this.writes;
	}

	/** Null when it can't be opened: sealed with another key, or in a newer version's shape. */
	private parse(value: string): Kept | null {
		let opened: unknown;
		try {
			opened = this.seal.decryptFromBase64(value);
		} catch {
			return null;
		}
		const kept = KeptSchema.safeParse(opened);
		if (!kept.success) return null;
		const s = kept.data.signIn;
		// Asked for again, as one the service ended is.
		if (s && (s.list !== this.ended.id || this.ended.has(s.id)))
			return { ...kept.data, signIn: null, ended: true };
		return kept.data;
	}

	/** What is held for this server exactly as approved; null for nothing. */
	async read(server: ServerRef): Promise<Kept | null> {
		if (!server.id) return null;
		await this.ended.load();
		const row = await this.db.setting.findUnique({
			where: { key: ROW + server.id },
		});
		if (!row) return null;
		const kept = this.parse(row.value);
		if (!kept) return this.unopened(server);
		if (kept.hash !== server.hash) return null;
		if (!this.live.has(server.id)) this.remember(server, kept);
		return kept;
	}

	private remember(server: ServerRef, { signIn: s, client }: Kept): void {
		this.live.set(
			server.id,
			[
				s?.tokens.access_token,
				s?.tokens.refresh_token,
				s?.client.client_secret,
				client?.secret,
				...(s?.before ?? []),
			].filter((v) => v !== undefined),
		);
	}

	/** Every secret held for this server now; a new list each time one changes. */
	secretsOf(server: ServerRef): readonly string[] {
		return this.live.get(server.id) ?? [];
	}

	private async write(server: ServerRef, kept: Kept): Promise<void> {
		const value = this.seal.encryptToBase64(kept);
		const key = ROW + server.id;
		await this.db.setting.upsert({
			where: { key },
			update: { value, type: "encrypted" },
			create: { key, value, type: "encrypted", category: "ai" },
		});
		this.remember(server, kept);
		this.changed();
	}

	private blank(server: ServerRef): Kept {
		return KeptSchema.parse({ hash: server.hash });
	}

	/** A sign-in to make again. Where the server was is lost too, so none of its inside addresses are let through. */
	private unopened(server: ServerRef): Kept {
		return { ...this.blank(server), ended: true, inside: false };
	}
	private async canOpen(server: ServerRef): Promise<boolean> {
		const row = await this.db.setting.findUnique({
			where: { key: ROW + server.id },
		});
		return !row || this.parse(row.value) !== null;
	}

	/** The person acts on this server: a row that can't be opened no longer waits for the key it was sealed with. */
	startOver(server: ServerRef): Promise<void> {
		return this.serial(async () => {
			await this.ended.load();
			if (await this.canOpen(server)) return;
			await this.write(server, { ...this.blank(server), ended: true });
		});
	}

	/** One read-change-write; `fn` gives null to leave the row as it is. A row that can't be opened is left too. */
	change(server: ServerRef, fn: (kept: Kept) => Kept | null): Promise<boolean> {
		return this.serial(async () => {
			await this.ended.load();
			if (!(await this.canOpen(server))) return false;
			const kept = (await this.read(server)) ?? this.blank(server);
			const next = fn(kept);
			if (!next) return false;
			if (kept.signIn && next.signIn?.id !== kept.signIn.id)
				await this.ended.add(kept.signIn.id);
			const moved = JSON.stringify(phase(kept)) !== JSON.stringify(phase(next));
			await this.write(server, moved ? { ...next, since: clock.now() } : next);
			return true;
		});
	}

	/** The person pressed Sign in: an earlier press no longer counts. */
	press(server: ServerRef): string {
		const press = newId();
		this.presses.set(server.id, press);
		return press;
	}
	isNewest(server: ServerRef, press: string): boolean {
		return this.presses.get(server.id) === press;
	}
	cancel(server: ServerRef): void {
		this.presses.delete(server.id);
	}

	/** Keeps a finished sign-in; false when the person has done something newer. */
	save(server: ServerRef, press: string, made: NewSignIn): Promise<boolean> {
		return this.change(server, (kept) => {
			if (!this.isNewest(server, press)) return null;
			this.presses.delete(server.id);
			return {
				...kept,
				ended: false,
				refused: false,
				problem: null,
				needs: null,
				signIn: SignInSchema.parse({
					...made,
					id: newId(),
					list: this.ended.id,
					n: 0,
					life: made.expiresAt === null ? null : made.expiresAt - clock.now(),
				}),
			};
		});
	}

	/** Keeps renewed tokens; false when `signInId` is no longer the current sign-in. */
	renewed(
		server: ServerRef,
		signInId: string,
		tokens: Tokens,
		expiresAt: number | null,
	): Promise<boolean> {
		return this.change(server, (kept) => {
			const s = kept.signIn;
			if (s?.id !== signInId) return null;
			const { access_token, refresh_token } = s.tokens;
			return {
				...kept,
				signIn: {
					...s,
					n: s.n + 1,
					scope: typeof tokens.scope === "string" ? tokens.scope : s.scope,
					tokens: { ...(refresh_token ? { refresh_token } : {}), ...tokens },
					before: [access_token, ...(refresh_token ? [refresh_token] : [])],
					expiresAt,
					life: expiresAt === null ? null : expiresAt - clock.now(),
				},
			};
		});
	}

	/** The service no longer takes this sign-in; false when it wasn't the current one. */
	end(server: ServerRef, signInId: string): Promise<boolean> {
		return this.change(server, (kept) =>
			kept.signIn?.id === signInId
				? { ...kept, signIn: null, ended: true, refused: false }
				: null,
		);
	}

	/** The person signed out; what they typed or allowed stays. Returns what was held. */
	async signOut(server: ServerRef): Promise<Kept | null> {
		this.cancel(server);
		await this.startOver(server);
		let was: Kept | null = null;
		await this.change(server, (kept) => {
			was = kept;
			return {
				...kept,
				signIn: null,
				ended: false,
				refused: false,
				problem: null,
				needs: null,
			};
		});
		return was;
	}

	/** Ends and deletes what is held for servers that aren't in the list any more. */
	keepOnly(serverIds: readonly string[]): Promise<void> {
		const keep = new Set(serverIds.map((id) => ROW + id));
		return this.serial(async () => {
			await this.ended.load();
			const rows = await this.db.setting.findMany({
				where: { key: { startsWith: ROW } },
			});
			for (const row of rows) {
				if (keep.has(row.key)) continue;
				this.presses.delete(row.key.slice(ROW.length));
				this.live.delete(row.key.slice(ROW.length));
				const s = this.parse(row.value)?.signIn;
				if (s) await this.ended.add(s.id);
				await this.db.setting.deleteMany({ where: { key: row.key } });
			}
		});
	}
}
