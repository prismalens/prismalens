// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { HealthController } from "./health.controller.js";

@Module({
	controllers: [HealthController],
})
export class HealthModule {}
