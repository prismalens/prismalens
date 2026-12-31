// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import { ORPCError } from "@orpc/server";
import { settingsContract } from "@prismalens/wire";
import type {
	SharedMcpServerView,
	ToolServerRefusal,
} from "@prismalens/wire/schemas";
import type {
	Request as ExpressRequest,
	Response as ExpressResponse,
} from "express";
import { AgentSetupError } from "../../agents/harness/agent-setup.service.js";
import { HttpError } from "../../shared/utils/http-error.js";
import { implement } from "../../shared/utils/implement.js";
import { GATEWAY_ROUTE } from "../gateway/gateway.service.js";
import { contract, type HttpFace, plain } from "../http/route.js";
import { writes } from "../http/throttle.js";
import {
	ToolServerRefused,
	type ToolServersService,
} from "./tool-servers.service.js";

const c = settingsContract.toolServers;
interface Context {
	request: unknown;
}

const CODES: Partial<Record<ToolServerRefusal, string>> = {
	changed: "CONFLICT",
	"name-taken": "CONFLICT",
	"question-answered": "CONFLICT",
	"not-owner": "FORBIDDEN",
	"not-this-computer": "FORBIDDEN",
	"not-https": "FORBIDDEN",
	unreadable: "PRECONDITION_FAILED",
};
const refusal = (reason: ToolServerRefusal) =>
	new ORPCError(CODES[reason] ?? "BAD_REQUEST", {
		message: `Refused: ${reason}`,
		data: { reason },
	});

function whenOn(tools: ToolServersService): void {
	if (!tools.on) throw new HttpError(404, "Not Found");
}

/** The Tools page's calls for one server. The owner's: each route declares it in the contract. */
export class ToolServersController {
	static readonly http: HttpFace<ToolServersController> = {
		throttle: writes,
		routes: {
			saveKey: contract,
			forgetKey: contract,
			saveClient: contract,
			startSignIn: contract,
			cancelSignIn: contract,
			signOut: contract,
			answerNetwork: contract,
		},
	};

	constructor(private readonly tools: ToolServersService) {}

	private async asked<T>(
		context: Context,
		secret: boolean,
		work: () => Promise<T>,
	): Promise<T> {
		whenOn(this.tools);
		try {
			this.tools.allow(context.request, secret);
			return await work();
		} catch (e) {
			if (e instanceof ToolServerRefused) throw refusal(e.reason);
			if (e instanceof AgentSetupError)
				throw e.reason
					? refusal(e.reason)
					: new ORPCError(e.code, { message: e.message });
			throw e;
		}
	}

	private answer(
		context: Context,
		name: string,
		secret: boolean,
		work: () => Promise<void>,
	): Promise<SharedMcpServerView> {
		return this.asked(context, secret, async () => {
			await work();
			return this.tools.row(name, context.request);
		});
	}

	saveKey() {
		return implement(c.saveKey).handler(({ input, context }) =>
			this.answer(context, input.name, true, () => this.tools.saveKey(input)),
		);
	}

	forgetKey() {
		return implement(c.forgetKey).handler(({ input, context }) =>
			this.answer(context, input.name, false, () =>
				this.tools.forgetKey(input.name),
			),
		);
	}

	saveClient() {
		return implement(c.saveClient).handler(({ input, context }) =>
			this.answer(context, input.name, true, () =>
				this.tools.saveClient(input),
			),
		);
	}

	startSignIn() {
		return implement(c.startSignIn).handler(({ input, context }) =>
			this.asked(context, true, () =>
				this.tools.startSignIn(input, context.request),
			),
		);
	}

	cancelSignIn() {
		return implement(c.cancelSignIn).handler(({ input, context }) =>
			this.answer(context, input.name, false, () =>
				this.tools.cancelSignIn(input.name),
			),
		);
	}

	signOut() {
		return implement(c.signOut).handler(({ input, context }) =>
			this.asked(context, false, async () => {
				const confirmed = await this.tools.signOut(input.name);
				return {
					server: await this.tools.row(input.name, context.request),
					confirmed,
				};
			}),
		);
	}

	answerNetwork() {
		return implement(c.answerNetwork).handler(({ input, context }) =>
			this.answer(context, input.name, false, () =>
				this.tools.answerNetwork(input),
			),
		);
	}
}

/**
 * The runs' way to a server and the browser's two stops of a sign-in. On its own controller, so
 * `open` can't reach the owner's routes above.
 */
export class ToolServersOpenController {
	static readonly http: HttpFace<ToolServersOpenController> = {
		open: true,
		routes: {
			start: plain("GET", "/mcp/sign-in/start", (req, res) => [
				req.query.link,
				res,
			]),
			back: plain("GET", "/mcp/sign-in/:id/return", (req, res) => [
				req.params.id,
				req,
				res,
			]),
			relay: plain("ALL", `/${GATEWAY_ROUTE}/servers/:name`, (req, res) => [
				req.params.runId,
				req.params.name,
				req,
				res,
			]),
		},
	};

	constructor(private readonly tools: ToolServersService) {}

	/** The link itself, good once, says who may go on. */
	async start(link: unknown, res: ExpressResponse): Promise<void> {
		whenOn(this.tools);
		const { to, cookie } = await this.tools.flow.open(
			typeof link === "string" ? link : "",
		);
		if (cookie) res.append("set-cookie", cookie);
		goTo(res, to);
	}

	/** A service sends the browser here, and only the one that opened the link holds its cookie. */
	async back(
		id: string,
		req: ExpressRequest,
		res: ExpressResponse,
	): Promise<void> {
		whenOn(this.tools);
		const query = Object.fromEntries(
			Object.entries(req.query).filter(
				(e): e is [string, string] => typeof e[1] === "string",
			),
		);
		goTo(res, (await this.tools.flow.finish(id, query, req.headers.cookie)).to);
	}

	/** A run's call to one of its servers, opened only by that run's own bearer. */
	async relay(
		runId: string,
		name: string,
		req: ExpressRequest,
		res: ExpressResponse,
	): Promise<void> {
		whenOn(this.tools);
		const left = new AbortController();
		res.once("close", () => left.abort());
		const headers = new Headers();
		for (const [k, v] of Object.entries(req.headers))
			if (typeof v === "string") headers.set(k, v);
		const hasBody = req.method !== "GET" && req.method !== "HEAD";
		const answer = await this.tools.relayed.serve(
			runId,
			name,
			new Request("http://relay/", {
				method: req.method,
				headers,
				signal: left.signal,
				...(hasBody
					? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" }
					: {}),
			} as RequestInit),
		);
		if (res.destroyed) return void answer.body?.cancel();
		res.status(answer.status);
		answer.headers.forEach((v, k) => {
			res.setHeader(k, v);
		});
		if (!answer.body) return void res.end();
		// The agent sees that a live answer has begun before its first event.
		res.flushHeaders();
		// A service that hangs up, or an agent that does, ends the other side.
		await pipeline(
			Readable.fromWeb(answer.body as WebStream<Uint8Array>),
			res,
		).catch(() => undefined);
	}
}

/** No page that follows learns the link or the code from the address before it. */
function goTo(res: ExpressResponse, to: string): void {
	res.setHeader("Referrer-Policy", "no-referrer");
	res.setHeader("Cache-Control", "no-store");
	res.redirect(303, to);
}
