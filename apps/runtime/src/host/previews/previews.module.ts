// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Global, Module } from "@nestjs/common";
import { PreviewsController } from "./previews.controller.js";
import { PreviewsService } from "./previews.service.js";

/** Global: the auth guard, the gateway and any feature ask it. */
@Global()
@Module({
	controllers: [PreviewsController],
	providers: [PreviewsService],
	exports: [PreviewsService],
})
export class PreviewsModule {}
