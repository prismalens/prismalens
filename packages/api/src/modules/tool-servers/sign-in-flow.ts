// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One press of Sign in, from the start link to the service's return. The MCP client library does
 * the protocol; this keeps each press to one browser, one server and ten minutes.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
	auth,
	computeScopeUnion,
	discoverOAuthServerInfo,
	extractWWWAuthenticateParams,
	OAuthClientFlowError,
	type OAuthClientProvider,
	OAuthError,
	RegistrationRejectedError,
	selectClientAuthMethod,
} from "@modelcontextprotocol/client";
import { Logger } from "@prismalens/logger";
import { readCookie } from "../../core/auth/device-cookie.js";
import * as clock from "../../core/clock.js";
import { causeOf, type Outbound, problemOf, sameSite } from "./outbound.js";
import { firstReach, keepAsk, placeOf } from "./relay.js";
import type {
	Kept,
	NewSignIn,
	ServerRef,
	SignInProblem,
	SignIns,
} from "./sign-ins.js";

const logger = new Logger({ context: "ToolSignIn" });

const LINK_MS = 60_000;
const SIGN_IN_MS = 600_000;
const REQUEST_MS = 30_000;
const COOKIE = "pl_signin_";

export interface SignInServer extends ServerRef {
	name: string;
	url: string;
}
/** The return address of one server; it goes to the service, and into the person's own client there. */
export const returnPath = (serverId: string) =>
	`/api/mcp/sign-in/${serverId}/return`;

/** A sign-in that didn't work out, as the row says it. */
class Failed extends Error {
	/** Null when the row already asks the person something. */
	constructor(readonly problem: SignInProblem | null) {
		super(problem ?? "asked");
		this.name = "Failed";
	}
}

interface Attempt {
	/** The OAuth `state`: only the service's return carries it. */
	id: string;
	server: SignInServer;
	press: string;
	/** Cleared by its one use. */
	link: string | null;
	linkUntil: number;
	until: number;
	origin: string;
	cookieName: string;
	cookie: string;
	/** Where the service wants the person, or why it didn't get that far. */
	ready: Promise<{ to: string } | { failed: true }>;
	timer: ReturnType<typeof clock.setTimeout>;
	scope?: string;
	metadataUrl?: URL;
	provider?: Provider;
}
type Discovery = Awaited<ReturnType<typeof discoverOAuthServerInfo>>;
interface Provider extends OAuthClientProvider {
	made: Partial<NewSignIn> & { to?: string };
}

const random = (bytes = 32) => randomBytes(bytes).toString("base64url");
const same = (a: string, b: string) => {
	const [x, y] = [Buffer.from(a), Buffer.from(b)];
	return x.length === y.length && timingSafeEqual(x, y);
};

export class SignInFlow {
	private readonly attempts = new Map<string, Attempt>();

	constructor(
		private readonly deps: { signIns: SignIns; outbound: Outbound },
		private readonly changed: (name: string) => void = () => undefined,
	) {}

	/** When the person pressed Sign in, while that goes on; null otherwise. */
	signingInSince(server: ServerRef): number | null {
		const attempt = [...this.attempts.values()].find(
			(a) => a.server.id === server.id,
		);
		return attempt ? attempt.until - SIGN_IN_MS : null;
	}

	/** A link that starts the sign-in once, in the browser that opens it. Asking the service goes on meanwhile. */
	start(
		server: SignInServer,
		o: { origin: string; moreAccess: boolean },
	): { url: string; expiresAt: Date } {
		this.drop(server);
		const link = random(24);
		const now = clock.now();
		const attempt: Attempt = {
			id: random(),
			server,
			press: this.deps.signIns.press(server),
			link,
			linkUntil: now + LINK_MS,
			until: now + SIGN_IN_MS,
			origin: o.origin,
			cookieName: COOKIE + randomBytes(6).toString("hex"),
			cookie: random(),
			ready: Promise.resolve({ failed: true as const }),
			timer: clock.setTimeout(
				() => void this.fail(attempt, "link-expired"),
				LINK_MS,
			),
		};
		this.attempts.set(attempt.id, attempt);
		attempt.ready = this.prepare(attempt, o.moreAccess).then(
			(to) => ({ to }),
			async (e) => {
				await this.fail(attempt, await this.problemOf(attempt, e));
				return { failed: true as const };
			},
		);
		return {
			url: `${o.origin}/api/mcp/sign-in/start?link=${link}`,
			expiresAt: new Date(attempt.linkUntil),
		};
	}

	/** The person's browser opens the link: on to the service, with this browser marked as the one that may finish. */
	async open(
		link: string,
	): Promise<{ to: string; cookie?: string; server?: string }> {
		const attempt = [...this.attempts.values()].find(
			(a) => a.link !== null && same(a.link, link),
		);
		if (!attempt || clock.now() > attempt.linkUntil)
			return { to: toolsPage(null, false) };
		attempt.link = null;
		clock.clearTimeout(attempt.timer);
		attempt.timer = clock.setTimeout(
			() => void this.fail(attempt, "took-too-long"),
			attempt.until - clock.now(),
		);
		const ready = await attempt.ready;
		if ("failed" in ready) return { to: toolsPage(attempt.server.name, false) };
		const secure = attempt.origin.startsWith("https:") ? "; Secure" : "";
		return {
			to: ready.to,
			cookie:
				`${attempt.cookieName}=${attempt.cookie}; HttpOnly; SameSite=Lax; ` +
				`Path=${returnPath(attempt.server.id)}; Max-Age=${SIGN_IN_MS / 1000}${secure}`,
		};
	}

	/** The service sends the person back. Nothing is used up until every check has passed. */
	async finish(
		serverId: string,
		query: Readonly<Record<string, string | undefined>>,
		cookies: string | undefined,
	): Promise<{ to: string }> {
		const attempt = this.attempts.get(query.state ?? "");
		if (
			!attempt?.provider ||
			attempt.server.id !== serverId ||
			attempt.link !== null ||
			clock.now() > attempt.until ||
			!same(readCookie(cookies, attempt.cookieName) ?? "", attempt.cookie)
		)
			return { to: toolsPage(null, false) };
		const { name } = attempt.server;
		const issuer = attempt.provider.made.service?.metadata as
			| {
					issuer?: string;
					authorization_response_iss_parameter_supported?: boolean;
			  }
			| undefined;
		if (
			query.iss === undefined
				? issuer?.authorization_response_iss_parameter_supported
				: query.iss !== issuer?.issuer
		)
			return { to: toolsPage(name, false) };
		// Used up: the same return can't come twice.
		this.attempts.delete(attempt.id);
		clock.clearTimeout(attempt.timer);
		try {
			if (query.error)
				throw new Failed(
					query.error === "access_denied"
						? "refused-by-person"
						: "refused-by-service",
				);
			if (!query.code) throw new Failed("refused-by-service");
			await auth(attempt.provider, {
				serverUrl: attempt.server.url,
				authorizationCode: query.code,
				iss: query.iss,
				scope: attempt.scope,
				resourceMetadataUrl: attempt.metadataUrl,
				fetchFn: await this.fetchFor(attempt.server),
			});
			const { made } = attempt.provider;
			const kept = await this.deps.signIns.save(attempt.server, attempt.press, {
				...(made as NewSignIn),
				scope:
					(made.tokens?.scope as string | undefined) ?? attempt.scope ?? null,
			});
			this.changed(name);
			return { to: toolsPage(name, kept) };
		} catch (e) {
			await this.keepProblem(attempt, await this.problemOf(attempt, e, true));
			return { to: toolsPage(name, false) };
		}
	}

	/** Forgets a sign-in that hasn't come back; its return is then refused. */
	cancel(server: ServerRef): void {
		this.deps.signIns.cancel(server);
		this.drop(server);
	}

	private drop(server: ServerRef): void {
		for (const a of this.attempts.values())
			if (a.server.id === server.id) {
				clock.clearTimeout(a.timer);
				this.attempts.delete(a.id);
			}
	}

	private async fail(
		attempt: Attempt,
		problem: SignInProblem | null,
	): Promise<void> {
		if (!this.attempts.delete(attempt.id)) return;
		clock.clearTimeout(attempt.timer);
		await this.keepProblem(attempt, problem);
	}

	private async keepProblem(
		{ server, press }: Attempt,
		problem: SignInProblem | null,
	): Promise<void> {
		// A newer press has its own outcome.
		if (this.deps.signIns.isNewest(server, press))
			await this.deps.signIns
				.change(server, (k) => ({ ...k, problem }))
				.catch(() => logger.warn("Could not keep why a sign-in failed"));
		this.changed(server.name);
	}

	/** Asks the server and its sign-in service what they need; answers where the person goes. */
	private async prepare(
		attempt: Attempt,
		moreAccess: boolean,
	): Promise<string> {
		const { signIns, outbound } = this.deps;
		const { server } = attempt;
		const kept = await firstReach(this.deps, server);
		const place = placeOf(server, kept);
		const probe = await outbound.fetch(place, "server", server.url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping" }),
			signal: AbortSignal.timeout(REQUEST_MS),
		});
		const asks = extractWWWAuthenticateParams(probe);
		await probe.body?.cancel();
		const needs = moreAccess ? kept?.needs : null;
		attempt.metadataUrl = needs?.metadata
			? new URL(needs.metadata)
			: asks.resourceMetadataUrl;
		attempt.scope = computeScopeUnion(
			kept?.signIn?.scope ?? undefined,
			needs?.scope,
			asks.scope,
		);
		const fetchFn = await this.fetchFor(server);
		const found = await discoverOAuthServerInfo(server.url, {
			resourceMetadataUrl: attempt.metadataUrl,
			fetchFn,
		});
		const service = found.authorizationServerMetadata;
		if (!service) throw new Failed("no-self-registration");
		if (!service.code_challenge_methods_supported?.includes("S256"))
			throw new Failed("unsafe-sign-in");
		if (!kept?.client && !service.registration_endpoint)
			throw new Failed("no-self-registration");
		// All of them before the person goes anywhere, so a refusal comes while they still look.
		for (const url of [
			service.authorization_endpoint,
			service.token_endpoint,
			service.registration_endpoint,
			(service as { revocation_endpoint?: string }).revocation_endpoint,
		])
			if (url) await outbound.check(place, "service", new URL(url));
		const at = new URL(service.authorization_endpoint).hostname;
		await signIns.change(server, (k) => ({
			...k,
			problem: null,
			signsIn: true,
			signsInAt: sameSite(at, new URL(server.url).hostname) ? null : at,
		}));
		this.changed(server.name);
		const provider = this.providerFor(attempt, found, kept?.client ?? null);
		attempt.provider = provider;
		await auth(provider, {
			serverUrl: server.url,
			scope: attempt.scope,
			resourceMetadataUrl: attempt.metadataUrl,
			fetchFn,
		});
		if (!provider.made.to) throw new Failed("refused-by-service");
		return provider.made.to;
	}

	/** The library's view of one attempt: it reads and writes only that. */
	private providerFor(
		attempt: Attempt,
		found: Discovery,
		own: { id: string; secret?: string } | null,
	): Provider {
		const back = attempt.origin + returnPath(attempt.server.id);
		let verifier = "";
		let discovered: unknown = found;
		const made: Provider["made"] = {
			client: own
				? {
						client_id: own.id,
						...(own.secret ? { client_secret: own.secret } : {}),
					}
				: undefined,
			service: {
				url: String(found.authorizationServerUrl),
				metadata: found.authorizationServerMetadata,
				resource: found.resourceMetadata?.resource ?? null,
			},
		};
		return {
			made,
			redirectUrl: back,
			clientMetadata: {
				client_name: "PrismaLens",
				redirect_uris: [back],
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
			},
			state: () => attempt.id,
			clientInformation: () => made.client as never,
			saveClientInformation: (c) => {
				made.client = c as NewSignIn["client"];
			},
			tokens: () => undefined,
			saveTokens: (t) => {
				const life = Number(t.expires_in);
				made.tokens = t as NewSignIn["tokens"];
				made.expiresAt = life > 0 ? clock.now() + life * 1000 : null;
			},
			redirectToAuthorization: (url) => {
				made.to = url.href;
			},
			saveCodeVerifier: (v) => {
				verifier = v;
			},
			codeVerifier: () => verifier,
			saveDiscoveryState: (d) => {
				discovered = d;
			},
			discoveryState: () => discovered as never,
		};
	}

	private async fetchFor(server: SignInServer) {
		const { signIns, outbound } = this.deps;
		return async (url: string | URL, init?: object): Promise<Response> => {
			const place = placeOf(server, await signIns.read(server));
			const res = await outbound.fetch(place, "service", url, {
				...init,
				signal: AbortSignal.timeout(REQUEST_MS),
			});
			if (res.status >= 500 || res.status === 429)
				throw new Failed("service-error");
			return res;
		};
	}

	private async problemOf(
		attempt: Attempt,
		e: unknown,
		exchanging = false,
	): Promise<SignInProblem | null> {
		for (let x = e; x instanceof Error; x = x.cause)
			if (x instanceof Failed) return x.problem;
		const refused = causeOf(e);
		if (refused?.code === "ask") {
			await keepAsk(this.deps.signIns, attempt.server, refused);
			return null;
		}
		if (refused) return "unsafe-sign-in";
		if (e instanceof RegistrationRejectedError) return "no-self-registration";
		if (e instanceof OAuthClientFlowError) return "unsafe-sign-in";
		if (e instanceof OAuthError)
			return ["invalid_client", "unauthorized_client"].includes(e.code)
				? "client-refused"
				: "refused-by-service";
		logger.info(
			`sign-in: ${exchanging ? "the return" : "the start"} for a server failed`,
		);
		return problemOf(e);
	}

	/** Asks the service to forget a sign-in that was held; true when it says it has. */
	async revoke(server: SignInServer, held: Kept): Promise<boolean> {
		const was = held.signIn;
		if (!was) return false;
		const service = was.service.metadata as
			| {
					revocation_endpoint?: string;
					revocation_endpoint_auth_methods_supported?: string[];
					token_endpoint_auth_methods_supported?: string[];
			  }
			| undefined;
		if (!service?.revocation_endpoint) return false;
		const { client_id: id, client_secret: secret } = was.client;
		const how = selectClientAuthMethod(
			was.client as never,
			service.revocation_endpoint_auth_methods_supported ??
				service.token_endpoint_auth_methods_supported ??
				[],
		);
		const headers = new Headers({
			"content-type": "application/x-www-form-urlencoded",
		});
		const body = new URLSearchParams({
			token: was.tokens.refresh_token ?? was.tokens.access_token,
			token_type_hint: was.tokens.refresh_token
				? "refresh_token"
				: "access_token",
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
			const res = await this.deps.outbound.fetch(
				placeOf(server, held),
				"service",
				service.revocation_endpoint,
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
}

/** Back to the Tools page; the row there says why, so no reason and no secret is in the address. */
const toolsPage = (server: string | null, done: boolean) =>
	`/settings?tab=tools${server ? `&server=${server}` : ""}&signIn=${done ? "done" : "failed"}`;
