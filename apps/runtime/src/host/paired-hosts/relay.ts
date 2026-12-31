// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Passes one request on to a paired computer and its answer back. The caller names a computer
 * and a route, never an address: the origin is the pairing's, and a redirect is refused.
 */
import { request as http, type IncomingMessage } from "node:http";
import { request as https } from "node:https";
import { ORPCError } from "@orpc/server";
import { DEVICE_KEY_REASON, LIVE_CURSOR_HEADER } from "@prismalens/wire";
import type { Request, Response } from "express";
import { KEY_MISSING } from "../access/auth.guard.js";
import { refusalOf } from "../access/route-access.js";
import * as clock from "../clock.js";
import { routeFor } from "./far-routes.js";
import {
	HostError,
	type OpenHost,
	type PairedHostsService,
	signIn,
} from "./paired-hosts.service.js";

const CONNECT_MS = 10_000;

/** What a page's request may carry over; its cookie and address stay here. */
const SENT = [
	"accept",
	"accept-encoding",
	"content-encoding",
	"content-length",
	"content-type",
	"if-modified-since",
	"if-none-match",
	"last-event-id",
	"range",
	"transfer-encoding",
];
/** What the other computer's answer may set on this origin; never a cookie or a policy. */
const RETURNED = [
	"accept-ranges",
	"cache-control",
	"content-disposition",
	"content-encoding",
	"content-length",
	"content-range",
	"content-type",
	"etag",
	"last-modified",
	"retry-after",
	"vary",
	"x-accel-buffering",
	LIVE_CURSOR_HEADER,
];

export const THERE_ONLY = "Do this on that computer itself.";
export const NOT_THERE = "That can't be asked of a paired computer.";

/** What `rest` names below another computer's API, dot segments resolved; null when it leaves it. */
export function apiPath(rest: string): { path: string; search: string } | null {
	const [path = "", query] = rest.split(/\?(.*)/s);
	const url = new URL("http://paired");
	// Set as a path, never parsed as an address, so no spelling of it can name another host.
	url.pathname = `/api${path}`;
	url.search = query ?? "";
	return url.pathname.startsWith("/api/")
		? { path: url.pathname.slice("/api".length), search: url.search }
		: null;
}

/** The device here that asks. */
export interface Asker {
	scopes: readonly string[];
	/** Its request carried its own device key. */
	holdsKey: boolean;
}

/** Refuses what this device may not ask of another computer, whatever that computer would allow. */
export function refuseRelay(
	method: string,
	path: string,
	{ scopes, holdsKey }: Asker,
): void {
	const route = routeFor(method, path);
	if (!route || /^\/(hosts|pairing)(\/|$)/.test(path))
		throw new ORPCError("NOT_FOUND", { message: NOT_THERE });
	if (route.access === "owner")
		throw new ORPCError("FORBIDDEN", { message: THERE_ONLY });
	const refusal = refusalOf(route, scopes);
	if (refusal !== null) throw new ORPCError("FORBIDDEN", { message: refusal });
	if (route.needsKey && !holdsKey)
		throw new ORPCError("FORBIDDEN", {
			message: KEY_MISSING,
			data: { reason: DEVICE_KEY_REASON },
		});
}

export async function relay(
	hosts: PairedHostsService,
	id: string,
	req: Request,
	res: Response,
	asker: Asker,
): Promise<void> {
	// This server's own cursor would make the page replay the wrong stream.
	res.removeHeader(LIVE_CURSOR_HEADER);
	let open: OpenHost | undefined;
	try {
		const rest = req.originalUrl.replace(/^\/api\/hosts\/[^/?]+/i, "");
		// Placed before the pairing is opened, so a refused request never reaches the other computer.
		const placed = apiPath(rest);
		if (!placed) throw new ORPCError("NOT_FOUND", { message: NOT_THERE });
		refuseRelay(req.method, placed.path, asker);
		open = await hosts.open(id);
		const answer = await send(
			open,
			`/api${placed.path}${placed.search}`,
			req,
			res,
		);
		if (!answer) return;
		const status = answer.statusCode ?? 502;
		if (status === 401) {
			answer.destroy();
			throw new HostError("revoked");
		}
		if (status >= 300 && status < 400 && status !== 304) {
			answer.destroy();
			throw new HostError("different");
		}
		for (const name of RETURNED) {
			const value = answer.headers[name];
			if (value !== undefined) res.setHeader(name, value);
		}
		// It answers on this origin, so nothing it sends may run here as a page.
		res.setHeader(
			"Content-Security-Policy",
			"default-src 'none'; style-src 'unsafe-inline'; sandbox",
		);
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.status(status);
		res.flushHeaders();
		answer.on("error", () => res.destroy());
		answer.pipe(res);
	} catch (error) {
		if (res.destroyed) return;
		const known =
			error instanceof ORPCError && !(error instanceof HostError)
				? error
				: open
					? hosts.failed(open.id, open.epoch, error)
					: error;
		if (!(known instanceof ORPCError)) throw known;
		if (res.headersSent) res.destroy();
		else res.status(known.status).json(known.toJSON());
	}
}

/** Sends the request and resolves with the answer's head; null when the page left first. */
function send(
	host: OpenHost,
	path: string,
	req: Request,
	res: Response,
): Promise<IncomingMessage | null> {
	const { protocol, hostname, port } = new URL(host.origin);
	const headers: Record<string, string | string[]> = {
		...signIn(host.keys),
		// Marks it as passed on: what works only in that computer's own browser stays refused.
		forwarded: "for=_paired",
	};
	for (const name of SENT) {
		const value = req.headers[name];
		if (value !== undefined) headers[name] = value;
	}
	return new Promise((resolve, reject) => {
		const out = (protocol === "https:" ? https : http)({
			protocol,
			// Node wants an IPv6 address without the brackets a URL holds.
			hostname: hostname.replace(/^\[|\]$/g, ""),
			port,
			path,
			method: req.method,
			headers,
			signal: host.signal,
		});
		const slow = clock.setTimeout(
			() => out.destroy(new Error("no connection")),
			CONNECT_MS,
		);
		const connected = () => clock.clearTimeout(slow);
		out.on("socket", (socket) => {
			if (socket.connecting) socket.once("connect", connected);
			else connected();
		});
		out.on("close", connected);
		out.on("response", resolve);
		out.on("error", (error) => {
			reject(error);
			// Paired again or removed after the head was sent: the page must see it end.
			if (res.headersSent) res.destroy();
		});
		res.on("close", () => {
			out.destroy();
			resolve(null);
		});
		req.on("error", (error) => out.destroy(error));
		req.pipe(out);
	});
}
