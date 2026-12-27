// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Device pairing route contracts
 *
 * The operator mints a one-time link on the host; the device that opens it
 * redeems the link for a session it holds until revoked. Managing links and
 * devices is the operator's (a loopback or signed-in caller), never a paired
 * device's.
 */

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { oc } from "./access.js";
import { PushHealthSchema } from "./push.js";

const DeviceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		name: z.string(),
		/** The browser it paired from; the list reads "Chrome on Android" out of it. */
		userAgent: z.string().nullable(),
		/** The device this request came from. */
		current: z.boolean(),
		createdAt: z.string(),
		lastSeenAt: z.string().nullable(),
		/** Null until the device turns push on (#859). */
		push: PushHealthSchema.nullable(),
		/** False: the device views runs and answers their asks, but starts none. */
		canStartRuns: z.boolean(),
	}),
);
export type PairedDevice = z.infer<typeof DeviceSchema>;

const CreateLinkInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Shown on the device list once redeemed, when the device sends no name. */
		label: z.string().max(80).optional(),
		/**
		 * The address the other device will open, `http(s)://host[:port]`. Defaults
		 * to the address this request came in on, which is loopback on the host
		 * itself and reaches only this machine.
		 */
		origin: z.string().url().optional(),
		/** The device may start, continue and stop runs; off by default. */
		canStartRuns: z.boolean().optional(),
	}),
);

const CreateLinkResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Shown once. Treat it as a password. */
		url: z.string(),
		expiresAt: z.string(),
	}),
);

const RedeemInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		token: z.string().min(1),
		name: z.string().max(80).optional(),
	}),
);

const RedeemResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		device: z.object({ id: z.string(), name: z.string() }),
		/** Sent back as `x-prismalens-device-key` with every request that changes something. */
		deviceKey: z.string(),
		/** Only for an operator link redeemed on the host itself: the terminal's second credential (#931). */
		terminalKey: z.string().optional(),
	}),
);

const OWNER = {
	access: "owner",
	refusal: "Only the owner manages paired devices.",
} as const;

/** The operator's half: a loopback or signed-in caller, never a paired device. */
const manageContract = {
	/** POST /pairing/links */
	createLink: oc
		.route({
			method: "POST",
			path: "/pairing/links",
			summary: "Mint a one-time pairing link for another device",
			tags: ["pairing"],
		})
		.meta(OWNER)
		.input(CreateLinkInputSchema)
		.output(CreateLinkResponseSchema),

	/** GET /pairing/devices */
	listDevices: oc
		.route({
			method: "GET",
			path: "/pairing/devices",
			summary: "Paired devices that can reach this instance",
			tags: ["pairing"],
		})
		.meta(OWNER)
		.input(z.object({}))
		.output(z.object({ devices: z.array(DeviceSchema) })),

	/** PATCH /pairing/devices/{id} */
	renameDevice: oc
		.route({
			method: "PATCH",
			path: "/pairing/devices/{id}",
			summary: "Rename a paired device",
			tags: ["pairing"],
		})
		.meta(OWNER)
		.input(z.object({ id: z.string(), name: z.string().trim().min(1).max(80) }))
		.output(DeviceSchema),

	/** DELETE /pairing/devices/{id} */
	revokeDevice: oc
		.route({
			method: "DELETE",
			path: "/pairing/devices/{id}",
			summary: "Revoke a paired device; its next request is refused",
			tags: ["pairing"],
		})
		.meta(OWNER)
		.input(z.object({ id: z.string() }))
		.output(z.object({ revoked: z.boolean() })),
};

export const pairingContract = {
	manage: manageContract,

	/** POST /pairing/redeem — public: a device arrives with nothing but the link. */
	redeem: oc
		.route({
			method: "POST",
			path: "/pairing/redeem",
			summary: "Exchange a pairing link for a device session",
			tags: ["pairing"],
		})
		.input(RedeemInputSchema)
		.output(RedeemResponseSchema),
	/** POST /pairing/key: a device paired before keys existed asks for its own, until it first uses it. */
	claimKey: oc
		.route({
			method: "POST",
			path: "/pairing/key",
			summary: "Give a device paired by an older version its key",
			tags: ["pairing"],
		})
		.meta({ access: "view" })
		.output(z.object({ deviceKey: z.string() })),
};
