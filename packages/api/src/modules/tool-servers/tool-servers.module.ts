// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { HarnessModule } from "../../core/harness/harness.module.js";
import { PrismaModule } from "../../core/prisma/prisma.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { CredentialsService } from "../integrations/crypto/credentials.service.js";
import { ToolServersController } from "./tool-servers.controller.js";
import { ToolServersService } from "./tool-servers.service.js";

/** The person's MCP servers that need a sign-in or a key. */
@Module({
	imports: [PrismaModule, HarnessModule, GatewayModule, ConfigModule],
	controllers: [ToolServersController],
	providers: [ToolServersService, CredentialsService],
})
export class ToolServersModule {}
