// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { USAGE_READ } from "../../transport/gateway/tools/usage.js";
import { HarnessModule } from "../harness/harness.module.js";
import { HarnessService } from "../harness/harness.service.js";
import { HarnessModelsService } from "../harness/harness-models.service.js";
import {
	HarnessRefreshService,
	harnessRefreshPort,
	REFRESH_PORT,
} from "../harness/harness-refresh.service.js";
import { harnessLimitSource, LIMIT_SOURCE } from "./limit-reads.js";
import { PriceRefreshService } from "./price-refresh.service.js";
import { UsageController } from "./usage.controller.js";
import { UsageService } from "./usage.service.js";

@Module({
	imports: [PrismaModule, HarnessModule],
	controllers: [UsageController],
	providers: [
		UsageService,
		{ provide: USAGE_READ, useExisting: UsageService },
		{
			provide: LIMIT_SOURCE,
			useFactory: harnessLimitSource,
			inject: [HarnessService, HarnessModelsService],
		},
		{
			provide: REFRESH_PORT,
			useFactory: harnessRefreshPort,
			inject: [HarnessService, UsageService],
		},
		HarnessRefreshService,
		PriceRefreshService,
	],
	exports: [HarnessRefreshService, USAGE_READ],
})
export class UsageModule {}
