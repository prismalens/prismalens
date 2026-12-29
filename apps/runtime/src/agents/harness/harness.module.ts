// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ModuleRef } from "@nestjs/core";
import { homePaths } from "../../host/config/index.js";
import { updateChecksOn } from "../../host/settings/update.service.js";
import { CredentialsService } from "../../integrations/api/crypto/credentials.service.js";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { AgentChannels } from "./agent-channels.js";
import { AgentInstallService, qualifyAgent } from "./agent-install.service.js";
import { AgentInstanceService } from "./agent-instance.service.js";
import { AgentSetupService } from "./agent-setup.service.js";
import { AgentUpdatesService } from "./agent-updates.service.js";
import { HarnessService } from "./harness.service.js";
import { HarnessModelsService } from "./harness-models.service.js";
import { HarnessProbeService } from "./harness-probe.service.js";
import { ManagedAgentsController } from "./managed-agents.controller.js";
import { ManagedAgentsService } from "./managed-agents.service.js";
import { MANAGED_AGENTS } from "./managed-agents.token.js";
import { RepoSourceService } from "./repo-source.service.js";
import { ThreadNamerService } from "./thread-namer.service.js";

@Module({
	imports: [PrismaModule, ConfigModule],
	controllers: [ManagedAgentsController],
	providers: [
		ManagedAgentsService,
		{ provide: MANAGED_AGENTS, useExisting: ManagedAgentsService },
		{
			provide: AgentChannels,
			inject: [PrismaService],
			useFactory: (prisma: PrismaService) =>
				new AgentChannels({
					home: homePaths().home,
					checksOn: () => updateChecksOn(prisma, process.env),
				}),
		},
		{
			provide: AgentInstallService,
			inject: [AgentChannels, ModuleRef],
			useFactory: (channels: AgentChannels, modules: ModuleRef) =>
				new AgentInstallService({
					home: homePaths().home,
					channels,
					qualify: qualifyAgent,
					// Looked up per call: HarnessService itself depends on this service.
					launchSettings: async (id) => {
						const s = await modules.get(HarnessService).getSettings();
						return {
							binaryPath: s.binaryPaths?.[id],
							source: s.agentSource?.[id],
						};
					},
					ownVersions: (id) => modules.get(HarnessService).ownVersions(id),
				}),
		},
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
		ManagedAgentsService,
		MANAGED_AGENTS,
		AgentChannels,
		AgentInstallService,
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
