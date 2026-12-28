// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { sanitizeUntrustedLine } from "../../agents/engine/index.js";
import { isRemotePath } from "../../agents/harness/remote-path.js";
import { fail, type ToolOutcome } from "../../integrations/harness/index.js";
import {
	ProjectExists,
	type RepositoriesService,
	type Repository,
} from "../../projects/repositories/repositories.service.js";
import { projectFailure, projectName } from "../tree/project-failures.js";
import { AGENT_SHARE } from "../tree/proposals.service.js";
import type { ThreadCaller } from "./caller.js";
import { said } from "./said.js";

/** `pl_project_add` for a connected app allowed all projects: it adds at once, with no card. */
export class ProjectAdding {
	constructor(private readonly repositories: RepositoriesService) {}

	async add(
		caller: ThreadCaller,
		{ source, requestId }: { source: string; requestId: string },
	): Promise<ToolOutcome> {
		const refused = await caller.check("add_project", null);
		if (refused) return refused;
		// The same rule as a run's card: the user never chose an agent's share.
		if (isRemotePath(source))
			return fail("invalid_input", AGENT_SHARE, "Tell the user.");
		return caller.once(
			{
				tool: "pl_project_add",
				requestId,
				args: { source },
				action: "add_project",
			},
			async (bind, bound) => {
				try {
					// Checked first, so a refusal is not kept as this request's answer.
					if (bound === null)
						await this.repositories.addNewSource({ source }, { write: false });
					const stopped = await caller.check("add_project", null);
					if (stopped) return stopped;
					await bind(source);
					const { repository, syncError } =
						await this.repositories.addNewSource({ source });
					return added(repository as Repository, syncError);
				} catch (error) {
					// Cut off after it was added: what is left is to say so.
					if (bound !== null && error instanceof ProjectExists)
						return added(error.project, error.project.syncError);
					const failure = projectFailure(error, "refused");
					if (failure) return failure;
					throw error;
				}
			},
		);
	}
}

const added = (project: Repository, syncError: string | null) =>
	said(
		[
			`Added the project "${projectName(project)}" (id ${project.id}).`,
			syncError
				? `Git can't read it yet: ${sanitizeUntrustedLine(syncError)} Tell the user to check it on the project's page before a thread starts there.`
				: "Start a thread in it with pl_thread_start and this id as `project`.",
		].join(" "),
	);
