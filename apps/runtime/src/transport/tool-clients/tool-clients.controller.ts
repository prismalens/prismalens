// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { toolClientsContract } from "@prismalens/wire";
import type { Request } from "express";
import { readCookie } from "../../host/access/device-cookie.js";
import { OperatorResolver } from "../../host/access/operator.resolver.js";
import { ACCESS_SCOPE } from "../../host/auth/index.js";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../http/route.js";
import { ConnectedAppsService } from "./connected-apps.service.js";
import { OutsideAdmission } from "./outside-admission.service.js";
import { OutsideAppsService } from "./outside-apps.service.js";
import { viewCookie } from "./sign-in-server.js";
import { ToolClientsService } from "./tool-clients.service.js";

const GONE = "This app is no longer in the list";
const ENDED = "This request ended. Start again from the app";

const noClient = () => new ORPCError("NOT_FOUND", { message: GONE });
const noRequest = () => new ORPCError("NOT_FOUND", { message: ENDED });

const { manage } = toolClientsContract;

/** The owner's: each route declares it in the contract, and the guard holds it to that. */
@Injectable()
export class ToolClientsController {
	static readonly http: HttpFace<ToolClientsController> = {
		routes: { manage: contract },
	};

	constructor(
		private readonly shown: ConnectedAppsService,
		private readonly apps: OutsideAppsService,
		private readonly clients: ToolClientsService,
		private readonly admission: OutsideAdmission,
	) {}

	manage() {
		return {
			list: implement(manage.list).handler(() => this.shown.list()),

			get: implement(manage.get).handler(({ input }) => this.client(input.id)),

			activity: implement(manage.activity).handler(async ({ input }) => {
				const { id, cursor, limit } = input;
				const page = await this.shown.activity(id, cursor, limit);
				if (!page) throw noClient();
				return page;
			}),

			update: implement(manage.update).handler(async ({ input }) => {
				const { id, limits, name } = input;
				await this.client(id);
				if (limits) await this.clients.setLimits(id, limits);
				if (name !== undefined) await this.clients.rename(id, name);
				return this.client(id);
			}),

			allow: implement(manage.allow).handler(async ({ input }) => {
				const done = await this.apps.allow(input.id, input.limits, input.code);
				if (typeof done === "object")
					throw new ORPCError("PRECONDITION_FAILED", {
						message: "Enter the code shown on the sign-in page",
						data: { reason: `code_${done.code}`, triesLeft: done.triesLeft },
					});
				const request =
					done === "allowed" && (await this.shown.requestOf(input.id));
				if (!request) throw noRequest();
				return request;
			}),

			refuse: implement(manage.refuse).handler(async ({ input }) => {
				if (!(await this.apps.refuse(input.id))) throw noRequest();
				return { refused: true as const };
			}),

			disconnect: implement(manage.disconnect).handler(async ({ input }) => {
				await this.client(input.id);
				await this.apps.disconnect(input.id);
				const threads = input.stopRunning
					? await this.admission.stopRunning(input.id)
					: [];
				return { client: await this.client(input.id), threads };
			}),

			setRemoved: implement(manage.setRemoved).handler(async ({ input }) => {
				await this.client(input.id);
				if (!(await this.clients.setRemoved(input.id, input.removed)))
					throw new ORPCError("CONFLICT", {
						message: "Disconnect this app first",
					});
				return { removed: input.removed };
			}),

			setup: implement(manage.setup).handler(({ input }) => {
				const text = this.shown.setup(input.kind, input.address);
				if (!text)
					throw new ORPCError("PRECONDITION_FAILED", {
						message:
							input.address === "https"
								? "There is no HTTPS address yet"
								: "Apps can't reach PrismaLens",
					});
				return text;
			}),
		};
	}

	private async client(id: string) {
		const client = await this.shown.get(id);
		if (!client) throw noClient();
		return client;
	}
}

/**
 * What a browser that isn't signed in to PrismaLens may reach. On its own controller, so `open`
 * can't reach the owner's routes above.
 */
@Injectable()
export class ToolClientsSignInController {
	static readonly http: HttpFace<ToolClientsSignInController> = {
		open: true,
		routes: { signIn: contract },
	};

	constructor(
		private readonly shown: ConnectedAppsService,
		private readonly operator: OperatorResolver,
	) {}

	signIn() {
		return implement(toolClientsContract.signIn).handler(
			async ({ input, context }) => {
				const request = context.request as Request;
				const { address, id } = input;
				// Without the page's cookie nothing is looked up, the owner's sign-in included.
				const secret = readCookie(request.headers.cookie, viewCookie(address));
				if (!secret) return { view: "ended" as const };
				const operator = await this.operator.resolve(request);
				const owner = !!operator?.device.scopes.includes(ACCESS_SCOPE);
				return this.shown.view(address, id, secret, owner);
			},
		);
	}
}
