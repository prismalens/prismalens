// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { sanitizeUntrustedLine } from "../../agents/engine/index.js";
import { type Failure, fail } from "../../integrations/harness/index.js";
import {
	NoSuchFolder,
	ProjectExists,
} from "../../projects/repositories/repositories.service.js";
import { shownFullName } from "../../projects/repositories/serialize-repository.js";
import { HttpError } from "../../shared/utils/http-error.js";

export const projectName = (project: Parameters<typeof shownFullName>[0]) =>
	sanitizeUntrustedLine(shownFullName(project));

/**
 * What an agent is told when a project can't be added; null for a fault of ours. `code` is what
 * a refusal of its source is called: an app is told `refused`, a thread `invalid_input`.
 */
export function projectFailure(
	error: unknown,
	code: "invalid_input" | "refused" = "invalid_input",
): Failure | null {
	if (error instanceof ProjectExists)
		return fail(
			code,
			`That is already the project "${projectName(error.project)}" (id ${error.project.id}).`,
			"Nothing to add: use that project.",
		);
	if (error instanceof NoSuchFolder)
		return fail(
			"not_found",
			`There is no folder at ${sanitizeUntrustedLine(error.folder)} on this computer.`,
			"Check the path, or ask the user for it, then call again with the full path of a folder that exists.",
		);
	if (error instanceof HttpError && error.status === 400)
		return fail(
			code,
			sanitizeUntrustedLine(error.message),
			"Check the folder path or git address and call again. For a private repository, the user signs in to the git host or adds its token in PrismaLens's Settings first.",
		);
	return null;
}
