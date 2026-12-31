// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
/**
 * A run's calls to the person's HTTP tool servers. The agent gets an address of PrismaLens and its
 * run's bearer; the key or sign-in is added here, on the way out, and never reaches the agent.
 */
import {
	computeScopeUnion,
	extractWWWAuthenticateParams,
	isStrictScopeSuperset,
	OAuthError,
	refreshAuthorization,
	selectClientAuthMethod,
} from "@modelcontextprotocol/client";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import { bearerOf } from "../gateway/run-tokens.js";
import { HideStream, hiddenForms, hideText } from "./hide.js";
import {
	causeOf,
	type Outbound,
	type Refused,
	type ServerPlace,
	wasSent,
} from "./outbound.js";
import type {
	Kept,
	NewSignIn,
	ServerRef,
	SignIn,
	SignIns,
	Tokens,
} from "./sign-ins.js";

const logger = new Logger({ context: "ToolRelay" });

/** A server as approved now, with its values put in. */
export interface RelayServer extends ServerRef {
	name: string;
	url: string;
	headers: Record<string, string>;
	/** Every value in the address and headers, to hide. */
	values: readonly string[];
	/** Whether a turn nobody sent a message to may use it. */
	unattended: boolean;
}
export interface RelayRun {
	agent: string;
	/** The servers this run was given, by name. */
	servers: ReadonlyMap<string, ServerRef>;
	/** Whether a person's message is in the turn now. */
	attended: () => boolean;
}
export interface RelayDeps {
	verify: (runId: string, token: string | null) => boolean;
	/** The server by name if `agent` may still use it. */
	server: (name: string, agent: string) => Promise<RelayServer | null>;
	signIns: SignIns;
	outbound: Outbound;
}

interface Live extends RelayRun {
	open: Set<AbortController>;
	/** The service's session ids this run holds, each with what it was opened with. */
	sessions: Map<string, { name: string; with: string }>;
}
interface Rpc {
	id?: string | number;
	method?: string;
	params?: { name?: unknown };
}

const MAX_BODY = 20 * 1024 * 1024;
const WITH_KEY = "key";
/** Asking twice changes nothing, so these are sent again after a renewal; nothing else is. */
const ASK_AGAIN = new Set([
	"initialize",
	"ping",
	"tools/list",
	"prompts/list",
	"resources/list",
	"resources/templates/list",
]);
const goesIn = (h: string) =>
	["accept", "content-type", "last-event-id"].includes(h) ||
	h.startsWith("mcp-");
const goesOut = (h: string) =>
	["content-type", "cache-control", "retry-after"].includes(h) ||
	h.startsWith("mcp-");
/** Headers a `Connection` header names belong to one hop only. */
const oneHop = (headers: Headers) =>
	new Set(
		(headers.get("connection") ?? "")
			.toLowerCase()
			.split(",")
			.map((x) => x.trim()),
	);

const CHECK =
	"If the tool changes something, check whether it did, then call it again.";
const words = (name: string) => ({
	ended: `The sign-in to ${name} has ended. Ask the person to sign in again in Settings, Tools. Then call the tool again.`,
	needsSignIn: `${name} needs a sign-in. Ask the person to sign in in Settings, Tools. Then call the tool again.`,
	refused: `${name} refuses this sign-in. Ask the person to sign in again in Settings, Tools.`,
	keyRefused: `${name} refused its key. Ask the person to check it in Settings, Tools.`,
	signInUnreachable: `The sign-in service of ${name} can't be reached right now. Try again shortly.`,
	changed: `The sign-in to ${name} was changed just now. Call the tool again.`,
	notRepeated: `${name} refused this call, and the sign-in has been renewed. The call wasn't sent again. ${CHECK}`,
	noAnswer: `The call was sent to ${name}, but no answer came back. ${CHECK}`,
	moreAccess: `${name} needs more access for this. Ask the person to give it access in Settings, Tools. Then call the tool again.`,
	unattended: `${name} may not be used while nobody is there. The person can allow it in Settings, Tools.`,
	moved: `${name} sent this call to another address. PrismaLens doesn't follow it.`,
	unreachable: `${name} can't be reached right now.`,
	ask: `${name} is at an address inside the person's network now. Ask the person to check it in Settings, Tools.`,
	blocked: `PrismaLens doesn't connect to the address of ${name}.`,
	tooLarge: `This call is too large to send to ${name}.`,
});
type Words = ReturnType<typeof words>;
type Renewed = "ok" | "ended" | "signInUnreachable" | "changed" | "ask";

/** When a token is renewed before its end: a minute, or a tenth of a short life. */
const dueAt = (s: SignIn) =>
	s.expiresAt === null
		? Number.POSITIVE_INFINITY
		: s.expiresAt - Math.min(60_000, (s.life ?? 0) / 10);

/** What one request asked, and how to answer it without the service. */
class Asked {
	readonly list: Rpc[];
	private readonly batch: boolean;
	constructor(
		readonly method: string,
		body: Uint8Array | undefined,
	) {
		let parsed: unknown;
		try {
			parsed = body && JSON.parse(Buffer.from(body).toString());
		} catch {
			// Sent on as it is: the service says what is wrong with it.
		}
		this.batch = Array.isArray(parsed);
		this.list = (
			this.batch ? (parsed as Rpc[]) : parsed ? [parsed as Rpc] : []
		).filter((m) => m && typeof m === "object");
	}
	get questions() {
		return this.list.filter((m) => m.id !== undefined && m.method);
	}
	get tools(): string[] {
		return this.list
			.filter((m) => m.method === "tools/call")
			.map((m) => String(m.params?.name ?? ""));
	}
	get opensSession() {
		return this.list.some((m) => m.method === "initialize");
	}
	/** Whether sending it twice, or while nobody is there, does nothing. */
	get harmless() {
		return (
			this.method !== "POST" ||
			(this.list.length > 0 &&
				this.list.every(
					(m) =>
						ASK_AGAIN.has(m.method ?? "") ||
						m.method?.startsWith("notifications/"),
				))
		);
	}
	get repeatable() {
		return (
			this.method === "GET" ||
			(this.list.length > 0 &&
				this.list.every((m) => ASK_AGAIN.has(m.method ?? "")))
		);
	}
	/** One answer a question: a tool's as its result, so the model reads it. */
	answers(text: string, to: readonly Rpc[] = this.questions) {
		return to.map((m) =>
			m.method === "tools/call"
				? {
						jsonrpc: "2.0",
						id: m.id,
						result: { isError: true, content: [{ type: "text", text }] },
					}
				: { jsonrpc: "2.0", id: m.id, error: { code: -32000, message: text } },
		);
	}
	say(text: string): Response {
		const answers = this.answers(text);
		if (!answers.length)
			return new Response(null, { status: this.method === "GET" ? 405 : 503 });
		return Response.json(this.batch ? answers : answers[0]);
	}
}

export class ToolRelay {
	private readonly runs = new Map<string, Live>();
	private readonly renewing = new Map<string, Promise<Renewed>>();
	/** Sign-ins renewed because of a refusal and not accepted since, by the renewal's count. */
	private readonly unproven = new Map<string, number>();

	constructor(private readonly deps: RelayDeps) {}

	/** The run's servers from here on; a follow-up's replace the turn's before it. */
	open(runId: string, run: RelayRun): void {
		this.close(runId);
		this.runs.set(runId, { ...run, open: new Set(), sessions: new Map() });
	}

	/** Cuts the run's calls and asks each service to close the sessions this run opened. */
	close(runId: string): void {
		const run = this.runs.get(runId);
		if (!run) return;
		this.runs.delete(runId);
		for (const call of run.open) call.abort();
		for (const [sid, s] of run.sessions)
			void this.endSession(run, s, sid).catch(() => undefined);
	}

	private async endSession(
		run: Live,
		session: { name: string; with: string },
		sid: string,
	): Promise<void> {
		const server = await this.serverOf(run, session.name);
		if (!server) return;
		const kept = await this.deps.signIns.read(server);
		if ((kept?.signIn?.id ?? WITH_KEY) !== session.with) return;
		const res = await this.send(server, kept, {
			method: "DELETE",
			headers: new Headers({ "mcp-session-id": sid }),
			signal: AbortSignal.timeout(5_000),
		});
		await res.body?.cancel();
	}

	private async serverOf(run: Live, name: string): Promise<RelayServer | null> {
		const given = run.servers.get(name);
		if (!given) return null;
		const now = await this.deps.server(name, run.agent);
		return now && now.id === given.id && now.hash === given.hash ? now : null;
	}

	async serve(
		runId: string,
		name: string,
		request: Request,
	): Promise<Response> {
		// An agent sends no Origin; a web page's request always has one.
		if (request.headers.has("origin"))
			return new Response(null, { status: 403 });
		const run = this.runs.get(runId);
		const token = bearerOf(request.headers.get("authorization"));
		if (!run || !this.deps.verify(runId, token))
			return Response.json({ error: "unauthorized" }, { status: 401 });
		const server = await this.serverOf(run, name);
		if (!server)
			return Response.json({ error: "no such server" }, { status: 404 });
		const text = words(name);
		const body = request.method === "POST" ? await bodyOf(request) : undefined;
		if (body === null) return new Response(text.tooLarge, { status: 413 });
		const asked = new Asked(request.method, body);
		const cut = new AbortController();
		run.open.add(cut);
		const signal = AbortSignal.any([cut.signal, request.signal]);
		const done = () => run.open.delete(cut);
		signal.addEventListener("abort", done, { once: true });
		try {
			const res = await this.call(run, server, request, asked, body, signal);
			return onEnd(res, done);
		} catch (e) {
			done();
			if (signal.aborted) return new Response(null, { status: 499 });
			const refused = causeOf(e);
			if (refused) return asked.say(await this.refusal(server, refused, text));
			logger.info(`relay: a call to ${name} failed`);
			return asked.say(
				wasSent(e) && !asked.harmless ? text.noAnswer : text.unreachable,
			);
		}
	}

	/** Keeps the question for the person, once per name and address. */
	private async refusal(
		server: ServerRef,
		refused: Refused,
		text: Words,
	): Promise<string> {
		if (refused.code !== "ask") return text.blocked;
		await keepAsk(this.deps.signIns, server, refused);
		return text.ask;
	}

	private async call(
		run: Live,
		server: RelayServer,
		request: Request,
		asked: Asked,
		body: Uint8Array | undefined,
		signal: AbortSignal,
	): Promise<Response> {
		const { signIns } = this.deps;
		const text = words(server.name);
		let kept = await firstReach(this.deps, server);
		const hasKey = server.values.length > 0;
		const holds = !!kept?.signIn || hasKey;
		if (!holds && kept?.ended) return asked.say(text.ended);
		if (holds && !server.unattended && !run.attended() && !asked.harmless)
			return asked.say(text.unattended);

		const sid = request.headers.get("mcp-session-id");
		const session = sid ? run.sessions.get(sid) : undefined;
		const using = kept?.signIn?.id ?? WITH_KEY;
		if (
			sid
				? session?.name !== server.name || session.with !== using
				: request.headers.has("last-event-id")
		)
			// The agent then opens a new session by itself.
			return Response.json(
				{
					jsonrpc: "2.0",
					id: asked.questions[0]?.id ?? null,
					error: { code: -32001, message: "Session not found" },
				},
				{ status: 404 },
			);

		if (
			kept?.signIn?.tokens.refresh_token &&
			clock.now() >= dueAt(kept.signIn)
		) {
			const how = await this.renew(server, kept, kept.signIn);
			if (how !== "ok") return asked.say(text[how]);
			kept = await signIns.read(server);
			if (kept?.signIn?.id !== using) return asked.say(text.changed);
		}

		const no = oneHop(request.headers);
		const headers = new Headers();
		request.headers.forEach((v, k) => {
			if (goesIn(k) && !no.has(k)) headers.set(k, v);
		});
		const init = { method: request.method, headers, body, signal };
		const sentWith = [...signIns.secretsOf(server)];
		const hidden = this.hides(server, sentWith);
		let res = await this.send(server, kept, init);

		if (res.status === 401) {
			await res.body?.cancel();
			const s = kept?.signIn;
			if (!s && !hasKey) return asked.say(text.needsSignIn);
			if (!s) {
				await signIns.change(server, (k) => ({ ...k, refused: true }));
				return asked.say(text.keyRefused);
			}
			if (this.unproven.get(s.id) === s.n)
				return this.turnedDown(server, s, asked);
			const how = await this.renew(server, kept as Kept, s);
			if (how !== "ok") return asked.say(text[how]);
			kept = await signIns.read(server);
			if (kept?.signIn?.id !== s.id) return asked.say(text.changed);
			this.unproven.set(s.id, kept.signIn.n);
			if (!asked.repeatable) return asked.say(text.notRepeated);
			res = await this.send(server, kept, init);
			if (res.status === 401) {
				await res.body?.cancel();
				return this.turnedDown(server, kept.signIn, asked);
			}
		}
		if (kept?.signIn) this.unproven.delete(kept.signIn.id);
		if (kept?.refused)
			await signIns.change(server, (k) => ({ ...k, refused: false }));

		if (res.status === 403) {
			const more = await this.moreAccess(server, kept, res, asked);
			if (more) return asked.say(text.moreAccess);
			if (asked.tools.length) {
				const said = hideText(await res.text(), hidden()).slice(0, 2_000);
				return asked.say(
					`${server.name} refused this call (403). ${said}`.trim(),
				);
			}
		}
		if (res.status >= 300 && res.status < 400) {
			await res.body?.cancel();
			return asked.say(text.moved);
		}
		const opened = res.headers.get("mcp-session-id");
		if (opened && asked.opensSession)
			run.sessions.set(opened, { name: server.name, with: using });
		return this.answer(res, asked, hidden, text, signal);
	}

	/** The service refuses a sign-in it has just renewed. That doesn't end it: the fault may be the service's. */
	private async turnedDown(
		server: RelayServer,
		s: SignIn,
		asked: Asked,
	): Promise<Response> {
		await this.deps.signIns.change(server, (k) =>
			k.signIn?.id === s.id ? { ...k, refused: true } : null,
		);
		return asked.say(words(server.name).refused);
	}

	private send(
		server: RelayServer,
		kept: Kept | null,
		init: {
			method: string;
			headers: Headers;
			body?: Uint8Array;
			signal: AbortSignal;
		},
	): Promise<Response> {
		const headers = new Headers(init.headers);
		for (const [k, v] of Object.entries(server.headers)) headers.set(k, v);
		if (kept?.signIn)
			headers.set("authorization", `Bearer ${kept.signIn.tokens.access_token}`);
		return this.deps.outbound.fetch(
			placeOf(server, kept),
			"server",
			server.url,
			{
				...init,
				headers: Object.fromEntries(headers),
			},
		);
	}

	/** Renews once for every call that waits on it. */
	private renew(
		server: ServerRef & { url: string },
		kept: Kept,
		s: SignIn,
	): Promise<Renewed> {
		const running = this.renewing.get(s.id);
		if (running) return running;
		const run = this.renewOnce(server, kept, s).finally(() =>
			this.renewing.delete(s.id),
		);
		this.renewing.set(s.id, run);
		return run;
	}

	private async renewOnce(
		server: ServerRef & { url: string },
		before: Kept,
		used: SignIn,
	): Promise<Renewed> {
		const { signIns, outbound } = this.deps;
		const now = (await signIns.read(server))?.signIn;
		if (now?.id !== used.id) return "changed";
		// Another call renewed it after this one was sent.
		if (now.n !== used.n) return "ok";
		if (!now.tokens.refresh_token) {
			await signIns.end(server, now.id);
			return "ended";
		}
		let tokens: Tokens;
		try {
			tokens = (await refreshAuthorization(now.service.url, {
				metadata: now.service.metadata as never,
				clientInformation: now.client as never,
				refreshToken: now.tokens.refresh_token,
				...(now.service.resource ? { resource: now.service.resource } : {}),
				fetchFn: async (url, init) => {
					const res = await outbound.fetch(
						placeOf(server, before),
						"service",
						url,
						{
							...(init as object),
							signal: AbortSignal.timeout(30_000),
						},
					);
					// Busy or broken is never a "no": the sign-in stays.
					if (res.status >= 500 || res.status === 429)
						throw new Error("the sign-in service has a problem");
					return res;
				},
			})) as Tokens;
		} catch (e) {
			const refused = causeOf(e);
			if (refused?.code === "ask") {
				await keepAsk(signIns, server, refused, "sign-in");
				return "ask";
			}
			const over =
				e instanceof OAuthError &&
				["invalid_grant", "invalid_client", "unauthorized_client"].includes(
					e.code,
				);
			logger.info(
				`relay: a renewal failed${over ? ", the sign-in is over" : ""}`,
			);
			if (!over) return "signInUnreachable";
			return (await signIns.end(server, now.id)) ? "ended" : "changed";
		}
		const life = Number(tokens.expires_in);
		const expiresAt = life > 0 ? clock.now() + life * 1000 : null;
		if (await signIns.renewed(server, now.id, tokens, expiresAt)) return "ok";
		void giveBack(this.deps, server, before, { ...now, tokens });
		return "changed";
	}

	/** Whether a 403 asks for access this sign-in doesn't have; kept for the person, tool by tool. */
	private async moreAccess(
		server: RelayServer,
		kept: Kept | null,
		res: Response,
		asked: Asked,
	): Promise<boolean> {
		const s = kept?.signIn;
		const wants = extractWWWAuthenticateParams(res);
		if (
			!s ||
			wants.error !== "insufficient_scope" ||
			!wants.scope ||
			!isStrictScopeSuperset(wants.scope, s.scope ?? undefined)
		)
			return false;
		await res.body?.cancel();
		await this.deps.signIns.change(server, (k) =>
			k.signIn?.id === s.id
				? {
						...k,
						needs: {
							scope: computeScopeUnion(k.needs?.scope, wants.scope) ?? "",
							metadata: wants.resourceMetadataUrl?.href ?? null,
							tools: [...new Set([...(k.needs?.tools ?? []), ...asked.tools])],
						},
					}
				: null,
		);
		return true;
	}

	/** What to hide in this answer, read again whenever a renewal changes it. */
	private hides(
		server: RelayServer,
		sentWith: readonly string[],
	): () => readonly string[] {
		const all = new Set([...server.values, ...sentWith]);
		let seen: readonly string[] | undefined;
		let forms: readonly string[] = [];
		return () => {
			const now = this.deps.signIns.secretsOf(server);
			if (now !== seen) {
				seen = now;
				for (const v of now) all.add(v);
				forms = hiddenForms(all);
			}
			return forms;
		};
	}

	private async answer(
		res: Response,
		asked: Asked,
		hidden: () => readonly string[],
		text: Words,
		signal: AbortSignal,
	): Promise<Response> {
		const headers = new Headers();
		const no = oneHop(res.headers);
		res.headers.forEach((v, k) => {
			if (goesOut(k) && !no.has(k) && hideText(v, hidden()) === v)
				headers.set(k, v);
		});
		const { status } = res;
		if (!res.body) return new Response(null, { status, headers });
		if (!res.headers.get("content-type")?.includes("text/event-stream")) {
			const whole = await res.text();
			return new Response(hideText(whole, hidden()), { status, headers });
		}
		return new Response(
			liveAnswer(res.body, asked, hidden, text.noAnswer, signal),
			{ status, headers },
		);
	}
}

/** The service's event stream, hidden as it passes. A question it leaves unanswered gets `lost`. */
function liveAnswer(
	from: ReadableStream<Uint8Array>,
	asked: Asked,
	hidden: () => readonly string[],
	lost: string,
	signal: AbortSignal,
): ReadableStream<Uint8Array> {
	const hide = new HideStream(hidden);
	const reader = from.getReader();
	const waiting = new Map(asked.questions.map((q) => [q.id, q]));
	const decoder = new TextDecoder();
	let line = "";
	// With event ids the agent can ask for the rest itself.
	let resumable = false;
	const read = (bytes: Uint8Array) => {
		const lines = (line + decoder.decode(bytes, { stream: true })).split(
			/\r\n|\r|\n/,
		);
		line = lines.pop() ?? "";
		for (const l of lines) {
			if (l.startsWith("id:")) resumable = true;
			if (!waiting.size || !l.startsWith("data:")) continue;
			try {
				const said = JSON.parse(l.slice(5)) as Rpc | Rpc[];
				for (const m of [said].flat())
					if (m.method === undefined) waiting.delete(m.id);
			} catch {
				// Not an answer.
			}
		}
	};
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			for (;;) {
				const next = await reader
					.read()
					.catch(() => ({ done: true, value: undefined }) as const);
				if (!next.done) {
					read(next.value);
					const out = hide.push(next.value);
					// Nothing to pass on yet: the bytes may begin a secret.
					if (!out.length) continue;
					controller.enqueue(out);
					return;
				}
				const tail = hide.end();
				if (tail.length) controller.enqueue(tail);
				if (waiting.size && !resumable && !signal.aborted)
					for (const m of asked.answers(lost, [...waiting.values()]))
						controller.enqueue(
							Buffer.from(`\n\nevent: message\ndata: ${JSON.stringify(m)}\n\n`),
						);
				controller.close();
				return;
			}
		},
		cancel: (why) => reader.cancel(why),
	});
}

/** `res`, with `done` called once its body has ended or was dropped. */
function onEnd(res: Response, done: () => void): Response {
	if (!res.body) {
		done();
		return res;
	}
	const reader = res.body.getReader();
	return new Response(
		new ReadableStream<Uint8Array>({
			async pull(controller) {
				const next = await reader.read();
				if (next.done) {
					done();
					controller.close();
				} else controller.enqueue(next.value);
			},
			cancel(why) {
				done();
				return reader.cancel(why);
			},
		}),
		{ status: res.status, headers: res.headers },
	);
}

/** The body whole; null when it is over the limit. */
async function bodyOf(request: Request): Promise<Uint8Array | null> {
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const part of request.body ?? []) {
		size += part.length;
		if (size > MAX_BODY) return null;
		parts.push(part);
	}
	return Buffer.concat(parts);
}

export const placeOf = (
	server: ServerRef & { url: string },
	kept: Kept | null,
): ServerPlace => ({
	id: server.id,
	url: server.url,
	inside: kept?.inside ?? null,
	allowed: kept?.allowed ?? [],
});

/** What is held, with where the server was the first time PrismaLens went there. */
export async function firstReach(
	{ signIns, outbound }: Pick<RelayDeps, "signIns" | "outbound">,
	server: ServerRef & { url: string },
): Promise<Kept | null> {
	const kept = await signIns.read(server);
	if (kept && kept.inside !== null) return kept;
	const inside = await outbound.insideNow(server);
	if (inside === null) return kept;
	await signIns.change(server, (k) =>
		k.inside === null ? { ...k, inside } : null,
	);
	return signIns.read(server);
}

type Held = Pick<NewSignIn, "client" | "service" | "tokens">;

/** Asks the service to forget a sign-in; true when it says it has. */
export async function revoke(
	outbound: Outbound,
	place: ServerPlace,
	{ client, service, tokens }: Held,
): Promise<boolean> {
	const said = service.metadata as
		| {
				revocation_endpoint?: string;
				revocation_endpoint_auth_methods_supported?: string[];
				token_endpoint_auth_methods_supported?: string[];
		  }
		| undefined;
	if (!said?.revocation_endpoint) return false;
	const { client_id: id, client_secret: secret } = client;
	const how = selectClientAuthMethod(
		client as never,
		said.revocation_endpoint_auth_methods_supported ??
			said.token_endpoint_auth_methods_supported ??
			[],
	);
	const headers = new Headers({
		"content-type": "application/x-www-form-urlencoded",
	});
	const body = new URLSearchParams({
		token: tokens.refresh_token ?? tokens.access_token,
		token_type_hint: tokens.refresh_token ? "refresh_token" : "access_token",
	});
	if (how === "client_secret_basic")
		headers.set(
			"authorization",
			`Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret ?? "")}`).toString("base64")}`,
		);
	else {
		body.set("client_id", id);
		if (secret) body.set("client_secret", secret);
	}
	try {
		const res = await outbound.fetch(
			place,
			"service",
			said.revocation_endpoint,
			{
				method: "POST",
				headers: Object.fromEntries(headers),
				body: body.toString(),
				signal: AbortSignal.timeout(10_000),
			},
		);
		await res.body?.cancel();
		return res.status === 200;
	} catch {
		return false;
	}
}

/**
 * Has the service forget tokens that came too late to keep. Some services end every sign-in of a
 * client with one token, so they stay when the sign-in held now has the same client. Never throws.
 */
export async function giveBack(
	{ signIns, outbound }: Pick<RelayDeps, "signIns" | "outbound">,
	server: ServerRef & { url: string },
	before: Kept | null,
	late: Held,
): Promise<boolean> {
	try {
		const now = (await signIns.read(server))?.signIn;
		if (now?.client.client_id === late.client.client_id) return false;
		return await revoke(outbound, placeOf(server, before), late);
	} catch {
		return false;
	}
}

/** Adds a refused address to what the person is asked, once. */
export async function keepAsk(
	signIns: SignIns,
	server: ServerRef,
	{ host, port, address, who }: Refused,
	what: "server" | "sign-in" = who === "server" ? "server" : "sign-in",
): Promise<void> {
	const id = createHash("sha256")
		.update(`${host}:${port} ${address}`)
		.digest("base64url")
		.slice(0, 22);
	await signIns.change(server, (k) =>
		k.asks.some((a) => a.id === id)
			? null
			: {
					...k,
					asks: [...k.asks, { id, host, port, address, what }].slice(-8),
				},
	);
}
