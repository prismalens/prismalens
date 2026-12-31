// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import { DEVICE_KEY_REASON } from "@prismalens/wire";
import type { Request } from "express";
import { HttpError } from "../../shared/utils/http-error.js";
import type { PreviewsService } from "../previews/previews.service.js";
import type { OperatorResolver } from "./operator.resolver.js";
import { type HandlerRoute, refusalOf } from "./route-access.js";

/** What a route of a preview that is off answers, to anyone. */
export const PREVIEW_OFF = "This isn't available.";

/** What a device without its key is told. */
export const KEY_MISSING =
	"This device needs its key to do that. Reload the page, or pair this device again.";

/** Signs the caller in, then holds each route to the level it declares (route-access.ts). */
export class AuthGuard {
	constructor(
		private readonly operator: OperatorResolver,
		private readonly previews?: PreviewsService,
	) {}

	/** Throws the refusal; sets `request.operator` when the caller is signed in. */
	async admit(route: HandlerRoute, request: Request): Promise<void> {
		if (route.preview && !(await this.previews?.isOn(route.preview)))
			throw new HttpError(
				404,
				new ORPCError("NOT_FOUND", { message: PREVIEW_OFF }).toJSON(),
			);
		if (route.open) return;

		try {
			const resolution = await this.operator.resolveWithReason(request);
			if (!resolution.operator) {
				if (resolution.reason === "revoked") {
					throw new HttpError(401, {
						message: "Authentication required",
						reason: "revoked",
					});
				}
				throw new HttpError(401, "Authentication required");
			}
			const refusal = refusalOf(route, resolution.operator.device.scopes);
			// The body an oRPC refusal has, so a client reads the same code from either.
			if (refusal !== null)
				throw new HttpError(
					403,
					new ORPCError("FORBIDDEN", { message: refusal }).toJSON(),
				);
			if (
				route.needsKey &&
				!this.operator.holdsKey(request, resolution.operator.device)
			)
				throw new HttpError(
					403,
					new ORPCError("FORBIDDEN", {
						message: KEY_MISSING,
						data: { reason: DEVICE_KEY_REASON },
					}).toJSON(),
				);
			request.operator = resolution.operator;
		} catch (error) {
			// A refusal stays a refusal; anything else is a server fault (a database outage),
			// and a 401 would tell the browser to pair again.
			if (error instanceof HttpError) throw error;
			throw new HttpError(
				503,
				"PrismaLens could not check this device just now. Try again in a moment.",
			);
		}
	}
}
