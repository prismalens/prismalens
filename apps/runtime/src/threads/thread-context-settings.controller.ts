// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { settingsContract } from "@prismalens/wire";
import type { Request } from "express";
import { requireOwner } from "../host/access/owner.js";
import { detectEditors } from "../projects/run-workspaces/editors.js";
import { implement } from "../shared/utils/implement.js";
import { PrismaService } from "../store/prisma/prisma.service.js";
import { contract, type HttpFace } from "../transport/http/route.js";
import { writes } from "../transport/http/throttle.js";
import {
	readThreadContextSettings,
	writeThreadContextSettings,
} from "./thread-context-settings.js";

/** Settings → "Show pull request status" and General → "Open files in" (#1024). */
@Injectable()
export class ThreadContextSettingsController {
	static readonly http: HttpFace<ThreadContextSettingsController> = {
		throttle: writes,
		routes: {
			editors: contract,
			threadContext: contract,
		},
	};

	constructor(private readonly prisma: PrismaService) {}

	editors() {
		return {
			list: implement(settingsContract.editors.list).handler(() => ({
				editors: detectEditors(),
			})),
		};
	}

	threadContext() {
		return {
			get: implement(settingsContract.threadContext.get).handler(() =>
				readThreadContextSettings(this.prisma),
			),
			// The editor setting names what the host launches, so only the owner changes it.
			update: implement(settingsContract.threadContext.update).handler(
				async ({ input, context }) => {
					requireOwner(
						context.request,
						"Only the owner can change these settings.",
					);
					return writeThreadContextSettings(this.prisma, input);
				},
			),
		};
	}
}
