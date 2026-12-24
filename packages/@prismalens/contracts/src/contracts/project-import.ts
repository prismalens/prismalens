// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	ProjectImportAvailabilitySchema,
	ProjectImportCommitSchema,
	ProjectImportDismissSchema,
	ProjectImportResultSchema,
	ProjectImportScanSchema,
} from "../schemas/index.js";
/** Importing projects from the coding agents' local history (#1239): host owner only. */
import { HOST_BROWSER_ONLY, oc } from "./access.js";

export const projectImportContract = {
	/**
	 * Whether this client may import projects from its agents' history (the host's own session), and whether the first-run card was put away (#1239).
	 * POST /projects/import/available
	 */
	importAvailable: oc
		.route({
			method: "POST",
			path: "/projects/import/available",
			summary: "Whether you can import projects from your agents here",
			tags: ["projects"],
		})
		.meta({ access: "view" })
		.input(z.object({}))
		.output(ProjectImportAvailabilitySchema),

	/**
	 * Put the first-run import card away, or bring it back. Host owner only (#1239).
	 * POST /projects/import/dismiss
	 */
	dismissImport: oc
		.route({
			method: "POST",
			path: "/projects/import/dismiss",
			summary: "Hide or show the first-run project import card",
			tags: ["projects"],
		})
		.meta(HOST_BROWSER_ONLY)
		.input(ProjectImportDismissSchema)
		.output(ProjectImportAvailabilitySchema),

	/**
	 * Read the coding agents' local history for the folders the user works in. Host owner only; nothing leaves the machine (#1239).
	 * POST /projects/import/scan
	 */
	scanImport: oc
		.route({
			method: "POST",
			path: "/projects/import/scan",
			summary: "Find projects in your coding agents' history on this computer",
			tags: ["projects"],
		})
		.meta(HOST_BROWSER_ONLY)
		.input(z.object({}))
		.output(ProjectImportScanSchema),

	/**
	 * Add the chosen folders as projects, each exactly as Add project would. Host owner only (#1239).
	 * POST /projects/import/commit
	 */
	commitImport: oc
		.route({
			method: "POST",
			path: "/projects/import/commit",
			summary: "Add the chosen folders as projects",
			tags: ["projects"],
		})
		.meta(HOST_BROWSER_ONLY)
		.input(ProjectImportCommitSchema)
		.output(ProjectImportResultSchema),
};
