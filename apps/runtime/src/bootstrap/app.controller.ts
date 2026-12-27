// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Public } from "../host/access/public.decorator.js";
import { EnvironmentVariables } from "../host/config/index.js";
import { resolveServiceVersion } from "../shared/utils/service-version.js";
import { Plain } from "../transport/http/route.js";

@Public()
@Injectable()
export class AppController {
	constructor(readonly _configService: ConfigService<EnvironmentVariables>) {}

	@Plain("GET", "/")
	root(): {
		name: string;
		version: string;
		docs: string;
	} {
		return {
			name: "PrismaLens API",
			version: resolveServiceVersion(),
			docs: "/api",
		};
	}
}
