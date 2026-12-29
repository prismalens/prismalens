// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { PrismaModule } from "../../store/prisma/prisma.module.js";
import { ThreadFilesController } from "./thread-files.controller.js";

@Module({
	imports: [PrismaModule],
	controllers: [ThreadFilesController],
})
export class ThreadFilesModule {}
