// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { attentionContract } from "@prismalens/wire";
import type { Request } from "express";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { isLoopbackPeer } from "../../transport/terminal/local-request.js";
import { AttentionService } from "./attention.service.js";

function deviceOf(request: Request | undefined): string {
	const id = request?.operator?.device.id;
	if (!id)
		throw new ORPCError("UNAUTHORIZED", { message: "Pair this device first." });
	return id;
}

/** Read state is the one operator's, on whichever device (#1101 category 3). */
@Injectable()
export class AttentionController {
	static readonly http: HttpFace<AttentionController> = {
		routes: { routes: contract },
	};

	constructor(private readonly attention: AttentionService) {}

	routes() {
		return {
			delivery: implement(attentionContract.delivery).handler(
				({ input, context }) => {
					const request = context.request as Request;
					const device = deviceOf(request);
					// This instance has one operator. The local shell and browser pair separately.
					const local =
						isLoopbackPeer(request.socket.remoteAddress) &&
						!request.headers.forwarded &&
						!request.headers["x-forwarded-for"];
					return this.attention.delivery(local ? "local" : device, input);
				},
			),
			events: implement(attentionContract.events).handler(({ input }) =>
				this.attention.events(input),
			),
			markRead: implement(attentionContract.markRead).handler(
				async ({ input }) => ({
					marked: await this.attention.markRead(input.ids),
				}),
			),
			threads: implement(attentionContract.threads).handler(({ input }) =>
				this.attention.threads(input.ids),
			),
			threadRead: implement(attentionContract.threadRead).handler(({ input }) =>
				this.attention.threadRead(input.id),
			),
			markThreadRead: implement(attentionContract.markThreadRead).handler(
				async ({ input }) => ({
					advanced: await this.attention.markThreadRead(input.id, input.key),
				}),
			),
			presence: implement(attentionContract.presence).handler(
				({ input, context }) =>
					this.attention.hold(
						deviceOf(context?.request as Request | undefined),
						input.threadId,
						input.visible,
					),
			),
			prefs: implement(attentionContract.prefs).handler(() =>
				this.attention.prefs(),
			),
			setPrefs: implement(attentionContract.setPrefs).handler(({ input }) =>
				this.attention.setPrefs(input),
			),
			follow: implement(attentionContract.follow).handler(async ({ input }) => {
				const done = await this.attention.setFollow(input.id, input.follow);
				if (!done)
					throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
				return done;
			}),
		};
	}
}
