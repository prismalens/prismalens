// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { projectImportContract } from "@prismalens/wire";
import { isHostOwner, requireHostOwner } from "../../../host/access/host.js";
import { implement } from "../../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../../transport/http/route.js";
import { ProjectImportService } from "./project-import.service.js";
import { ScanBusy } from "./scan.js";

/**
 * First-run import from the agents' history (#1239). Scan, commit and the card's setting
 * answer only the host's own session: a paired device, even with `--operator`, gets HOST_ONLY.
 */
@Injectable()
export class ProjectImportController {
	static readonly http: HttpFace<ProjectImportController> = {
		routes: { projectImportRoutes: contract },
	};

	constructor(private readonly projectImport: ProjectImportService) {}

	projectImportRoutes() {
		return {
			// POST /projects/import/available - Whether this client may import from its agents' history
			importAvailable: implement(projectImportContract.importAvailable).handler(
				async ({ context }) => {
					const available = isHostOwner(context.request);
					return {
						available,
						dismissed: available ? await this.projectImport.dismissed() : true,
						agents: available ? this.projectImport.agents() : [],
					};
				},
			),

			// POST /projects/import/dismiss - Put the first-run import card away, or bring it back
			dismissImport: implement(projectImportContract.dismissImport).handler(
				async ({ input, context }) => {
					requireHostOwner(context.request);
					await this.projectImport.setDismissed(input.dismissed);
					return {
						available: true,
						dismissed: input.dismissed,
						agents: this.projectImport.agents(),
					};
				},
			),

			// POST /projects/import/scan - Read the agents' local history for project folders
			scanImport: implement(projectImportContract.scanImport).handler(
				async ({ context }) => {
					requireHostOwner(context.request);
					try {
						return await this.projectImport.scan();
					} catch (err) {
						if (err instanceof ScanBusy)
							throw new ORPCError("CONFLICT", { message: "BUSY" });
						throw err;
					}
				},
			),

			// POST /projects/import/commit - Add the chosen folders as projects
			commitImport: implement(projectImportContract.commitImport).handler(
				async ({ input, context }) => {
					requireHostOwner(context.request);
					return this.projectImport.commit(input.paths);
				},
			),
		};
	}
}
