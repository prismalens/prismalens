// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { runWorkspacesContract } from "@prismalens/wire";
import type { Request } from "express";
import { isOwner, requireOwner } from "../../host/access/owner.js";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { writes } from "../../transport/http/throttle.js";
import {
	RunWorkspaceNotFoundError,
	RunWorkspacesService,
} from "./run-workspaces.service.js";

/** Setup and teardown run shell commands on the host, so only the owner edits them. */
const RUN_WORKSPACES_OWNER_ONLY = "Only the owner can change run workspaces.";

function notFound<T>(work: () => T): T {
	try {
		return work();
	} catch (e) {
		if (e instanceof RunWorkspaceNotFoundError)
			throw new ORPCError("NOT_FOUND", { message: e.message });
		throw e;
	}
}

async function notFoundAsync<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (e) {
		if (e instanceof RunWorkspaceNotFoundError)
			throw new ORPCError("NOT_FOUND", { message: e.message });
		throw e;
	}
}

@Injectable()
export class RunWorkspacesController {
	static readonly http: HttpFace<RunWorkspacesController> = {
		throttle: writes,
		routes: { runWorkspaces: contract },
	};

	constructor(private readonly service: RunWorkspacesService) {}

	runWorkspaces() {
		return {
			clean: implement(runWorkspacesContract.clean).handler(({ context }) => {
				requireOwner(context.request, RUN_WORKSPACES_OWNER_ONLY);
				return this.service.clean("manual");
			}),
			orphans: implement(runWorkspacesContract.orphans).handler(
				({ context }) => {
					requireOwner(context.request, RUN_WORKSPACES_OWNER_ONLY);
					return this.service.clean("inspect");
				},
			),
			get: implement(runWorkspacesContract.get).handler(
				async ({ context }) => ({
					...(await this.service.getGlobal()),
					canEdit: isOwner(context.request),
				}),
			),
			update: implement(runWorkspacesContract.update).handler(
				async ({ input, context }) => {
					requireOwner(context.request, RUN_WORKSPACES_OWNER_ONLY);
					return { ...(await this.service.setGlobal(input)), canEdit: true };
				},
			),
			updateCopies: implement(runWorkspacesContract.updateCopies).handler(
				async ({ input, context }) => {
					requireOwner(context.request, RUN_WORKSPACES_OWNER_ONLY);
					return {
						...(await this.service.setCopies(input.location)),
						canEdit: true,
					};
				},
			),
			removals: implement(runWorkspacesContract.removals).handler(async () => ({
				removals: await this.service.removalHistory(),
			})),
			disk: implement(runWorkspacesContract.disk).handler(
				async ({ context }) => ({
					...(await this.service.disk()),
					canEdit: isOwner(context.request),
				}),
			),
			listForRun: implement(runWorkspacesContract.listForRun).handler(
				async ({ input, context }) => ({
					workspaces: await this.service.listForRun(input.runId),
					canEdit: isOwner(context.request),
				}),
			),
			remove: implement(runWorkspacesContract.remove).handler(
				async ({ input, context }) => {
					requireOwner(context.request, RUN_WORKSPACES_OWNER_ONLY);
					return notFoundAsync(() =>
						this.service.remove(input.runId, input.dir),
					);
				},
			),
			open: implement(runWorkspacesContract.open).handler(
				({ input, context }) => {
					requireOwner(context.request, RUN_WORKSPACES_OWNER_ONLY);
					return notFound(() => this.service.open(input.runId, input.dir));
				},
			),
			openInEditor: implement(runWorkspacesContract.openInEditor).handler(
				async ({ input, context }) => {
					requireOwner(context.request, RUN_WORKSPACES_OWNER_ONLY);
					return notFoundAsync(() => this.service.openInEditor(input));
				},
			),
		};
	}
}
