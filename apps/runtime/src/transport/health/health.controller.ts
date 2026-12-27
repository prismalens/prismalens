// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import * as clock from "../../host/clock.js";
import {
	type TelemetryChoiceState,
	TelemetryService,
} from "../../host/telemetry/telemetry.service.js";
import { HttpError } from "../../shared/utils/http-error.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { type HttpFace, plain } from "../http/route.js";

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

@Injectable()
export class HealthController {
	static readonly http: HttpFace<HealthController> = {
		open: true,
		routes: {
			health: plain("GET", "/health", undefined, { root: true }),
			ready: plain("GET", "/health/ready", undefined, { root: true }),
			live: plain("GET", "/health/live", undefined, { root: true }),
		},
	};

	constructor(
		private readonly telemetry: TelemetryService,
		private readonly prisma: PrismaService,
	) {}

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

	/** Ready once the database answers a read of its migration ledger; 503 otherwise. */
	async ready(): Promise<{ ready: boolean }> {
		try {
			await this.prisma
				.$queryRaw`SELECT count(*) AS n FROM "_prisma_migrations"`;
		} catch {
			throw new HttpError(503, { ready: false });
		}
		return { ready: true };
	}

	live(): { live: boolean } {
		return { live: true };
	}
}
