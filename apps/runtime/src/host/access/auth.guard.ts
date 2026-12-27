// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ForbiddenException,
	Injectable,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
	UnauthorizedException,
} from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import type { Request } from "express";
import { PreviewsService } from "../previews/previews.service.js";
import { OperatorResolver } from "./operator.resolver.js";
import { type HandlerRoute, refusalOf } from "./route-access.js";

/** What a route of a preview that is off answers, to anyone. */
export const PREVIEW_OFF = "This isn't available.";

/** Signs the caller in, then holds each route to the level it declares (route-access.ts). */
@Injectable()
export class AuthGuard {
	constructor(
		private readonly operator: OperatorResolver,
		@Optional() private readonly previews?: PreviewsService,
	) {}

	/** Throws the refusal; sets `request.operator` when the caller is signed in. */
	async admit(route: HandlerRoute, request: Request): Promise<void> {
		if (route.preview && !(await this.previews?.isOn(route.preview)))
			throw new NotFoundException(
				new ORPCError("NOT_FOUND", { message: PREVIEW_OFF }).toJSON(),
			);
		if (route.open) return;

		try {
			const resolution = await this.operator.resolveWithReason(request);
			if (!resolution.operator) {
				if (resolution.reason === "revoked") {
					throw new UnauthorizedException({
						message: "Authentication required",
						reason: "revoked",
					});
				}
				throw new UnauthorizedException("Authentication required");
			}
			const refusal = refusalOf(route, resolution.operator.device.scopes);
			// The body an oRPC refusal has, so a client reads the same code from either.
			if (refusal !== null)
				throw new ForbiddenException(
					new ORPCError("FORBIDDEN", { message: refusal }).toJSON(),
				);
			request.operator = resolution.operator;
		} catch (error) {
			// A refusal stays a refusal; anything else is a server fault (a database outage),
			// and a 401 would tell the browser to pair again.
			if (
				error instanceof UnauthorizedException ||
				error instanceof ForbiddenException
			) {
				throw error;
			}
			throw new ServiceUnavailableException(
				"PrismaLens could not check this device just now. Try again in a moment.",
			);
		}
	}
}
