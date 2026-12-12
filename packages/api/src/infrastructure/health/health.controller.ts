// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, Get } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EnvironmentVariables } from "@prismalens/config";
import { Public } from "../../core/auth/public.decorator.js";
import * as clock from "../../core/clock.js";
import {
	type TelemetryChoiceState,
	TelemetryService,
} from "../../core/telemetry/telemetry.service.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";

interface HealthResponse {
	status: "ok" | "degraded" | "error";
	timestamp: string;
	version: string;
	services: {
		api: boolean;
	};
	/**
	 * Usage data: `unset` until the user chooses, so `pl up` says how to choose.
	 * Carries the state of a preference, no identifier and no install id.
	 */
	telemetry: TelemetryChoiceState;
}

@Public()
@Controller("health")
export class HealthController {
	constructor(
		readonly _configService: ConfigService<EnvironmentVariables>,
		private readonly telemetry: TelemetryService,
	) {}

	@Get()
	async health(): Promise<HealthResponse> {
		const telemetry = await this.telemetry
			.choiceState()
			.catch((): TelemetryChoiceState => "off");
		return {
			status: "ok",
			timestamp: clock.date().toISOString(),
			version: resolveServiceVersion(),
			services: {
				api: true,
			},
			telemetry,
		};
	}

	@Get("ready")
	ready(): { ready: boolean } {
		return { ready: true };
	}

	@Get("live")
	live(): { live: boolean } {
		return { live: true };
	}
}
