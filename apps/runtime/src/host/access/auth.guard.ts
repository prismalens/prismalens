// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	CanActivate,
	ExecutionContext,
	ForbiddenException,
	Injectable,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
	UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ORPCError } from "@orpc/nest";
import { DEVICE_KEY_REASON } from "@prismalens/wire";
import type { Request } from "express";
import { PreviewsService } from "../previews/previews.service.js";
import { OperatorResolver } from "./operator.resolver.js";
import { IS_PUBLIC_KEY } from "./public.decorator.js";
import { refusalOf, routeOf } from "./route-access.js";

/** What a route of a preview that is off answers, to anyone. */
export const PREVIEW_OFF = "This isn't available.";

/** What a device without its key is told. */
export const KEY_MISSING =
	"This device needs its key to do that. Reload the page, or pair this device again.";

/** Signs the caller in, then holds each route to the level it declares (route-access.ts). */
@Injectable()
export class AuthGuard implements CanActivate {
	constructor(
		private readonly operator: OperatorResolver,
		private readonly reflector: Reflector,
		@Optional() private readonly previews?: PreviewsService,
	) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const route = routeOf(context.getClass(), context.getHandler());
		if (route.preview && !(await this.previews?.isOn(route.preview)))
			throw new NotFoundException(
				new ORPCError("NOT_FOUND", { message: PREVIEW_OFF }).toJSON(),
			);
		const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
			context.getHandler(),
			context.getClass(),
		]);
		if (isPublic) return true;

		const request = context.switchToHttp().getRequest<Request>();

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
			if (
				route.needsKey &&
				!(await this.operator.holdsKey(request, resolution.operator.device))
			)
				throw new ForbiddenException(
					new ORPCError("FORBIDDEN", {
						message: KEY_MISSING,
						data: { reason: DEVICE_KEY_REASON },
					}).toJSON(),
				);
			request.operator = resolution.operator;
			return true;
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
