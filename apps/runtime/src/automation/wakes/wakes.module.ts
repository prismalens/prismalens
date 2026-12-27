// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { forwardRef, Global, Module } from "@nestjs/common";
import { HarnessModule } from "../../agents/harness/harness.module.js";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { ThreadRunsModule } from "../../threads/runs/thread-runs.module.js";
import { InboxService } from "./inbox.service.js";
import { SessionLifecycleService } from "./session-lifecycle.service.js";
import { WakesService } from "./wakes.service.js";

/** Wakes and the session lifecycle (#1024); global because schedules and threads reach it. */
@Global()
@Module({
	imports: [PrismaModule, HarnessModule, forwardRef(() => ThreadRunsModule)],
	providers: [WakesService, SessionLifecycleService, InboxService],
	exports: [WakesService, SessionLifecycleService, InboxService],
})
export class WakesModule {}
