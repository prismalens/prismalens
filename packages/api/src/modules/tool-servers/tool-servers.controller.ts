// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
	All,
	Controller,
	Get,
	NotFoundException,
	Param,
	Query,
	Req,
	Res,
	UseGuards,
} from "@nestjs/common";
import { Implement, implement, ORPCError } from "@orpc/nest";
import { settingsContract } from "@prismalens/contracts";
import type {
	SharedMcpServerView,
	ToolServerRefusal,
} from "@prismalens/contracts/schemas";
import type {
	Request as ExpressRequest,
	Response as ExpressResponse,
} from "express";
import { Public } from "../../core/auth/public.decorator.js";
import { AgentSetupError } from "../../core/harness/agent-setup.service.js";
import { MutationThrottleGuard } from "../../core/throttle/mutation-throttle.guard.js";
import { GATEWAY_ROUTE } from "../gateway/gateway.service.js";
import {
	ToolServerRefused,
	ToolServersService,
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

/** The Tools page's calls for one server, the runs' way to it, and the browser's two stops of a sign-in. */
@Controller()
export class ToolServersController {
	constructor(private readonly tools: ToolServersService) {}

	private async asked<T>(
		context: Context,
		secret: boolean,
		work: () => Promise<T>,
	): Promise<T> {
		this.whenOn();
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

	private whenOn(): void {
		if (!this.tools.on) throw new NotFoundException();
	}

	@UseGuards(MutationThrottleGuard)
	@Implement(c.saveKey)
	saveKey() {
		return implement(c.saveKey).handler(({ input, context }) =>
			this.answer(context, input.name, true, () => this.tools.saveKey(input)),
		);
	}

	@UseGuards(MutationThrottleGuard)
	@Implement(c.forgetKey)
	forgetKey() {
		return implement(c.forgetKey).handler(({ input, context }) =>
			this.answer(context, input.name, false, () =>
				this.tools.forgetKey(input.name),
			),
		);
	}

	@UseGuards(MutationThrottleGuard)
	@Implement(c.saveClient)
	saveClient() {
		return implement(c.saveClient).handler(({ input, context }) =>
			this.answer(context, input.name, true, () =>
				this.tools.saveClient(input),
			),
		);
	}

	@UseGuards(MutationThrottleGuard)
	@Implement(c.startSignIn)
	startSignIn() {
		return implement(c.startSignIn).handler(({ input, context }) =>
			this.asked(context, true, () =>
				this.tools.startSignIn(input, context.request),
			),
		);
	}

	@UseGuards(MutationThrottleGuard)
	@Implement(c.cancelSignIn)
	cancelSignIn() {
		return implement(c.cancelSignIn).handler(({ input, context }) =>
			this.answer(context, input.name, false, () =>
				this.tools.cancelSignIn(input.name),
			),
		);
	}

	@UseGuards(MutationThrottleGuard)
	@Implement(c.signOut)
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

	@UseGuards(MutationThrottleGuard)
	@Implement(c.answerNetwork)
	answerNetwork() {
		return implement(c.answerNetwork).handler(({ input, context }) =>
			this.answer(context, input.name, false, () =>
				this.tools.answerNetwork(input),
			),
		);
	}

	/** Public to the session guard on purpose: the link itself, good once, says who may go on. */
	@Public()
	@Get("mcp/sign-in/start")
	async start(
		@Query("link") link: unknown,
		@Res() res: ExpressResponse,
	): Promise<void> {
		this.whenOn();
		const { to, cookie } = await this.tools.flow.open(
			typeof link === "string" ? link : "",
		);
		if (cookie) res.append("set-cookie", cookie);
		goTo(res, to);
	}

	/** Public too: a service sends the browser here, and only the one that opened the link holds its cookie. */
	@Public()
	@Get("mcp/sign-in/:id/return")
	async back(
		@Param("id") id: string,
		@Req() req: ExpressRequest,
		@Res() res: ExpressResponse,
	): Promise<void> {
		this.whenOn();
		const query = Object.fromEntries(
			Object.entries(req.query).filter(
				(e): e is [string, string] => typeof e[1] === "string",
			),
		);
		goTo(res, (await this.tools.flow.finish(id, query, req.headers.cookie)).to);
	}

	/** A run's call to one of its servers, opened only by that run's own bearer. */
	@Public()
	@All(`${GATEWAY_ROUTE}/servers/:name`)
	async relay(
		@Param("runId") runId: string,
		@Param("name") name: string,
		@Req() req: ExpressRequest,
		@Res() res: ExpressResponse,
	): Promise<void> {
		this.whenOn();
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
		await pipeline(Readable.fromWeb(answer.body as never), res).catch(
			() => undefined,
		);
	}
}

/** No page that follows learns the link or the code from the address before it. */
function goTo(res: ExpressResponse, to: string): void {
	res.setHeader("Referrer-Policy", "no-referrer");
	res.setHeader("Cache-Control", "no-store");
	res.redirect(303, to);
}
