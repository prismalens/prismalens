// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Device pairing.
 *
 * The operator mints a one-time link on the host. The device that opens it
 * exchanges the link token for a device token and holds it until the operator
 * revokes the device. Nothing expires a device on its own: revocation is the
 * control, and it lives on the host.
 *
 * Only hashes are stored. The raw link token is returned once, at creation,
 * and the raw device token once, at redemption. A read of either table can
 * never mint a credential.
 *
 * Everything here is store-agnostic so the CLI (`pl pair`, directly on the
 * workspace database) and the API share one implementation.
 */

import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";

/** Sees runs and answers their asks. */
export const READ_SCOPE = "threads:read";
/** Starts, continues and stops runs; opted into when the link is made. */
export const OPERATE_SCOPE = "threads:operate";

/** What a paired device may do at most. Minting links and revoking devices are not on it. */
export const DEVICE_SCOPES = [READ_SCOPE, OPERATE_SCOPE] as const;
export type DeviceScope = (typeof DEVICE_SCOPES)[number];

/** Manages who else may pair. */
export const ACCESS_SCOPE = "admin:access";

/**
 * The host's own session: a device's scopes plus managing pairing. Only a
 * credential that already holds the workspace mints a link with these: the
 * startup link `pl up` prints, and the Electron launcher's.
 */
export const OPERATOR_SCOPES = [...DEVICE_SCOPES, ACCESS_SCOPE] as const;

/** The name a startup link gives the device that redeems it: the host's own name. */
export const STARTUP_LINK_LABEL = hostname() || "This machine";

export const PAIRING_LINK_TTL_MS = 15 * 60 * 1000;

/** The path the link opens; the SPA reads the token from the fragment, which never reaches a server log. */
export const PAIRING_PATH = "/pair";

export type PairingErrorReason = "invalid" | "expired" | "used";

export class PairingError extends Error {
	constructor(
		public readonly reason: PairingErrorReason,
		message: string,
	) {
		super(message);
		this.name = "PairingError";
	}
}

export interface PairingLinkRecord {
	id: string;
	label: string | null;
	scopes: string;
	expiresAt: Date;
	usedAt: Date | null;
}

export interface DeviceRecord {
	id: string;
	name: string;
	scopes: string[];
	userAgent: string | null;
	createdAt: Date;
	lastSeenAt: Date | null;
	revokedAt: Date | null;
	/** When its key was settled: given at pairing, or first used. Null may still ask for it. */
	keyedAt: Date | null;
}

export interface PairingStore {
	createLink(input: {
		tokenHash: string;
		label: string | null;
		scopes: string;
		expiresAt: Date;
	}): Promise<PairingLinkRecord>;
	findLinkByHash(tokenHash: string): Promise<PairingLinkRecord | null>;
	/**
	 * Mark the link used and create the device in one transaction. Must throw
	 * when the link is already used, so two devices racing on one link cannot
	 * both win; the unique index on `pairingLinkId` is the backstop.
	 */
	redeemLink(input: {
		linkId: string;
		tokenHash: string;
		name: string;
		scopes: string[];
		userAgent: string | null;
	}): Promise<DeviceRecord>;
	/** Mark an unused link used without pairing a device; false when it was already used. */
	claimLink(linkId: string): Promise<boolean>;
	findDeviceByHash(tokenHash: string): Promise<DeviceRecord | null>;
	touchDevice(id: string, at: Date): Promise<void>;
	/** The device holds its key from now on; a no-op once set. */
	settleKey(id: string, at: Date): Promise<void>;
	listDevices(): Promise<DeviceRecord[]>;
	/** Null when there is no such device or it is revoked. */
	renameDevice(id: string, name: string): Promise<DeviceRecord | null>;
	revokeDevice(id: string, at: Date): Promise<DeviceRecord | null>;
}

export function generateToken(): string {
	return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

export function buildPairingUrl(origin: string, token: string): string {
	const base = new URL(origin);
	base.pathname = PAIRING_PATH;
	base.search = "";
	base.hash = token;
	return base.toString();
}

export interface CreatedPairingLink {
	id: string;
	token: string;
	expiresAt: Date;
}

export async function createPairingLink(
	store: PairingStore,
	input: {
		label?: string;
		/** What the redeemed device may do; view and answer by default. */
		scopes?: readonly string[];
		ttlMs?: number;
		now?: Date;
	} = {},
): Promise<CreatedPairingLink> {
	const token = generateToken();
	const now = input.now ?? new Date();
	const link = await store.createLink({
		tokenHash: hashToken(token),
		label: input.label?.trim() || null,
		scopes: JSON.stringify(input.scopes ?? [READ_SCOPE]),
		expiresAt: new Date(now.getTime() + (input.ttlMs ?? PAIRING_LINK_TTL_MS)),
	});
	return { id: link.id, token, expiresAt: link.expiresAt };
}

export interface RedeemedDevice {
	/** Shown once. */
	token: string;
	device: DeviceRecord;
}

export type DevicePairedListener = (event: {
	linkId: string;
	device: DeviceRecord;
}) => void;

const pairedListeners = new Set<DevicePairedListener>();

/** In-process: `pl up` runs the API it started, and prints a line per pairing (#673 w55). */
export function onDevicePaired(listener: DevicePairedListener): () => void {
	pairedListeners.add(listener);
	return () => pairedListeners.delete(listener);
}

export async function redeemPairingLink(
	store: PairingStore,
	input: { token: string; name: string; userAgent?: string; now?: Date },
): Promise<RedeemedDevice> {
	const redeemed = await redeemLinkToken(store, input);
	for (const listener of pairedListeners) {
		try {
			listener({ linkId: redeemed.linkId, device: redeemed.device });
		} catch {
			// A listener prints a line; its failure must not fail the pairing.
		}
	}
	return { token: redeemed.token, device: redeemed.device };
}

/**
 * The operator's label wins, else the device's own name ("Pixel 9") (#763). The
 * startup link's label names the host, not a device, so the sent name beats it (#1024).
 */
export function deviceNameFor(
	label: string | null,
	sent: string,
	startup: string = STARTUP_LINK_LABEL,
): string {
	const own = label?.trim() ?? "";
	const name = sent.trim();
	if (own === startup) return name || own;
	return own || name || "Paired device";
}

async function redeemLinkToken(
	store: PairingStore,
	input: { token: string; name: string; userAgent?: string; now?: Date },
): Promise<RedeemedDevice & { linkId: string }> {
	const now = input.now ?? new Date();
	const link = await store.findLinkByHash(hashToken(input.token));
	if (!link) {
		throw new PairingError("invalid", "This pairing link is not valid.");
	}
	if (link.usedAt) {
		throw new PairingError(
			"used",
			"This pairing link was already used. Create a new one on the host.",
		);
	}
	if (link.expiresAt.getTime() <= now.getTime()) {
		throw new PairingError(
			"expired",
			"This pairing link has expired. Create a new one on the host.",
		);
	}
	const deviceToken = generateToken();
	const device = await store.redeemLink({
		linkId: link.id,
		tokenHash: hashToken(deviceToken),
		name: deviceNameFor(link.label, input.name),
		scopes: parseScopes(link.scopes),
		userAgent: input.userAgent ?? null,
	});
	return { token: deviceToken, device, linkId: link.id };
}

/**
 * An already-paired host browser trades a fresh operator link for its
 * terminal key (#931) without pairing a second device. Only a link that
 * grants `admin:access` counts; it is used up like a redeemed one.
 */
export async function claimOperatorLink(
	store: PairingStore,
	token: string,
	now: Date = new Date(),
): Promise<void> {
	const link = await store.findLinkByHash(hashToken(token));
	if (!link || !parseScopes(link.scopes).includes(ACCESS_SCOPE)) {
		throw new PairingError(
			"invalid",
			"This link is not an operator link from the host.",
		);
	}
	if (link.usedAt) {
		throw new PairingError(
			"used",
			"This link was already used. Run `pl pair --operator` for another.",
		);
	}
	if (link.expiresAt.getTime() <= now.getTime()) {
		throw new PairingError(
			"expired",
			"This link has expired. Run `pl pair --operator` for another.",
		);
	}
	if (!(await store.claimLink(link.id))) {
		throw new PairingError(
			"used",
			"This link was already used. Run `pl pair --operator` for another.",
		);
	}
}

/** How often `lastSeenAt` is written; a request inside the window costs no write. */
const TOUCH_INTERVAL_MS = 60 * 1000;

/** The device behind a token, or null when there is none or it was revoked. */
export async function authenticateDevice(
	store: PairingStore,
	token: string,
	now: Date = new Date(),
): Promise<DeviceRecord | null> {
	const result = await authenticateDeviceToken(store, token, now);
	return result.device;
}

/** Authenticates a device token, distinguishing revoked devices from unknown tokens. */
export async function authenticateDeviceToken(
	store: PairingStore,
	token: string,
	now: Date = new Date(),
): Promise<
	| { device: DeviceRecord; reason?: never }
	| { device: null; reason?: "revoked" }
> {
	if (!token) return { device: null };
	const device = await store.findDeviceByHash(hashToken(token));
	if (!device) return { device: null };
	if (device.revokedAt) return { device: null, reason: "revoked" };
	if (
		!device.lastSeenAt ||
		now.getTime() - device.lastSeenAt.getTime() > TOUCH_INTERVAL_MS
	) {
		await store.touchDevice(device.id, now);
	}
	return { device };
}

/**
 * The Prisma-backed store. `prisma` is typed loosely so this package keeps
 * `@prismalens/database` as a peer, the same way `createAuth` does.
 */
export function prismaPairingStore(prisma: unknown): PairingStore {
	const db = prisma as PrismaPairingClient;
	const toDevice = (row: DeviceRow): DeviceRecord => ({
		id: row.id,
		name: row.name,
		scopes: parseScopes(row.scopes),
		userAgent: row.userAgent,
		createdAt: row.createdAt,
		lastSeenAt: row.lastSeenAt,
		revokedAt: row.revokedAt,
		keyedAt: row.keyedAt,
	});
	return {
		createLink: (data) => db.pairingLink.create({ data }),
		findLinkByHash: (tokenHash) =>
			db.pairingLink.findUnique({ where: { tokenHash } }),
		redeemLink: async (input) =>
			db.$transaction(async (tx) => {
				const claimed = await tx.pairingLink.updateMany({
					where: { id: input.linkId, usedAt: null },
					data: { usedAt: new Date() },
				});
				if (claimed.count !== 1) {
					throw new PairingError(
						"used",
						"This pairing link was already used. Create a new one on the host.",
					);
				}
				return toDevice(
					await tx.deviceSession.create({
						data: {
							tokenHash: input.tokenHash,
							name: input.name,
							scopes: JSON.stringify(input.scopes),
							userAgent: input.userAgent,
							pairingLinkId: input.linkId,
							keyedAt: new Date(),
						},
					}),
				);
			}),
		claimLink: async (linkId) =>
			(
				await db.pairingLink.updateMany({
					where: { id: linkId, usedAt: null },
					data: { usedAt: new Date() },
				})
			).count === 1,
		findDeviceByHash: async (tokenHash) => {
			const row = await db.deviceSession.findUnique({ where: { tokenHash } });
			return row ? toDevice(row) : null;
		},
		touchDevice: async (id, at) => {
			await db.deviceSession.update({
				where: { id },
				data: { lastSeenAt: at },
			});
		},
		settleKey: async (id, at) => {
			await db.deviceSession.updateMany({
				where: { id, keyedAt: null },
				data: { keyedAt: at },
			});
		},
		listDevices: async () =>
			(
				await db.deviceSession.findMany({
					where: { revokedAt: null },
					orderBy: { createdAt: "asc" },
				})
			).map(toDevice),
		renameDevice: async (id, name) => {
			const trimmed = name.trim();
			if (!trimmed) return null;
			const renamed = await db.deviceSession.updateMany({
				where: { id, revokedAt: null },
				data: { name: trimmed },
			});
			if (renamed.count !== 1) return null;
			const row = await db.deviceSession.findUnique({ where: { id } });
			return row ? toDevice(row) : null;
		},
		revokeDevice: async (id, at) => {
			const revoked = await db.deviceSession.updateMany({
				where: { id, revokedAt: null },
				data: { revokedAt: at },
			});
			if (revoked.count !== 1) return null;
			const row = await db.deviceSession.findUnique({ where: { id } });
			return row ? toDevice(row) : null;
		},
	};
}

function parseScopes(raw: string): string[] {
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed)
			? parsed.filter((s): s is string => typeof s === "string")
			: [];
	} catch {
		return [];
	}
}

interface DeviceRow {
	id: string;
	name: string;
	scopes: string;
	userAgent: string | null;
	createdAt: Date;
	lastSeenAt: Date | null;
	revokedAt: Date | null;
	keyedAt: Date | null;
}

/** The slice of the Prisma client this module touches. */
interface PrismaPairingClient {
	pairingLink: {
		create(args: {
			data: {
				tokenHash: string;
				label: string | null;
				scopes: string;
				expiresAt: Date;
			};
		}): Promise<PairingLinkRecord>;
		findUnique(args: {
			where: { tokenHash: string };
		}): Promise<PairingLinkRecord | null>;
		updateMany(args: {
			where: { id: string; usedAt: null };
			data: { usedAt: Date };
		}): Promise<{ count: number }>;
	};
	deviceSession: {
		findUnique(args: {
			where: { tokenHash: string } | { id: string };
		}): Promise<DeviceRow | null>;
		findMany(args: {
			where: { revokedAt: null };
			orderBy: { createdAt: "asc" };
		}): Promise<DeviceRow[]>;
		update(args: {
			where: { id: string };
			data: { lastSeenAt: Date };
		}): Promise<DeviceRow>;
		updateMany(args: {
			where: { id: string; revokedAt: null };
			data: { revokedAt: Date } | { name: string };
		}): Promise<{ count: number }>;
		updateMany(args: {
			where: { id: string; keyedAt: null };
			data: { keyedAt: Date };
		}): Promise<{ count: number }>;
	};
	$transaction<T>(
		fn: (tx: {
			pairingLink: {
				updateMany(args: {
					where: { id: string; usedAt: null };
					data: { usedAt: Date };
				}): Promise<{ count: number }>;
			};
			deviceSession: {
				create(args: {
					data: {
						tokenHash: string;
						name: string;
						scopes: string;
						userAgent: string | null;
						pairingLinkId: string;
						keyedAt: Date;
					};
				}): Promise<DeviceRow>;
			};
		}) => Promise<T>,
	): Promise<T>;
}
