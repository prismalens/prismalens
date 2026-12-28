// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { generateKeyPairSync, randomBytes } from "node:crypto";
import type {
	IncomingMessage,
	RequestListener,
	ServerResponse,
} from "node:http";
import Provider, { errors, interactionPolicy } from "oidc-provider";
import { now } from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import { UNUSED_DAYS } from "./grant.js";
import { kindOf } from "./registration.js";
import {
	REQUEST_SECONDS,
	type SignInAddress,
	type SignInRecords,
} from "./sign-in-records.js";
import type { SignInRequests } from "./sign-in-requests.js";
import type { ToolClientLimits } from "./tool-clients.service.js";

const logger = new Logger({ context: "ToolClientSignIn" });

/** The one right an app asks for; what it may really do is in its limits. */
export const SCOPE = "threads";
/** There is one owner, and no account to pick. */
const OWNER = "owner";
const ACCESS_TOKEN_SECONDS = 60 * 60;
const CODE_SECONDS = 60;
/** The library wants an end for a sign-in. Ours ends by use, not by the calendar. */
const NO_FIXED_END_SECONDS = 100 * 365 * 86_400;

export const PATHS = {
	mcp: "/mcp",
	registration: "/register",
	token: "/token",
	revocation: "/revoke",
	server: "/.well-known/oauth-authorization-server",
	resource: "/.well-known/oauth-protected-resource/mcp",
	resourceAtRoot: "/.well-known/oauth-protected-resource",
} as const;

const AUTHORIZATION = "/auth";

export interface TokenHolder {
	signInId: string;
}

/** Where the app's own pages for one address's sign-ins are. */
export const pagePath = (address: SignInAddress): string =>
	`/connect/${address}`;

/** Holds what shows a request's page that this browser opened it. Sent only with that page's question. */
export const viewCookie = (address: SignInAddress): string =>
	`pl_connect_${address}_view`;

const { Check, Prompt } = interactionPolicy;

/** Always asks the person, also in a browser that allowed this app before. */
function askEveryTime() {
	return [
		new Prompt({ name: "login", requestable: true }),
		new Prompt(
			{ name: "consent", requestable: true },
			new Check("not_allowed", "the owner has to allow this", (ctx) =>
				ctx.oidc.result?.consent?.grantId
					? Check.NO_NEED_TO_PROMPT
					: Check.REQUEST_PROMPT,
			),
		),
	];
}

/**
 * The sign-in server of one address. Apps reach its registration and tokens on that address; the
 * page a browser opens is on the app's own (`page`), because a browser sends the owner's cookie to
 * every port of a host.
 */
export class SignInServer {
	readonly resource: string;
	private readonly provider: Provider;
	private readonly answer: RequestListener;

	constructor(
		readonly address: SignInAddress,
		/** As apps are given it, such as `http://localhost:6474`. */
		readonly origin: string,
		/** The app's own origin, where the person's browser goes. Null: not listening yet. */
		private readonly pageOrigin: () => string | null,
		private readonly records: SignInRecords,
		private readonly requests: SignInRequests,
	) {
		this.resource = `${origin}${PATHS.mcp}`;
		this.provider = this.build();
		this.answer = this.provider.callback();
	}

	private build(): Provider {
		const page = pagePath(this.address);
		const resource = this.resource;
		const key = generateKeyPairSync("ec", { namedCurve: "P-256" });
		const provider = new Provider(this.origin, {
			adapter: this.records.adapter,
			routes: {
				authorization: AUTHORIZATION,
				token: PATHS.token,
				registration: PATHS.registration,
				revocation: PATHS.revocation,
			},
			clientAuthMethods: ["none"],
			clientDefaults: {
				token_endpoint_auth_method: "none",
				application_type: "native",
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				id_token_signed_response_alg: "ES256",
			},
			responseTypes: ["code"],
			scopes: [SCOPE],
			pkce: { required: () => true },
			// We hand out no signed tokens; the library insists on a key.
			jwks: {
				keys: [{ ...key.privateKey.export({ format: "jwk" }), use: "sig" }],
			},
			enabledJWA: { idTokenSigningAlgValues: ["ES256"] },
			features: {
				devInteractions: { enabled: false },
				userinfo: { enabled: false },
				rpInitiatedLogout: { enabled: false },
				registration: { enabled: true, issueRegistrationAccessToken: false },
				revocation: { enabled: true },
				resourceIndicators: {
					enabled: true,
					defaultResource: () => resource,
					useGrantedResource: () => true,
					getResourceServerInfo: (_ctx, asked) => {
						if (asked !== resource) throw new errors.InvalidTarget();
						return {
							scope: SCOPE,
							accessTokenTTL: ACCESS_TOKEN_SECONDS,
							accessTokenFormat: "opaque",
						};
					},
				},
			},
			// Nothing an app registers may make PrismaLens call out.
			fetch: async () => {
				throw new Error("The sign-in server calls no address");
			},
			clientBasedCORS: () => false,
			findAccount: (_ctx, id) =>
				id === OWNER
					? { accountId: OWNER, claims: () => ({ sub: OWNER }) }
					: undefined,
			loadExistingGrant: async (ctx) => {
				const id = ctx.oidc.result?.consent?.grantId;
				return id ? ctx.oidc.provider.Grant.find(id) : undefined;
			},
			interactions: {
				policy: askEveryTime(),
				url: (ctx, request) => {
					const name = ctx.oidc.client?.clientName ?? "";
					const secret = this.requests.add({
						uid: request.uid,
						address: this.address,
						registration: String(request.params.client_id),
						name,
						kind: kindOf(name),
						returnsTo: new URL(String(request.params.redirect_uri)).hostname,
						seconds: REQUEST_SECONDS,
					});
					ctx.cookies.set(viewCookie(this.address), secret, {
						path: `/api/tool-clients/sign-in/${this.address}/${request.uid}`,
						httpOnly: true,
						sameSite: "lax",
						signed: false,
						maxAge: REQUEST_SECONDS * 1000,
					});
					return `${page}/requests/${request.uid}`;
				},
			},
			issueRefreshToken: () => true,
			rotateRefreshToken: true,
			expiresWithSession: () => false,
			cookies: {
				names: {
					session: `pl_connect_${this.address}`,
					interaction: `pl_connect_${this.address}_request`,
					resume: `pl_connect_${this.address}_resume`,
				},
				long: { httpOnly: true, sameSite: "lax", path: page, signed: true },
				short: { httpOnly: true, sameSite: "lax", signed: true },
				// New at each start: a sign-in in progress then has to begin again.
				keys: [randomBytes(32).toString("base64url")],
			},
			ttl: {
				AccessToken: ACCESS_TOKEN_SECONDS,
				AuthorizationCode: CODE_SECONDS,
				Grant: NO_FIXED_END_SECONDS,
				Interaction: REQUEST_SECONDS,
				RefreshToken: UNUSED_DAYS * 86_400,
				Session: REQUEST_SECONDS,
			},
			renderError: (ctx, out) => {
				ctx.type = "text/plain";
				ctx.body = `${out.error}: ${out.error_description ?? ""}`;
			},
		});
		// Safe only because `hand` sets the one header it then reads and drops the rest.
		provider.proxy = true;
		provider.on("interaction.ended", (ctx) => {
			const uid = ctx.oidc.entities.Interaction?.uid;
			if (uid) this.requests.left(uid);
		});
		provider.on("server_error", (_ctx, error) =>
			logger.error("The sign-in server failed", error),
		);
		return provider;
	}

	/** Serves the library a request as if it came to `origin`, whatever its headers say. */
	private hand(
		req: IncomingMessage,
		res: ServerResponse,
		origin: string,
	): void {
		const { host, protocol } = new URL(origin);
		for (const name of Object.keys(req.headers))
			if (name.startsWith("x-forwarded-")) delete req.headers[name];
		req.headers.host = host;
		req.headers["x-forwarded-proto"] = protocol.slice(0, -1);
		this.answer(req, res);
	}

	/** Registration, tokens and giving a sign-in back; the caller has checked the path. */
	serve(req: IncomingMessage, res: ServerResponse): void {
		this.hand(req, res, this.origin);
	}

	/** The browser's two steps, on the app's own address: opening a sign-in, and going on after the answer. */
	readonly page = (req: IncomingMessage, res: ServerResponse): void => {
		const origin = this.pageOrigin();
		const prefix = pagePath(this.address);
		const full = (req as { originalUrl?: string }).originalUrl ?? req.url ?? "";
		const url = new URL(full, "http://page.invalid");
		const inner = url.pathname.slice(prefix.length);
		if (
			!origin ||
			req.method !== "GET" ||
			!url.pathname.startsWith(`${prefix}/`) ||
			!/^\/auth(\/[\w-]+)?$/.test(inner)
		) {
			res.statusCode = 404;
			res.end();
			return;
		}
		if (inner === AUTHORIZATION && !url.searchParams.has("scope"))
			url.searchParams.set("scope", SCOPE);
		req.url = `${inner}${url.search}`;
		Object.assign(req, { originalUrl: `${prefix}${req.url}` });
		this.hand(req, res, origin);
	};

	/** What an app reads to find its way; null until the app itself listens. */
	metadata(): object | null {
		const page = this.pageOrigin();
		if (!page) return null;
		return {
			issuer: this.origin,
			authorization_endpoint: `${page}${pagePath(this.address)}${AUTHORIZATION}`,
			token_endpoint: `${this.origin}${PATHS.token}`,
			registration_endpoint: `${this.origin}${PATHS.registration}`,
			revocation_endpoint: `${this.origin}${PATHS.revocation}`,
			response_types_supported: ["code"],
			response_modes_supported: ["query"],
			grant_types_supported: ["authorization_code", "refresh_token"],
			code_challenge_methods_supported: ["S256"],
			token_endpoint_auth_methods_supported: ["none"],
			revocation_endpoint_auth_methods_supported: ["none"],
			scopes_supported: [SCOPE],
			authorization_response_iss_parameter_supported: true,
		};
	}

	resourceMetadata(): object {
		return {
			resource: this.resource,
			authorization_servers: [this.origin],
			scopes_supported: [SCOPE],
			bearer_methods_supported: ["header"],
			resource_name: "PrismaLens",
		};
	}

	/** Whose token this is; null for one we don't know, or one for another address. */
	async holder(token: string): Promise<TokenHolder | null> {
		const found = await this.provider.AccessToken.find(token);
		if (!found?.grantId || found.aud !== this.resource) return null;
		return { signInId: found.grantId };
	}

	/** The connected app a registration belongs to, if it ever was one. */
	clientOf(registration: string): Promise<string | null> {
		return this.records.clientOf(registration);
	}

	/**
	 * Writes the person's answer to one request. Only the browser that opened it can go on to
	 * `continueTo`. Null: the request ended, or has its answer. One at a time for a request.
	 */
	async decide(
		uid: string,
		limits: ToolClientLimits | null,
	): Promise<{ continueTo: string; signInId: string | null } | null> {
		const request = await this.provider.Interaction.find(uid);
		if (!request || request.result) return null;
		const clientId = String(request.params.client_id);
		let signInId: string | null = null;
		if (limits) {
			const app = await this.provider.Client.find(clientId);
			if (!app) return null;
			const grant = new this.provider.Grant({ accountId: OWNER, clientId });
			grant.addOIDCScope(SCOPE);
			grant.addResourceScope(this.resource, SCOPE);
			const grantId = await grant.save();
			const claimedName = app.clientName ?? "";
			await this.records.allow(grantId, {
				clientId,
				claimedName,
				kind: kindOf(claimedName),
				limits,
			});
			signInId = grantId;
			request.result = {
				login: { accountId: OWNER, remember: false },
				consent: { grantId },
			};
		} else request.result = { error: "access_denied" };
		await request.save(request.exp - Math.floor(now() / 1000));
		return { continueTo: request.returnTo, signInId };
	}
}
