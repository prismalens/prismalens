// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { ImagesModule } from "../../threads/images/images.module.js";
import { CredentialsService } from "./crypto/credentials.service.js";
import { GitCredentialService } from "./git-credential.service.js";
import { HostRepositoriesService } from "./host-repositories.service.js";
import { IntegrationsController } from "./integrations.controller.js";
import { IntegrationsService } from "./integrations.service.js";
import { SourcesService } from "./sources.service.js";
import { TokenRefreshProcessor } from "./token-refresh.processor.js";

@Module({
	imports: [PrismaModule, ConfigModule, ImagesModule],
	controllers: [IntegrationsController],
	providers: [
		IntegrationsService,
		CredentialsService,
		TokenRefreshProcessor,
		GitCredentialService,
		SourcesService,
		HostRepositoriesService,
	],
	exports: [IntegrationsService, CredentialsService, GitCredentialService],
})
export class IntegrationsModule {}
