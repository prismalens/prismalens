// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { HarnessModule } from "../../core/harness/harness.module.js";
import { PrismaModule } from "../../core/prisma/prisma.module.js";
import { ThreadCommandsService } from "./thread-commands.service.js";

/** Commands that outlive the turn that started them (#1334 C6). */
@Module({
	imports: [PrismaModule, HarnessModule],
	providers: [ThreadCommandsService],
	exports: [ThreadCommandsService],
})
export class CommandsModule {}
