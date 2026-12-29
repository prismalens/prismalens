// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { previewsContract } from "@prismalens/wire";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { writes } from "../../transport/http/throttle.js";
import { requireOwner } from "../access/owner.js";
import { PreviewError, PreviewsService } from "./previews.service.js";

@Injectable()
export class PreviewsController {
	static readonly http: HttpFace<PreviewsController> = {
		throttle: writes,
		routes: { routes: contract },
	};

	constructor(private readonly previews: PreviewsService) {}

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
