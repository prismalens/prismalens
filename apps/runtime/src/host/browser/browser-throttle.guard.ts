// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ExecutionContext, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { MutationThrottleGuard } from "../../transport/throttle/mutation-throttle.guard.js";

/** The owner's own keys, paste and scroll on a tab: a typist sends one per key (#1411). */
const INPUT = /\/browser\/[^/]+\/input$/;

/** The browser's writes keep the mutation limit, except input to a tab; its handler still refuses all but the owner. */
@Injectable()
export class BrowserThrottleGuard extends MutationThrottleGuard {
	protected override async shouldSkip(
		context: ExecutionContext,
	): Promise<boolean> {
		const req = context.switchToHttp().getRequest<Request>();
		return INPUT.test(req.path) || super.shouldSkip(context);
	}
}
