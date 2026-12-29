// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { Public } from "../host/access/public.decorator.js";
import { resolveServiceVersion } from "../shared/utils/service-version.js";
import { Plain } from "../transport/http/route.js";

@Public()
@Injectable()
export class AppController {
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
