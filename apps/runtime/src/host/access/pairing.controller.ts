// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Device pairing.
 *
 * `redeem` is public: a device arrives with nothing but the link. Everything
 * else is the operator's, and a paired device is refused: a device can never
 * mint another device or revoke one (the non-escalation rule).
 */

import { Controller, Logger, UseGuards } from "@nestjs/common";
import { Implement, implement, ORPCError } from "@orpc/nest";
import {
	DEVICE_KEY_REASON,
	type PushHealth,
	pairingContract,
} from "@prismalens/wire";
import type { Request } from "express";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { issueTerminalKey } from "../../transport/terminal/terminal-key-issue.js";
import { MutationThrottleGuard } from "../../transport/throttle/mutation-throttle.guard.js";
import {
	authenticateDevice,
	buildPairingUrl,
	createPairingLink,
	type DeviceRecord,
	deviceKeyFor,
	OPERATE_SCOPE,
	PairingError,
	prismaPairingStore,
	READ_SCOPE,
	redeemPairingLink,
} from "../auth/index.js";
import * as clock from "../clock.js";
import { getOrCreateAuthSecret } from "../config/index.js";
import { pushHealth } from "../push/push.service.js";
import { KEY_MISSING } from "./auth.guard.js";
import { deviceCookieHeader, readCookie } from "./device-cookie.js";
import { InstanceIdentity } from "./instance-identity.js";
import { requireOwner } from "./owner.js";
import { Public } from "./public.decorator.js";

@Controller()
export class PairingController {
	constructor(private readonly prisma: PrismaService) {}

	private get store() {
		return prismaPairingStore(this.prisma);
	}

	@Implement(pairingContract.claimKey)
	claimKey() {
		return implement(pairingContract.claimKey).handler(async ({ context }) => {
			const device = (context.request as Request).operator?.device;
			if (!device || device.keyedAt)
				throw new ORPCError("FORBIDDEN", {
					message: KEY_MISSING,
					data: { reason: DEVICE_KEY_REASON },
				});
			return { deviceKey: deviceKeyFor(device.id, getOrCreateAuthSecret()) };
		});
	}

	@Implement(pairingContract.manage)
	manage() {
		return {
			createLink: implement(pairingContract.manage.createLink).handler(
				async ({ input, context }) => {
					const request = context.request as Request;
					operatorOnly(request);
					const origin = input.origin ?? requestOrigin(request);
					const link = await createPairingLink(this.store, {
						label: input.label,
						scopes: input.canStartRuns
							? [READ_SCOPE, OPERATE_SCOPE]
							: [READ_SCOPE],
					});
					return {
						url: buildPairingUrl(origin, link.token),
						expiresAt: link.expiresAt.toISOString(),
					};
				},
			),

			listDevices: implement(pairingContract.manage.listDevices).handler(
				async ({ context }) => {
					const request = context.request as Request;
					operatorOnly(request);
					const devices = await this.store.listDevices();
					const self = request.operator?.device.id;
					const subs = await this.prisma.pushSubscription.findMany();
					const push = new Map(subs.map((s) => [s.deviceId, pushHealth(s)]));
					return {
						devices: devices.map((d) => deviceOut(d, self, push.get(d.id))),
					};
				},
			),

			renameDevice: implement(pairingContract.manage.renameDevice).handler(
				async ({ input, context }) => {
					const request = context.request as Request;
					operatorOnly(request);
					const device = await this.store.renameDevice(input.id, input.name);
					if (!device) {
						throw new ORPCError("NOT_FOUND", {
							message: "No such device, or it is revoked.",
						});
					}
					const sub = await this.prisma.pushSubscription.findUnique({
						where: { deviceId: device.id },
					});
					return deviceOut(
						device,
						request.operator?.device.id,
						sub ? pushHealth(sub) : undefined,
					);
				},
			),

			revokeDevice: implement(pairingContract.manage.revokeDevice).handler(
				async ({ input, context }) => {
					operatorOnly(context.request as Request);
					const revoked = await this.store.revokeDevice(input.id, clock.date());
					if (!revoked) {
						throw new ORPCError("NOT_FOUND", {
							message: "No such device, or it is already revoked.",
						});
					}
					return { revoked: true };
				},
			),
		};
	}
}

function deviceOut(
	d: DeviceRecord,
	self: string | undefined,
	push: PushHealth | undefined,
) {
	return {
		id: d.id,
		name: d.name,
		userAgent: d.userAgent,
		current: d.id === self,
		createdAt: d.createdAt.toISOString(),
		lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
		push: push ?? null,
		canStartRuns: d.scopes.includes(OPERATE_SCOPE),
	};
}

/**
 * The public half, on its own controller so `@Public()` cannot leak onto the
 * operator routes above (class-level is the only level that reaches the
 * handlers `@Implement` generates).
 */
@Public()
@UseGuards(MutationThrottleGuard)
@Controller()
export class PairingRedeemController {
	private readonly logger = new Logger(PairingRedeemController.name);

	constructor(
		private readonly prisma: PrismaService,
		private readonly instance: InstanceIdentity,
	) {}

	/** A browser that pairs again leaves its old device: nobody holds it, and its push goes on under the new one. */
	private async replaces(request: Request, id: string): Promise<void> {
		const store = prismaPairingStore(this.prisma);
		const token = readCookie(
			request.headers.cookie,
			this.instance.deviceCookie,
		);
		const old = token ? await authenticateDevice(store, token) : null;
		if (!old || old.id === id) return;
		await this.prisma.pushSubscription.updateMany({
			where: { deviceId: old.id },
			data: { deviceId: id },
		});
		await store.revokeDevice(old.id, clock.date());
	}

	@Implement(pairingContract.redeem)
	redeem() {
		return implement(pairingContract.redeem).handler(
			async ({ input, context }) => {
				const request = context.request as Request;
				try {
					const redeemed = await redeemPairingLink(
						prismaPairingStore(this.prisma),
						{
							token: input.token,
							name: input.name ?? "",
							userAgent: request.headers["user-agent"],
						},
					);
					const own = this.instance.deviceCookie;
					await this.replaces(request, redeemed.device.id);
					const secure = this.instance.secureFor(request);
					// Other prismalens.device.* cookies may belong to a live instance on another port (#763).
					request.res?.append(
						"Set-Cookie",
						deviceCookieHeader(own, redeemed.token, secure),
					);
					const terminalKey = issueTerminalKey(request, redeemed.device);
					return {
						device: { id: redeemed.device.id, name: redeemed.device.name },
						deviceKey: deviceKeyFor(
							redeemed.device.id,
							getOrCreateAuthSecret(),
						),
						...(terminalKey ? { terminalKey } : {}),
					};
				} catch (error) {
					if (error instanceof PairingError) {
						this.logger.warn(error.message);
						throw new ORPCError("BAD_REQUEST", {
							message: error.message,
							data: { reason: error.reason },
						});
					}
					throw error;
				}
			},
		);
	}
}

/**
 * A paired device may use the instance; only the host's own session, which
 * holds `admin:access`, manages who else can. A link minted here delegates a
 * device's scopes, never the access scope.
 */
export function operatorOnly(request: Request): void {
	requireOwner(request, "Only the owner manages paired devices.");
}

function requestOrigin(request: Request): string {
	const host = request.headers.host ?? "localhost";
	return `${request.protocol}://${host}`;
}
