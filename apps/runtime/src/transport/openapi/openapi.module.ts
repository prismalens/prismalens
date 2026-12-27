// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { OpenAPIController } from "./openapi.controller.js";

@Module({
	controllers: [OpenAPIController],
})
export class OpenAPIModule {}
