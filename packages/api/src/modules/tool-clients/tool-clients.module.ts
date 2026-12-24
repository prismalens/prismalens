// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module, type NestModule } from "@nestjs/common";
import { HarnessModule } from "../../core/harness/harness.module.js";
import { PrismaModule } from "../../core/prisma/prisma.module.js";
import { InvestigationsModule } from "../investigations/investigations.module.js";
import { ThreadToolsModule } from "../thread-tools/thread-tools.module.js";
import { ThreadsModule } from "../threads/threads.module.js";
import { ConnectedAppsService } from "./connected-apps.service.js";
import { OutsideAdmission } from "./outside-admission.service.js";
import { OutsideAppsService } from "./outside-apps.service.js";
import { OutsideCallers } from "./outside-callers.service.js";
import {
	ToolClientsController,
	ToolClientsSignInController,
} from "./tool-clients.controller.js";
import { ToolClientsService } from "./tool-clients.service.js";

/** Apps outside PrismaLens that a person connects to it. */
@Module({
	imports: [
		PrismaModule,
		HarnessModule,
		InvestigationsModule,
		ThreadsModule,
		ThreadToolsModule,
	],
	controllers: [ToolClientsController, ToolClientsSignInController],
	providers: [
		ToolClientsService,
		OutsideAdmission,
		OutsideCallers,
		OutsideAppsService,
		ConnectedAppsService,
	],
	exports: [ToolClientsService, OutsideAdmission, OutsideAppsService],
})
export class ToolClientsModule implements NestModule {
	constructor(private readonly apps: OutsideAppsService) {}

	/** Before the app's routes and its own pages. */
	configure(): void {
		this.apps.servePage();
	}
}
