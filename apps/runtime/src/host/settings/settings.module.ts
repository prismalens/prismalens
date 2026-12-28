// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { forwardRef, Module } from "@nestjs/common";
import { HarnessModule } from "../../agents/harness/harness.module.js";
import { UsageModule } from "../../agents/usage/usage.module.js";
import { IntegrationsModule } from "../../integrations/api/integrations.module.js";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { AboutService } from "./about.service.js";
import { DiagnosticsService } from "./diagnostics.service.js";
import { SettingsController } from "./settings.controller.js";
import { SettingsService } from "./settings.service.js";
import { UpdateService } from "./update.service.js";

@Module({
	imports: [
		PrismaModule,
		HarnessModule,
		UsageModule,
		forwardRef(() => IntegrationsModule),
	],
	controllers: [SettingsController],
	providers: [SettingsService, AboutService, UpdateService, DiagnosticsService],
	exports: [SettingsService],
})
export class SettingsModule {}
