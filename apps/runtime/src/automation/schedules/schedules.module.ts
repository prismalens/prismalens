// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { HarnessModule } from "../../agents/harness/harness.module.js";
import { DispatchModule } from "../../threads/dispatch/dispatch.module.js";
import { CronModule } from "../cron/cron.module.js";
import { SchedulesController } from "./schedules.controller.js";
import { SchedulesService } from "./schedules.service.js";

@Module({
	imports: [CronModule, DispatchModule, HarnessModule],
	controllers: [SchedulesController],
	providers: [SchedulesService],
	exports: [SchedulesService],
})
export class SchedulesModule {}
