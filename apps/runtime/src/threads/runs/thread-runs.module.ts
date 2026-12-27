// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { forwardRef, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { HarnessModule } from "../../agents/harness/harness.module.js";
import { SettingsModule } from "../../host/settings/settings.module.js";
import { IntegrationsModule } from "../../integrations/api/integrations.module.js";
import { TOOL_ASKS } from "../../transport/gateway/tools/asks.js";
import { AllowancesController } from "../asks/allowances.controller.js";
import { AllowancesService } from "../asks/allowances.service.js";
import { ASKS_PORT } from "../asks/asks.contract.js";
import { AsksService } from "../asks/asks.service.js";
import { CommandsModule } from "../commands/commands.module.js";
import { ComposerModule } from "../composer/composer.module.js";
import { AttachmentsService } from "./attachments.service.js";
import { StreamRelayService } from "./stream-relay.service.js";
import { ThreadRunsController } from "./thread-runs.controller.js";
import { ThreadRunsService } from "./thread-runs.service.js";
import { ThreadStreamController } from "./thread-stream.controller.js";
import { ThreadSearchService } from "./thread-window/thread-search.service.js";
import { ThreadWindowService } from "./thread-window/thread-window.service.js";
import { ToolAsksService } from "./tool-asks.service.js";

@Module({
	imports: [
		ConfigModule,
		HarnessModule,
		SettingsModule,
		IntegrationsModule,
		ComposerModule,
		CommandsModule,
	],
	controllers: [
		ThreadRunsController,
		ThreadStreamController,
		AllowancesController,
	],
	providers: [
		ThreadRunsService,
		StreamRelayService,
		AttachmentsService,
		ThreadWindowService,
		ThreadSearchService,
		AllowancesService,
		AsksService,
		{ provide: ASKS_PORT, useExisting: AsksService },
		ToolAsksService,
		{ provide: TOOL_ASKS, useExisting: ToolAsksService },
	],
	exports: [
		AsksService,
		ASKS_PORT,
		ToolAsksService,
		TOOL_ASKS,
		ComposerModule,
		AttachmentsService,
		ThreadRunsService,
		StreamRelayService,
		ThreadWindowService,
		ThreadSearchService,
	],
})
export class ThreadRunsModule {}
