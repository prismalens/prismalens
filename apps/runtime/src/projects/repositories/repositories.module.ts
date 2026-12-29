// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { HarnessModule } from "../../agents/harness/harness.module.js";
import { IntegrationsModule } from "../../integrations/api/integrations.module.js";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { ImagesModule } from "../../threads/images/images.module.js";
import { RunWorkspacesModule } from "../run-workspaces/run-workspaces.module.js";
import { ProjectImportController } from "./import/project-import.controller.js";
import { ProjectImportService } from "./import/project-import.service.js";
import { ProjectSettingsController } from "./project-settings.controller.js";
import { ProjectSettingsService } from "./project-settings.service.js";
import { RepositoriesController } from "./repositories.controller.js";
import { RepositoriesService } from "./repositories.service.js";
import { RepositoryIconService } from "./repository-icon.service.js";

@Module({
	imports: [
		PrismaModule,
		HarnessModule,
		IntegrationsModule,
		ImagesModule,
		RunWorkspacesModule,
	],
	controllers: [
		RepositoriesController,
		ProjectSettingsController,
		ProjectImportController,
	],
	providers: [
		RepositoriesService,
		RepositoryIconService,
		ProjectImportService,
		ProjectSettingsService,
	],
	exports: [RepositoriesService, RepositoryIconService, ProjectSettingsService],
})
export class RepositoriesModule {}
