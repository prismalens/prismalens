// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { IntegrationsModule } from "../../integrations/api/integrations.module.js";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import {
	HostRelayController,
	PairedHostsController,
} from "./paired-hosts.controller.js";
import { PairedHostsService } from "./paired-hosts.service.js";

@Module({
	imports: [PrismaModule, IntegrationsModule],
	controllers: [PairedHostsController, HostRelayController],
	providers: [PairedHostsService],
})
export class PairedHostsModule {}
