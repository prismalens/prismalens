// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { AlertMappingModule } from "../alert-mapping/alert-mapping.module.js";
import { AlertsModule } from "../alerts/alerts.module.js";
import { EventsModule } from "../events/events.module.js";
import { ServicesModule } from "../services/services.module.js";
import { WebhookSignatureGuard } from "./webhook-signature.guard.js";
import { WebhookTestController } from "./webhook-test.controller.js";
import { WebhooksController } from "./webhooks.controller.js";
import { WebhooksService } from "./webhooks.service.js";

@Module({
	imports: [
		ConfigModule,
		AlertsModule,
		EventsModule,
		AlertMappingModule,
		ServicesModule,
	],
	controllers: [WebhooksController, WebhookTestController],
	providers: [WebhooksService, WebhookSignatureGuard],
	exports: [WebhooksService],
})
export class WebhooksModule {}
