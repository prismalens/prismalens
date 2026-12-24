// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { PrismaModule } from "../../core/prisma/prisma.module.js";
import { OutsideAppsService } from "./outside-apps.service.js";
import { ToolClientsService } from "./tool-clients.service.js";

/** Apps outside PrismaLens that a person connects to it. */
@Module({
	imports: [PrismaModule],
	providers: [ToolClientsService, OutsideAppsService],
	exports: [ToolClientsService, OutsideAppsService],
})
export class ToolClientsModule {}
