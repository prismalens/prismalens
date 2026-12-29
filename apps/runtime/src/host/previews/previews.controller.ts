// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, UseGuards } from "@nestjs/common";
import { Implement, implement, ORPCError } from "@orpc/nest";
import { previewsContract } from "@prismalens/wire";
import { MutationThrottleGuard } from "../../transport/throttle/mutation-throttle.guard.js";
import { requireOwner } from "../access/owner.js";
import { PreviewError, PreviewsService } from "./previews.service.js";

@UseGuards(MutationThrottleGuard)
@Controller()
export class PreviewsController {
	constructor(private readonly previews: PreviewsService) {}

	@Implement(previewsContract)
	routes() {
		return {
			list: implement(previewsContract.list).handler(() =>
				this.previews.list(),
			),
			set: implement(previewsContract.set).handler(
				async ({ input, context }) => {
					requireOwner(
						context.request,
						"Only the owner can turn a preview on or off.",
					);
					try {
						return await this.previews.set(input.id, input.on);
					} catch (error) {
						if (error instanceof PreviewError)
							throw new ORPCError(error.code, { message: error.message });
						throw error;
					}
				},
			),
		};
	}
}
