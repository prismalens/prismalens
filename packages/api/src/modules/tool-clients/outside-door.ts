// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type IncomingHttpHeaders,
	IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import { Readable } from "node:stream";
import { Logger } from "@prismalens/logger";
import { bearerOf } from "../gateway/run-tokens.js";
import { MinuteLimit } from "./minute-limit.js";
import { registrationOf } from "./registration.js";
import { PATHS, SCOPE, type SignInServer } from "./sign-in-server.js";

const logger = new Logger({ context: "ToolClientDoor" });

const REGISTRATIONS_PER_MINUTE = 20;
const CALLS_PER_MINUTE = 600;
const FORM_BYTES = 16 * 1024;
const CALL_BYTES = 1024 * 1024;

/** Headers a proxy adds. On the local port one of these means the call is not from this computer. */
const FORWARDED =
	/^(forwarded|via|x-forwarded-.*|x-real-ip|x-original-.*|cf-.*|tailscale-.*|true-client-ip)$/;
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;

/** A connected app, as a call of it is served. */
export interface AppCall {
	clientId: string;
	signInId: string;
}

export interface DoorOptions {
	signIn: SignInServer;
	/** Whether a program an agent of ours started holds this connection. */
	inside(connection: {
		clientPort: number;
		serverPort: number;
	}): Promise<boolean>;
	/** The connected app of a sign-in, if it may still call. */
	app(signInId: string): Promise<AppCall | null>;
	/** Answers a call that passed every check. */
	call(app: AppCall, request: Request): Promise<Response>;
}

/** What outside apps can ask of one address, and the checks before each answer. */
export class OutsideDoor {
	private readonly registrations = new MinuteLimit(REGISTRATIONS_PER_MINUTE);
	private readonly calls = new Map<string, MinuteLimit>();
	/** A connection keeps the program that opened it, so one look is enough. */
	private readonly insides = new WeakMap<Socket, Promise<boolean>>();
	private readonly host: string;

	constructor(private readonly o: DoorOptions) {
		this.host = new URL(o.signIn.origin).host;
	}

	readonly handle = (req: IncomingMessage, res: ServerResponse): void => {
		this.route(req, res).catch((error) => {
			if (statusOf(error) === 429) return deny(res, 429, "slow_down");
			logger.error("A call from an outside app failed", error);
			if (res.headersSent) res.destroy();
			else deny(res, 500, "server_error");
		});
	};

	private async route(req: IncomingMessage, res: ServerResponse) {
		const { signIn } = this.o;
		if (!LOOPBACK.test(req.socket.remoteAddress ?? ""))
			return deny(res, 403, "forbidden");
		// The port says which address this is, never a header: a proxy may send any host it likes.
		if (signIn.address === "local" && !isDirect(req.headers, this.host))
			return deny(res, 403, "wrong_address");
		if (req.headers.origin !== undefined)
			return deny(res, 403, "browser_refused");
		const path = (req.url ?? "").split("?")[0];
		const { method } = req;
		if (path === PATHS.mcp) return this.mcp(req, res);
		if (method === "GET") {
			if (path === PATHS.resource || path === PATHS.resourceAtRoot)
				return json(res, 200, signIn.resourceMetadata());
			if (path === PATHS.server) {
				const metadata = signIn.metadata();
				return metadata ? json(res, 200, metadata) : deny(res, 503, "starting");
			}
		}
		if (method === "POST") {
			if (path === PATHS.registration) return this.register(req, res);
			if (path === PATHS.token || path === PATHS.revocation)
				return this.form(req, res);
		}
		return deny(res, 404, "not_found");
	}

	private async register(req: IncomingMessage, res: ServerResponse) {
		if (!/^application\/json\b/i.test(req.headers["content-type"] ?? ""))
			return deny(res, 415, "json_only");
		if (!this.registrations.take()) return deny(res, 429, "slow_down");
		const raw = await bodyOf(req, FORM_BYTES);
		if (!raw) return deny(res, 413, "too_large");
		if (await this.isInside(req)) return deny(res, 403, "inside_agent");
		const app = registrationOf(parsed(raw));
		if (!app)
			return deny(
				res,
				400,
				"invalid_redirect_uri",
				"redirect_uris needs an http address on localhost",
			);
		this.o.signIn.serve(withBody(req, JSON.stringify(app)), res);
	}

	/** Tokens. A program inside an agent gets none from a code; a refresh is let through, or the app outside that shares its sign-in would lose it. */
	private async form(req: IncomingMessage, res: ServerResponse) {
		const raw = await bodyOf(req, FORM_BYTES);
		if (!raw) return deny(res, 413, "too_large");
		const grant = new URLSearchParams(raw.toString("utf8")).get("grant_type");
		if (grant === "authorization_code" && (await this.isInside(req)))
			return deny(res, 403, "inside_agent");
		this.o.signIn.serve(withBody(req, raw), res);
	}

	private async mcp(req: IncomingMessage, res: ServerResponse) {
		const raw = await bodyOf(req, CALL_BYTES);
		if (!raw) return deny(res, 413, "too_large");
		const token = bearerOf(req.headers.authorization);
		const holder = token ? await this.o.signIn.holder(token) : null;
		if (!holder) return this.askToSignIn(res, Boolean(token));
		if (!this.callsOf(holder.signInId).take())
			return deny(res, 429, "slow_down");
		const app = await this.o.app(holder.signInId);
		if (!app) return this.askToSignIn(res, true);
		if (await this.isInside(req))
			return deny(
				res,
				403,
				"inside_agent",
				"This runs inside a PrismaLens thread. Use the prismalens tools you already have.",
			);
		await send(res, await this.o.call(app, webRequest(req, res, raw)));
	}

	private askToSignIn(res: ServerResponse, hadToken: boolean): void {
		const { origin } = this.o.signIn;
		res.setHeader(
			"WWW-Authenticate",
			`Bearer ${hadToken ? 'error="invalid_token", ' : ""}resource_metadata="${origin}${PATHS.resource}", scope="${SCOPE}"`,
		);
		deny(res, 401, hadToken ? "invalid_token" : "sign_in_needed");
	}

	private callsOf(signInId: string): MinuteLimit {
		let limit = this.calls.get(signInId);
		if (!limit) {
			// Only sign-ins with a live token get here, so this holds as many as there were apps.
			limit = new MinuteLimit(CALLS_PER_MINUTE);
			this.calls.set(signInId, limit);
		}
		return limit;
	}

	private isInside({ socket }: IncomingMessage): Promise<boolean> {
		let inside = this.insides.get(socket);
		if (!inside) {
			inside = this.o.inside({
				clientPort: socket.remotePort ?? 0,
				serverPort: socket.localPort ?? 0,
			});
			this.insides.set(socket, inside);
		}
		return inside;
	}
}

function isDirect(headers: IncomingHttpHeaders, host: string): boolean {
	return (
		headers.host?.toLowerCase() === host &&
		!Object.keys(headers).some((name) => FORWARDED.test(name))
	);
}

const statusOf = (error: unknown): unknown =>
	(error as { status?: unknown } | null)?.status;

function parsed(raw: Buffer): unknown {
	try {
		return JSON.parse(raw.toString("utf8"));
	} catch {
		return null;
	}
}

/** Null: longer than `max`. */
async function bodyOf(
	req: IncomingMessage,
	max: number,
): Promise<Buffer | null> {
	if (Number(req.headers["content-length"] ?? 0) > max) return null;
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req.iterator({ destroyOnReturn: false })) {
		size += (chunk as Buffer).length;
		if (size > max) return null;
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks);
}

/** The same request again with `body`, for a library that reads the stream itself. */
function withBody(
	req: IncomingMessage,
	body: string | Buffer,
): IncomingMessage {
	const again = new IncomingMessage(req.socket);
	again.method = req.method;
	again.url = req.url;
	again.httpVersion = req.httpVersion;
	again.httpVersionMajor = req.httpVersionMajor;
	again.httpVersionMinor = req.httpVersionMinor;
	again.headers = { ...req.headers };
	delete again.headers["transfer-encoding"];
	again.headers["content-length"] = String(Buffer.byteLength(body));
	again.push(body);
	again.push(null);
	// Without it Node takes the end of this copy for a caller that hung up, and closes the connection.
	again.complete = true;
	return again;
}

function json(res: ServerResponse, status: number, body: object): void {
	res.statusCode = status;
	res.setHeader("Content-Type", "application/json");
	res.setHeader("Cache-Control", "no-store");
	res.end(JSON.stringify(body));
}

/** Also ends the connection when the body was not read to its end. */
function deny(
	res: ServerResponse,
	status: number,
	error: string,
	description?: string,
): void {
	if (!res.req.complete) res.setHeader("Connection", "close");
	if (status === 429) res.setHeader("Retry-After", "60");
	json(res, status, {
		error,
		...(description ? { error_description: description } : {}),
	});
}

function webRequest(
	req: IncomingMessage,
	res: ServerResponse,
	body: Buffer,
): Request {
	const gone = new AbortController();
	res.once("close", () => gone.abort());
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers))
		if (typeof value === "string" && name !== "authorization")
			headers.set(name, value);
	return new Request(`http://localhost${PATHS.mcp}`, {
		method: req.method,
		headers,
		signal: gone.signal,
		...(body.length > 0 ? { body: new Uint8Array(body) } : {}),
	});
}

async function send(res: ServerResponse, response: Response): Promise<void> {
	res.statusCode = response.status;
	response.headers.forEach((value, name) => {
		res.setHeader(name, value);
	});
	if (!response.body) {
		res.end();
		return;
	}
	Readable.fromWeb(response.body as never)
		.on("error", () => res.destroy())
		.pipe(res);
}
