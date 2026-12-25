// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, UseGuards } from "@nestjs/common";
import { Implement, implement } from "@orpc/nest";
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
			// Any device that may answer an ask may also take its standing yes back.
			remove: implement(allowancesContract.remove).handler(({ input }) =>
				this.allowances.remove(input.id),
			),
		};
	}
}
