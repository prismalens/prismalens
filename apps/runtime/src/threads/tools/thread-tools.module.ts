// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { HarnessModule } from "../../agents/harness/harness.module.js";
import { UsageModule } from "../../agents/usage/usage.module.js";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { GatewayModule } from "../../transport/gateway/gateway.module.js";
import { ThreadRunsModule } from "../runs/thread-runs.module.js";
import { ThreadsModule } from "../threads.module.js";
import { ThreadTreeModule } from "../tree/thread-tree.module.js";
import { InsideCallers } from "./inside-callers.service.js";
import { ThreadBatching } from "./thread-batching.service.js";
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
		ThreadRunsModule,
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
		ThreadBatching,
		ThreadTools,
	],
	exports: [ThreadTools],
})
export class ThreadToolsModule {}
