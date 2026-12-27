// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type DynamicModule, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD, REQUEST } from "@nestjs/core";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { ServeStaticModule } from "@nestjs/serve-static";
import { ThrottlerModule } from "@nestjs/throttler";
// oRPC imports
import { ORPCError, ORPCModule, onError } from "@orpc/nest";
import { experimental_RethrowHandlerPlugin as RethrowHandlerPlugin } from "@orpc/server/plugins";
import type { Request } from "express";
import { getConfig } from "../host/config/index.js";
import { LoggerModule } from "../host/logger/integrations/nestjs/index.js";
import { AppController } from "./app.controller.js";

/**
 * Where the built SPA lives. `pl up` sets PRISMALENS_STATIC_DIR explicitly; the
 * fallback is the packaged layout, `public/` at the package root, reached from
 * the compiled `dist/src/bootstrap/app.module.js`.
 */
function staticRoot(): string {
	if (process.env.PRISMALENS_STATIC_DIR)
		return process.env.PRISMALENS_STATIC_DIR;
	return resolve(
		dirname(fileURLToPath(import.meta.url)),
		"..",
		"..",
		"..",
		"public",
	);
}

function staticModule(): DynamicModule[] {
	const rootPath = staticRoot();
	if (!existsSync(rootPath)) return [];
	return [
		ServeStaticModule.forRoot({
			rootPath,
			exclude: ["/api", "/api/*path", "/orpc/*path", "/health"],
			// Bundle files are named by their hash: a revisit on a slow link asks for none of them.
			serveStaticOptions: {
				setHeaders: (res, path) => {
					if (/[\\/]assets[\\/]/.test(path))
						res.setHeader(
							"Cache-Control",
							"public, max-age=31536000, immutable",
						);
				},
			},
		}),
	];
}

// Extend oRPC global context for type safety
declare module "@orpc/nest" {
	interface ORPCGlobalContext {
		request: Request;
	}
}

import { UsageModule } from "../agents/usage/usage.module.js";
import { SchedulesModule } from "../automation/schedules/schedules.module.js";
import { WakesModule } from "../automation/wakes/wakes.module.js";
import { AuthGuard, AuthModule } from "../host/access/index.js";
import { BrowserModule } from "../host/browser/browser.module.js";
// Core modules
import { PairedHostsModule } from "../host/paired-hosts/paired-hosts.module.js";
import { PreviewsModule } from "../host/previews/previews.module.js";
import { PushModule } from "../host/push/push.module.js";
import { SettingsModule } from "../host/settings/settings.module.js";
import { SetupModule } from "../host/setup/setup.module.js";
import { TelemetryModule } from "../host/telemetry/telemetry.module.js";
import { IntegrationsModule } from "../integrations/api/integrations.module.js";
import { RepositoriesModule } from "../projects/repositories/repositories.module.js";
import { logOrpcError } from "../shared/utils/orpc-errors.js";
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

		// oRPC Module - provides end-to-end type safety
		ORPCModule.forRootAsync({
			useFactory: (request: Request) => ({
				interceptors: [onError(logOrpcError)],
				context: { request }, // Make request available in handlers
				plugins: [
					new RethrowHandlerPlugin({
						filter: (error) => {
							// Rethrow non-oRPC errors to NestJS exception filters
							return !(error instanceof ORPCError);
						},
					}),
				],
			}),
			inject: [REQUEST],
		}),

		// Rate limiting
		ThrottlerModule.forRoot({
			throttlers: [
				{
					name: "short",
					ttl: 1000,
					limit: 10,
				},
				{
					name: "medium",
					ttl: 60000,
					limit: 60,
				},
			],
		}),

		// Core
		PrismaModule,
		AuthModule,
		SetupModule, // on-ramp status (oRPC)
		SettingsModule,
		PreviewsModule, // unfinished add-ons and their switches
		PairedHostsModule, // other computers, relayed under /api/hosts/{id}
		TelemetryModule,
		RuntimeLifecycleModule, // When PrismaLens last ran and the gaps since (#981, #979)

		// Infrastructure
		HealthModule,
		DispatchModule,
		LiveModule, // change hints for open browsers (walk f27)

		// Single-origin SPA serving (issue #237). `pl up` runs ONE process on ONE
		// port, so the API also serves the built frontend — there is no Caddy and
		// no TanStack Start server in that shape. Registered only when the static
		// build is actually present, so the repo dev stack (frontend on :3000 with
		// its own Vite server) is unaffected.
		...staticModule(),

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
		{ provide: APP_GUARD, useClass: AuthGuard },
		WorkspaceLockShutdownService,
	],
})
export class AppModule {}
