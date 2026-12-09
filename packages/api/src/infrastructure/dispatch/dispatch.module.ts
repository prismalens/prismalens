// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { forwardRef, Global, Module } from "@nestjs/common";
import { HarnessModule } from "../../core/harness/harness.module.js";
import { PrismaModule } from "../../core/prisma/prisma.module.js";
import { RUNS_IN_FLIGHT } from "../../core/runs-in-flight.js";
import { ReportDeliveryModule } from "../../modules/delivery/report-delivery.module.js";
import { GatewayModule } from "../../modules/gateway/gateway.module.js";
import { IncidentsModule } from "../../modules/incidents/incidents.module.js";
import { IntegrationsModule } from "../../modules/integrations/integrations.module.js";
import { InvestigationsModule } from "../../modules/investigations/investigations.module.js";
import { RunWorkspacesModule } from "../../modules/run-workspaces/run-workspaces.module.js";
import { TimelineModule } from "../../modules/timeline/timeline.module.js";
import { DispatchService } from "./dispatch.service.js";
import { EventBusModule } from "./event-bus.module.js";

@Global()
@Module({
	imports: [
		EventBusModule,
		forwardRef(() => InvestigationsModule),
		forwardRef(() => IncidentsModule),
		TimelineModule,
		IntegrationsModule,
		ReportDeliveryModule,
		GatewayModule,
		HarnessModule,
		PrismaModule,
		RunWorkspacesModule,
	],
	providers: [
		DispatchService,
		{ provide: RUNS_IN_FLIGHT, useExisting: DispatchService },
	],
	exports: [DispatchService, RUNS_IN_FLIGHT],
})
export class DispatchModule {}
