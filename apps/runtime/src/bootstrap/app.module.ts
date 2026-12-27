// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { getConfig } from "../host/config/index.js";
import { LoggerModule } from "../host/logger/integrations/nestjs/index.js";
import { AppController } from "./app.controller.js";

import { UsageModule } from "../agents/usage/usage.module.js";
import { SchedulesModule } from "../automation/schedules/schedules.module.js";
import { WakesModule } from "../automation/wakes/wakes.module.js";
import { AuthModule } from "../host/access/index.js";
import { BrowserModule } from "../host/browser/browser.module.js";
// Core modules
import { PreviewsModule } from "../host/previews/previews.module.js";
import { PushModule } from "../host/push/push.module.js";
import { SettingsModule } from "../host/settings/settings.module.js";
import { SetupModule } from "../host/setup/setup.module.js";
import { TelemetryModule } from "../host/telemetry/telemetry.module.js";
import { IntegrationsModule } from "../integrations/api/integrations.module.js";
import { RepositoriesModule } from "../projects/repositories/repositories.module.js";
import { resolveServiceVersion } from "../shared/utils/service-version.js";
import { PrismaModule } from "../store/prisma/prisma.module.js";
// Feature modules
import { AttentionModule } from "../threads/attention/attention.module.js";
// Infrastructure modules
import { DispatchModule } from "../threads/dispatch/dispatch.module.js";
import { ImagesModule } from "../threads/images/images.module.js";
import { ThreadRunsModule } from "../threads/runs/thread-runs.module.js";
import { ThreadsModule } from "../threads/threads.module.js";
import { ThreadToolsModule } from "../threads/tools/thread-tools.module.js";
import { ThreadTreeModule } from "../threads/tree/thread-tree.module.js";
import { HealthModule } from "../transport/health/health.module.js";
import { LiveModule } from "../transport/live/live.module.js";
import { OpenAPIModule } from "../transport/openapi/openapi.module.js";
import { TerminalModule } from "../transport/terminal/terminal.module.js";
import { ToolClientsModule } from "../transport/tool-clients/tool-clients.module.js";
import { RuntimeLifecycleModule } from "./lifecycle/runtime-lifecycle.module.js";
import { WorkspaceLockShutdownService } from "./lifecycle/workspace-lock-shutdown.service.js";
import { HttpServerModule } from "../transport/http/server-host.js";

@Module({
	imports: [
		// Configuration
		ConfigModule.forRoot({
			ignoreEnvFile: true,
			load: [getConfig],
		}),

		// Logger Module - wide events logging with tail sampling
		LoggerModule.forRoot({
			service: {
				name: "prismalens-api",
				version: resolveServiceVersion(),
				environment: process.env.NODE_ENV ?? "development",
			},
		}),

		// Event Emitter
		EventEmitterModule.forRoot(),

		// Core
		PrismaModule,
		AuthModule,
		SetupModule, // on-ramp status (oRPC)
		SettingsModule,
		PreviewsModule, // unfinished add-ons and their switches
		TelemetryModule,
		RuntimeLifecycleModule, // When PrismaLens last ran and the gaps since (#981, #979)

		// Infrastructure
		HttpServerModule,
		HealthModule,
		DispatchModule,
		LiveModule, // change hints for open browsers (walk f27)

		// Feature modules
		SchedulesModule, // Scheduled tasks (#979)
		WakesModule, // Wakes and the session lifecycle (#1024)
		RepositoriesModule, // Repository management
		ImagesModule, // The one image proxy (#1024 E)
		ThreadRunsModule, // AI thread (replaces AnalysisModule)
		TerminalModule, // host-only shells (#931)
		ThreadsModule, // project, service and no-subject threads (#1020)
		ThreadToolsModule, // finding, reading, awaiting and stopping threads
		ThreadTreeModule, // threads that start threads (#1024)
		ToolClientsModule, // apps outside PrismaLens a person connects; off
		BrowserModule, // the host browser an agent drives beside a thread (#1061)
		UsageModule, // the Usage view and keyboard remaps (#1101)
		PushModule, // phone push (#859)
		AttentionModule, // read state, away view, notifications (#1101)
		IntegrationsModule, // git host sign-ins and stored tokens
		OpenAPIModule, // OpenAPI spec and documentation
	],
	controllers: [AppController],
	providers: [
		WorkspaceLockShutdownService,
	],
})
export class AppModule {}
