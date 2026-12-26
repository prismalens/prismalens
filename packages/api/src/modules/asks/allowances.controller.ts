// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, UseGuards } from "@nestjs/common";
import { Implement, implement, ORPCError } from "@orpc/nest";
import { allowancesContract } from "@prismalens/contracts";
import { MutationThrottleGuard } from "../../core/throttle/mutation-throttle.guard.js";
import { AllowancesService } from "./allowances.service.js";

@UseGuards(MutationThrottleGuard)
@Controller()
export class AllowancesController {
	constructor(private readonly allowances: AllowancesService) {}

	@Implement(allowancesContract)
	routes() {
		return {
			list: implement(allowancesContract.list).handler(() =>
				this.allowances.list(),
			),
			// Any device that may answer an ask may also widen its standing yes or take it back.
			setEverywhere: implement(allowancesContract.setEverywhere).handler(
				async ({ input }) => {
					const list = await this.allowances.setEverywhere(
						input.id,
						input.everywhere,
					);
					if (!list)
						throw new ORPCError("NOT_FOUND", {
							message: "It is no longer always allowed.",
						});
					return list;
				},
			),
			remove: implement(allowancesContract.remove).handler(({ input }) =>
				this.allowances.remove(input.id),
			),
		};
	}
}
