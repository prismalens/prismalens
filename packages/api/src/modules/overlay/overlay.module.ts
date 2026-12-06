// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { OverlayService } from "./overlay.service.js";

@Module({
	providers: [OverlayService],
	exports: [OverlayService],
})
export class OverlayModule {}
