// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { operatorContract } from "@prismalens/wire";
import type { Request } from "express";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { deviceCookieHeader } from "./device-cookie.js";
import type { InstanceIdentity } from "./instance-identity.js";
import type { OperatorResolver } from "./operator.resolver.js";

/**
 * Public because its whole job is to answer "am I the operator?" before the
 * caller is one. It returns the reason or null and nothing else about the
 * instance.
 */
export class OperatorController {
	static readonly http: HttpFace<OperatorController> = {
		open: true,
		routes: { operatorRoutes: contract },
	};

	constructor(
		private readonly operator: OperatorResolver,
		private readonly instance: InstanceIdentity,
	) {}

	operatorRoutes() {
		return {
			whoami: implement(operatorContract.whoami).handler(
				async ({ context }) => {
					const request = context.request as Request;
					const resolution = await this.operator.resolveWithReason(request);
					const operator = resolution.operator;
					// Sliding expiry: a browser that keeps visiting keeps its cookie.
					if (operator && operator.credential.via !== "bearer") {
						request.res?.append(
							"Set-Cookie",
							deviceCookieHeader(
								this.instance.deviceCookie,
								operator.credential.token,
								this.instance.secureFor(request),
							),
						);
					}
					return {
						via: operator?.via ?? null,
						scopes: operator?.device.scopes ?? [],
						...(operator && {
							deviceKey: this.operator.holdsKey(request, operator.device)
								? ("held" as const)
								: ("missing" as const),
						}),
						...(resolution.reason ? { reason: resolution.reason } : {}),
					};
				},
			),
		};
	}
}
