// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { CredentialsService } from "../../modules/integrations/crypto/credentials.service.js";
import { PrismaModule } from "../prisma/prisma.module.js";
import { AgentInstanceService } from "./agent-instance.service.js";
import { AgentSetupService } from "./agent-setup.service.js";
import { AgentUpdatesService } from "./agent-updates.service.js";
import { HarnessService } from "./harness.service.js";
import { HarnessModelsService } from "./harness-models.service.js";
import { HarnessProbeService } from "./harness-probe.service.js";
import { RepoSourceService } from "./repo-source.service.js";
import { ThreadNamerService } from "./thread-namer.service.js";

@Module({
	imports: [PrismaModule, ConfigModule],
	providers: [
		AgentInstanceService,
		AgentSetupService,
		AgentUpdatesService,
		CredentialsService,
		HarnessService,
		RepoSourceService,
		HarnessProbeService,
		HarnessModelsService,
		ThreadNamerService,
	],
	exports: [
		AgentInstanceService,
		AgentSetupService,
		AgentUpdatesService,
		HarnessService,
		RepoSourceService,
		HarnessProbeService,
		HarnessModelsService,
		ThreadNamerService,
	],
})
export class HarnessModule {}
