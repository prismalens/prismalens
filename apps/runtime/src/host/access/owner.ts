// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The owner is the device holding `admin:access`: the host's own session.
 * Everything instance-wide (settings, credentials, resets, what agents may
 * run) is the owner's to change; a paired device uses the instance.
 */

import { ORPCError } from "@orpc/server";
import type { Request } from "express";
import { ACCESS_SCOPE, OPERATE_SCOPE } from "../auth/index.js";

export const OWNER_ONLY = "Only the owner can do this.";

export function isOwner(request: unknown): boolean {
	return !!(request as Request | undefined)?.operator?.device.scopes.includes(
		ACCESS_SCOPE,
	);
}

/** Whether the device may start, continue and stop runs. */
export function mayOperate(request: unknown): boolean {
	return !!(request as Request | undefined)?.operator?.device.scopes.includes(
		OPERATE_SCOPE,
	);
}

/** Told for every refusal at the operate level, so it names no action. */
export const VIEW_ONLY = "This device can only view and answer.";

/** Refuses a device that is only paired to view and answer; `message` can say what it was refused. */
export function requireOperate(request: unknown, message = VIEW_ONLY): void {
	if (!mayOperate(request)) throw new ORPCError("FORBIDDEN", { message });
}

/** Refuses anyone but the owner; answers the owner's device id. */
export function requireOwner(
	request: unknown,
	message = OWNER_ONLY,
): string | null {
	if (!isOwner(request)) throw new ORPCError("FORBIDDEN", { message });
	return (request as Request).operator?.device.id ?? null;
}
