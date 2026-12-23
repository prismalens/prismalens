// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Ties the person's list of tool servers to their sign-ins, the relay and what the Tools page shows. */
import { hostname } from "node:os";
import {
	Injectable,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { homeTree } from "@prismalens/config";
import type {
	AnswerNetworkInput,
	SaveToolServerClientInput,
	SaveToolServerKeyInput,
	SharedMcpServerStored,
	SharedMcpServerView,
	SharedSet,
	StartSignInInput,
	ToolServerCan,
	ToolServerExtras,
	ToolServerRefusal,
} from "@prismalens/contracts/schemas";
import { httpTarget, valueNamesOf } from "@prismalens/engine";
import { Logger } from "@prismalens/logger";
import type { Request } from "express";
import { InstanceIdentity } from "../../core/auth/instance-identity.js";
import { isOwner } from "../../core/auth/owner.js";
import * as clock from "../../core/clock.js";
import {
	AgentSetupService,
	type ToolServersPort,
} from "../../core/harness/agent-setup.service.js";
import { liveChanges } from "../../core/live/live-changes.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { GatewayService } from "../gateway/gateway.service.js";
import { CredentialsService } from "../integrations/crypto/credentials.service.js";
import { localRequestRefusal } from "../terminal/local-request.js";
import { devOrigin } from "../terminal/terminal-key-issue.js";
import { Outbound } from "./outbound.js";
import { type RelayServer, ToolRelay } from "./relay.js";
import { returnPath, SignInFlow } from "./sign-in-flow.js";
import { type Kept, type SettingRows, SignIns } from "./sign-ins.js";
import { TOOL_SIGN_IN } from "./switch.js";

const logger = new Logger({ context: "ToolServers" });

export class ToolServerRefused extends Error {
	constructor(readonly reason: ToolServerRefusal) {
		super(reason);
		this.name = "ToolServerRefused";
	}
}

/** An HTTP server as saved, with its values put in; null for a command. */
function targetOf(s: SharedMcpServerStored): RelayServer | null {
	if (s.def.type !== "http" || !s.id) return null;
	return {
		id: s.id,
		hash: s.hash,
		name: s.name,
		...httpTarget(s),
		// One saved before this could be set keeps what it could do.
		unattended: s.unattended ?? valueNamesOf(s.def).length > 0,
	};
}
const filled = (s: SharedMcpServerStored) =>
	s.valuesFor === s.hash && valueNamesOf(s.def).every((n) => n in s.values);

/** What a header may hold (RFC 9110 §5.5). */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;
/** The stored list's own limits: a server past them would make the whole list unreadable. */
const MAX_NAMES = 32;
const MAX_VALUE = 8192;

/** `s` with a key added or replaced; its other values stay. */
function withKey(
	s: SharedMcpServerStored,
	key: SaveToolServerKeyInput["key"],
): SharedMcpServerStored {
	const bad = () => new ToolServerRefused("bad-key");
	const { def } = s;
	if (key.as === "values") {
		const names = valueNamesOf(def);
		const web = def.type === "http" ? def.headers : [];
		for (const [n, v] of Object.entries(key.values))
			if (!names.includes(n) || (web.includes(n) && !HEADER_VALUE.test(v)))
				throw bad();
		return { ...s, values: { ...s.values, ...key.values } };
	}
	if (key.as === "env") {
		if (def.type !== "stdio") throw bad();
		const env = [...new Set([...def.env, key.name])];
		if (env.length > MAX_NAMES) throw bad();
		return {
			...s,
			def: { ...def, env },
			values: { ...s.values, [key.name]: key.value },
		};
	}
	if (def.type !== "http") throw bad();
	const typed = key.value.trim();
	const [name, value] =
		key.as === "bearer"
			? ["Authorization", `Bearer ${typed.replace(/^bearer\s+/i, "")}`]
			: [key.name, typed];
	const same = (n: string) => n.toLowerCase() === name.toLowerCase();
	const headers = [...def.headers.filter((n) => !same(n)), name];
	if (
		headers.length > MAX_NAMES ||
		value.length > MAX_VALUE ||
		!HEADER_VALUE.test(value)
	)
		throw bad();
	const others = Object.entries(s.values).filter(([n]) => !same(n));
	return {
		...s,
		def: { ...def, headers },
		values: { ...Object.fromEntries(others), [name]: value },
	};
}

/** Of use only to someone who may change the server. */
const HIDDEN = { client: null, returnAddress: null, network: [] };

/** What stays true of an address when its key changes. */
const carried = (kept: Kept | null) =>
	kept && {
		inside: kept.inside,
		allowed: kept.allowed,
		client: kept.client,
		signsIn: kept.signsIn,
		signsInAt: kept.signsInAt,
	};

/** Ways in, best first. */
function waysOf(
	s: SharedMcpServerStored,
	kept: Kept | null,
	problem: ToolServerExtras["problem"],
): ToolServerExtras["ways"] {
	const names = valueNamesOf(s.def);
	if (s.def.type === "stdio") return names.length ? ["key"] : [];
	if (names.length || problem === "unsafe-sign-in") return ["key"];
	if (problem === "no-self-registration" && !kept?.client)
		return ["key", "client-id"];
	return ["sign-in", "client-id", "key"];
}

/** The Tools page, wherever it is open, reads the list again. */
const told = () => liveChanges.noteTopic("tools");

@Injectable()
export class ToolServersService
	implements ToolServersPort, OnModuleInit, OnModuleDestroy
{
	readonly on = TOOL_SIGN_IN;
	readonly relayed: ToolRelay;
	readonly flow: SignInFlow;
	private readonly signIns: SignIns;
	private readonly outbound: Outbound;
	private opened!: () => void;
	/** Every server has its id. */
	readonly ready = new Promise<void>((done) => {
		this.opened = done;
	});

	constructor(
		private readonly setup: AgentSetupService,
		private readonly gateway: GatewayService,
		private readonly identity: InstanceIdentity,
		private readonly config: ConfigService,
		prisma: PrismaService,
		credentials: CredentialsService,
	) {
		this.signIns = new SignIns(
			prisma as unknown as { setting: SettingRows },
			credentials,
			homeTree.endedSignIns(),
			told,
		);
		this.outbound = new Outbound({ own: () => this.own() });
		const deps = { signIns: this.signIns, outbound: this.outbound };
		this.flow = new SignInFlow(deps, told);
		this.relayed = new ToolRelay({
			...deps,
			verify: (runId, token) => gateway.holds(runId, token),
			server: async (name, agent) => {
				const s = (await setup.storedServers()).find((x) => x.name === name);
				return s?.recipients.includes(agent) && filled(s) ? targetOf(s) : null;
			},
		});
	}

	async onModuleInit(): Promise<void> {
		if (!this.on) return;
		this.setup.bindTools(this);
		this.gateway.onRevoke((runId) => this.relayed.close(runId));
		// A list this version can't read is left alone, and so is what is held for it.
		await this.setup
			.giveIds()
			.catch(() => logger.warn("Could not prepare the tool servers"));
		this.opened();
	}

	async onModuleDestroy(): Promise<void> {
		await this.outbound.close();
	}

	/** Where PrismaLens itself is reached. */
	private own(): { ports: number[]; names: string[] } {
		const port = this.gateway.port;
		const names = [
			this.config.get<string>("PRISMALENS_PUBLIC_URL"),
			this.config.get<string>("PRISMALENS_DOMAIN"),
		].flatMap((at) => {
			if (!at) return [];
			try {
				const url = new URL(at.includes("://") ? at : `https://${at}`);
				const by = url.port || (url.protocol === "http:" ? "80" : "443");
				return [`${url.hostname}:${by}`];
			} catch {
				return [];
			}
		});
		return { ports: port === null ? [] : [port], names };
	}

	// ------------------------------------------------------------ the list

	async changed(
		before: readonly SharedMcpServerStored[],
		after: readonly SharedMcpServerStored[],
	): Promise<void> {
		const left = after.flatMap((s) => (s.id ? [s.id] : []));
		told();
		try {
			const gone = before.flatMap((s) => {
				const at = targetOf(s);
				return at && !left.includes(at.id) ? [at] : [];
			});
			const held = await Promise.all(gone.map((at) => this.signIns.read(at)));
			for (const at of gone) this.flow.cancel(at);
			await this.signIns.keepOnly(left);
			for (const [i, at] of gone.entries()) {
				const kept = held[i];
				const asked = kept ? this.flow.revoke(at, kept) : Promise.resolve();
				void asked.finally(() => this.outbound.forget(at.id));
			}
		} catch {
			// The next start drops what is left over.
			logger.warn("Could not drop a removed server's sign-in");
		}
	}

	async relay(
		...[agent, stored, run]: Parameters<ToolServersPort["relay"]>
	): ReturnType<ToolServersPort["relay"]> {
		const servers = new Map<string, RelayServer>();
		for (const s of stored) {
			const at = targetOf(s);
			if (!at) continue;
			// Unknown for a moment counts as held: the call itself reads it again.
			const holds =
				at.values.length > 0 ||
				(await this.signIns.read(at).then(Boolean, () => true));
			if (holds) servers.set(s.name, at);
		}
		if (run?.gateway)
			this.relayed.open(run.id, { agent, servers, attended: run.attended });
		return { servers: new Set(servers.keys()), run: run?.gateway ?? null };
	}

	// ------------------------------------------------------------ what the page shows

	/** Whether the request came from this computer's own browser. A read carries no Origin, so its Host stands in. */
	private isHere(req: Request): boolean {
		return (
			localRequestRefusal({
				remoteAddress: req.socket?.remoteAddress,
				headers: { origin: `http://${req.headers.host}`, ...req.headers },
				listeningPort: req.socket?.localPort ?? -1,
				devOrigin: devOrigin(),
			}) === null
		);
	}

	private can(req: Request): ToolServerCan {
		const owner = isOwner(req);
		const here = owner && this.isHere(req);
		const safe = here || (owner && this.identity.secureFor(req));
		return {
			addAddress: here,
			addCommand: here,
			enterKey: safe,
			signIn: safe,
			because: !owner
				? "not-owner"
				: !safe
					? "not-https"
					: here
						? null
						: "not-this-computer",
			computer: hostname(),
		};
	}

	/** Where the person's browser reaches PrismaLens; a service sends it back there. */
	private originOf(req: Request): string {
		const set = this.config.get<string>("PRISMALENS_PUBLIC_URL");
		if (set?.startsWith("https://")) return new URL(set).origin;
		if (this.isHere(req)) return devOrigin() ?? `http://${req.headers.host}`;
		const scheme = this.identity.secureFor(req) ? "https" : "http";
		return `${scheme}://${req.headers.host}`;
	}

	async show(set: SharedSet, request: unknown): Promise<SharedSet> {
		const req = request as Request;
		const origin = this.originOf(req);
		const stored = await this.setup.storedServers();
		const servers = await Promise.all(
			set.servers.map(async (row) => {
				const s = stored.find((x) => x.name === row.name);
				if (!s) return row;
				const live = await this.live(s, origin);
				return { ...row, live: isOwner(req) ? live : { ...live, ...HIDDEN } };
			}),
		);
		return { ...set, servers, signIn: true, can: this.can(req) };
	}

	private async live(
		s: SharedMcpServerStored,
		origin: string,
	): Promise<ToolServerExtras> {
		const names = valueNamesOf(s.def);
		const at = targetOf(s);
		const kept = at && (await this.signIns.read(at));
		const pressed = at && this.flow.signingInSince(at);
		const state: ToolServerExtras["state"] = pressed
			? "signing-in"
			: kept?.signIn
				? "signed-in"
				: kept?.ended
					? "sign-in-ended"
					: !filled(s) ||
							(kept?.problem === "no-self-registration" && !kept.client)
						? "needs-key"
						: names.length
							? kept?.refused
								? "key-refused"
								: "key-saved"
							: kept?.signsIn
								? "needs-sign-in"
								: "not-checked";
		const problem = pressed
			? null
			: kept?.signIn && kept.refused
				? ("sign-in-refused" as const)
				: (kept?.problem ?? null);
		const since = pressed ?? kept?.since ?? null;
		return {
			revision: s.id ?? "",
			state,
			since: since === null ? null : new Date(since).toISOString(),
			problem,
			ways: waysOf(s, kept, problem),
			client: kept?.client
				? { id: kept.client.id, hasSecret: !!kept.client.secret }
				: null,
			returnAddress: at && origin + returnPath(at.id),
			signsInAt: kept?.signsInAt ?? null,
			moreAccess:
				kept?.signIn && kept.needs
					? {
							tools: kept.needs.tools.slice(0, 100),
							access: kept.needs.scope.split(" ").filter(Boolean).slice(0, 100),
						}
					: null,
			network: kept?.asks ?? [],
			unattended:
				at && (at.values.length > 0 || kept?.signIn) ? at.unattended : null,
			tools: null,
		};
	}

	/** The one row a call answers with. */
	async row(name: string, request: unknown): Promise<SharedMcpServerView> {
		const set = await this.show(await this.setup.sharedSet(), request);
		const row = set.servers.find((s) => s.name === name);
		if (!row) throw new ToolServerRefused("changed");
		return row;
	}

	// ------------------------------------------------------------ what the page asks

	/** Refuses anyone but the owner, and an owner whose secrets would cross the network in the open. */
	allow(request: unknown, secret: boolean): void {
		const can = this.can(request as Request);
		if (can.because === "not-owner") throw new ToolServerRefused("not-owner");
		if (secret && !can.enterKey) throw new ToolServerRefused("not-https");
	}

	private async stored(
		name: string,
		revision?: string,
	): Promise<SharedMcpServerStored> {
		const s = (await this.setup.storedServers()).find((x) => x.name === name);
		if (!s || (revision !== undefined && s.id !== revision))
			throw new ToolServerRefused("changed");
		return s;
	}

	/** The HTTP server by name, exactly as the page showed it. */
	private async server(name: string, revision?: string): Promise<RelayServer> {
		const at = targetOf(await this.stored(name, revision));
		if (!at) throw new ToolServerRefused("bad-address");
		return at;
	}

	async saveKey({
		name,
		revision,
		key,
	}: SaveToolServerKeyInput): Promise<void> {
		const was = await this.stored(name, revision);
		const old = targetOf(was);
		const kept = old && (await this.signIns.read(old));
		const next = await this.setup.changeServer(name, (s) => {
			if (s.id !== revision) throw new ToolServerRefused("changed");
			const made = withKey(s, key);
			const held = Object.keys(s.values).length > 0 || !!kept?.signIn;
			return s.def.type === "http" && !held
				? { ...made, unattended: false }
				: made;
		});
		const at = targetOf(next);
		if (!at) return;
		const replaces = Object.keys(at.headers).some(
			(n) => n.toLowerCase() === "authorization",
		);
		if (kept?.signIn && at.id === old?.id) {
			if (!replaces) return;
			// The key is what the person wants used now.
			await this.leave(at);
		}
		await this.signIns.startOver(at);
		await this.signIns.change(at, (k) => ({
			...k,
			...(at.id === old?.id ? {} : carried(kept)),
			ended: false,
			refused: false,
			problem: null,
			since: clock.now(),
		}));
	}

	async forgetKey(name: string): Promise<void> {
		const was = await this.stored(name);
		const old = targetOf(was);
		const kept = old && (await this.signIns.read(old));
		const next = await this.setup.changeServer(name, (s) => ({
			...s,
			values: {},
			// Header names the person typed go with their key; a copied server still needs its own.
			def: s.def.type === "http" && !s.from ? { ...s.def, headers: [] } : s.def,
		}));
		const at = targetOf(next);
		if (!at || !kept) return;
		await this.signIns.startOver(at);
		await this.signIns.change(at, (k) => ({
			...k,
			...(at.id === old?.id ? {} : carried(kept)),
			refused: false,
			since: clock.now(),
		}));
	}

	async saveClient(input: SaveToolServerClientInput): Promise<void> {
		const at = await this.server(input.name, input.revision);
		await this.signIns.startOver(at);
		await this.signIns.change(at, (k) => ({
			...k,
			client: input.client,
			problem: null,
		}));
	}

	async startSignIn(
		input: StartSignInInput,
		request: unknown,
	): Promise<{ url: string; expiresAt: string }> {
		const at = await this.server(input.name, input.revision);
		const { url, expiresAt } = this.flow.start(at, {
			origin: this.originOf(request as Request),
			moreAccess: input.moreAccess,
		});
		return { url, expiresAt: expiresAt.toISOString() };
	}

	async cancelSignIn(name: string): Promise<void> {
		this.flow.cancel(await this.server(name));
	}

	/** Whether the service said it has forgotten the sign-in. */
	async signOut(name: string): Promise<boolean> {
		return this.leave(await this.server(name));
	}

	private async leave(at: RelayServer): Promise<boolean> {
		this.flow.cancel(at);
		const was = await this.signIns.signOut(at);
		return !!was && this.flow.revoke(at, was);
	}

	async answerNetwork(input: AnswerNetworkInput): Promise<void> {
		const at = await this.server(input.name, input.revision);
		const found = await this.signIns.change(at, (k) => {
			const ask = k.asks.find((a) => a.id === input.id);
			if (!ask) return null;
			const asks = k.asks.filter((a) => a !== ask);
			return input.allow
				? {
						...k,
						asks,
						allowed: [...k.allowed, `${ask.host}:${ask.port} ${ask.address}`],
						problem: null,
					}
				: { ...k, asks, problem: "network-not-allowed" };
		});
		if (!found) throw new ToolServerRefused("question-answered");
	}
}
