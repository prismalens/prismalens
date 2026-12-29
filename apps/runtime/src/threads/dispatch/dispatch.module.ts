// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { forwardRef, Global, Module } from "@nestjs/common";
import { HarnessModule } from "../../agents/harness/harness.module.js";
import { RUNS_IN_FLIGHT } from "../../host/runs-in-flight.js";
import { IntegrationsModule } from "../../integrations/api/integrations.module.js";
import { RunWorkspacesModule } from "../../projects/run-workspaces/run-workspaces.module.js";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { GatewayModule } from "../../transport/gateway/gateway.module.js";
import { ThreadQueue } from "../queue/thread-queue.js";
import { ThreadRunsModule } from "../runs/thread-runs.module.js";
import { DispatchService } from "./dispatch.service.js";
import { EventBusModule } from "./event-bus.module.js";

@Global()
@Module({
	imports: [
		EventBusModule,
		forwardRef(() => ThreadRunsModule),
		IntegrationsModule,
		GatewayModule,
		HarnessModule,
		PrismaModule,
		RunWorkspacesModule,
	],
	providers: [
		DispatchService,
		ThreadQueue,
		{ provide: RUNS_IN_FLIGHT, useExisting: DispatchService },
	],
	exports: [DispatchService, ThreadQueue, RUNS_IN_FLIGHT],
})
export class DispatchModule {}
