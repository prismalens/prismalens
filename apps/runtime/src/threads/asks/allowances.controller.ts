// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { allowancesContract } from "@prismalens/wire";
import { implement } from "../../shared/utils/implement.js";
import { Contract, Throttled } from "../../transport/http/route.js";
import { writes } from "../../transport/http/throttle.js";
import { AllowancesService } from "./allowances.service.js";

@Throttled(writes)
@Injectable()
export class AllowancesController {
	constructor(private readonly allowances: AllowancesService) {}

	@Contract()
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
