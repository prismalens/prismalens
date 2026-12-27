// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { HarnessModule } from "../../core/harness/harness.module.js";
import { PrismaModule } from "../../core/prisma/prisma.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { InvestigationsModule } from "../investigations/investigations.module.js";
import { RepositoriesModule } from "../repositories/repositories.module.js";
import { ThreadTreeModule } from "../thread-tree/thread-tree.module.js";
import { ThreadsModule } from "../threads/threads.module.js";
import { UsageModule } from "../usage/usage.module.js";
import { InsideCallers } from "./inside-callers.service.js";
import { ProjectAdding } from "./project-adding.service.js";
import { ThreadCatalog } from "./thread-catalog.service.js";
import { ThreadFacts } from "./thread-facts.service.js";
import { ThreadListing } from "./thread-listing.service.js";
import { ThreadReading } from "./thread-reading.service.js";
import { ThreadStarting } from "./thread-starting.service.js";
import { ThreadStopping } from "./thread-stopping.service.js";
import { ThreadTools } from "./thread-tools.service.js";
import { ThreadWaits } from "./thread-waits.service.js";

/** Finding, reading, awaiting and stopping threads; DispatchModule is global. */
@Module({
	imports: [
		PrismaModule,
		GatewayModule,
		HarnessModule,
		InvestigationsModule,
		RepositoriesModule,
		ThreadsModule,
		ThreadTreeModule,
		UsageModule,
	],
	providers: [
		InsideCallers,
		ThreadFacts,
		ThreadCatalog,
		ThreadListing,
		ThreadReading,
		ThreadWaits,
		ThreadStarting,
		ThreadStopping,
		ProjectAdding,
		ThreadTools,
	],
	exports: [ThreadTools],
})
export class ThreadToolsModule {}
