// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import { terminalContract } from "@prismalens/wire";
import type { Request } from "express";
import {
	claimOperatorLink,
	deviceKeyFor,
	findOperatorLink,
	PairingError,
	prismaPairingStore,
} from "../../host/auth/index.js";
import { getOrCreateAuthSecret } from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";
import { implement } from "../../shared/utils/implement.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { contract, type HttpFace } from "../http/route.js";
import { writes } from "../http/throttle.js";
import type { TerminalService } from "./terminal.service.js";
import { issueTerminalKey } from "./terminal-key-issue.js";

const NOT_HOST = () =>
	new ORPCError("FORBIDDEN", {
		message: "The terminal opens only on the host.",
		data: { reason: "not-host" },
	});

export class TerminalController {
	static readonly http: HttpFace<TerminalController> = {
		throttle: writes,
		routes: { terminalRoutes: contract },
	};

	private readonly logger = new Logger(TerminalController.name);

	constructor(
		private readonly terminal: TerminalService,
		private readonly prisma: PrismaService,
	) {}

	terminalRoutes() {
		return {
			availability: implement(terminalContract.availability).handler(
				async ({ input, context }) => {
					const request = context.request as Request;
					const device = request.operator?.device ?? null;
					const loaded = this.terminal.gate.isHostRequest(request, device)
						? (await this.terminal.loadPty()) !== null
						: false;
					return this.terminal.gate.availability(
						request,
						device,
						input.key,
						loaded,
					);
				},
			),
			ticket: implement(terminalContract.ticket).handler(
				async ({ input, context }) => {
					const request = context.request as Request;
					const minted = await this.terminal.gate.mintTicket(
						request,
						request.operator?.device ?? null,
						input.key,
					);
					if ("reason" in minted) {
						throw new ORPCError("FORBIDDEN", {
							message: "The terminal opens only on the host.",
							data: { reason: minted.reason },
						});
					}
					return {
						ticket: minted.ticket,
						expiresAt: minted.expiresAt.toISOString(),
					};
				},
			),
			claimKey: implement(terminalContract.claimKey).handler(
				async ({ input, context }) => {
					const request = context.request as Request;
					const caller = request.operator?.device;
					// All checked before the link is spent: a refused caller burns no link, and a
					// phone's link is told apart from an operator's that came from elsewhere.
					const spend = async () => {
						if (!caller) throw NOT_HOST();
						const store = prismaPairingStore(this.prisma);
						await findOperatorLink(store, input.token);
						if (!this.terminal.gate.isHostRequest(request, caller))
							throw NOT_HOST();
						await claimOperatorLink(store, input.token);
						return caller;
					};
					const device = await spend().catch((error: unknown) => {
						if (error instanceof PairingError) {
							this.logger.warn(error.message);
							throw new ORPCError("BAD_REQUEST", {
								message: error.message,
								data: { reason: error.reason },
							});
						}
						throw error;
					});
					const key = issueTerminalKey(request, device);
					if (!key)
						throw new ORPCError("FORBIDDEN", { data: { reason: "not-host" } });
					return {
						key,
						deviceKey: deviceKeyFor(device.id, getOrCreateAuthSecret()),
					};
				},
			),
		};
	}
}
