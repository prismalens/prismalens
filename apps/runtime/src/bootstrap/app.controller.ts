// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { resolveServiceVersion } from "../shared/utils/service-version.js";
import { type HttpFace, plain } from "../transport/http/route.js";

@Injectable()
export class AppController {
	static readonly http: HttpFace<AppController> = {
		open: true,
		routes: { root: plain("GET", "/") },
	};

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
