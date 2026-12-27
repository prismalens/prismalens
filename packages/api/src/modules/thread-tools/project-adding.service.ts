// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { sanitizeUntrustedLine } from "@prismalens/engine";
import {
	type Failure,
	fail,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { isRemotePath } from "../../core/harness/remote-path.js";
import {
	ProjectExists,
	RepositoriesService,
	type Repository,
} from "../repositories/repositories.service.js";
import {
	AGENT_SHARE,
	ProposalsService,
} from "../thread-tree/proposals.service.js";
import type { ThreadCaller } from "./caller.js";
import { projectFailure, projectName } from "./project-failures.js";
import { said } from "./said.js";

export interface ProjectAddInput {
	source: string;
	/** From a run: shown on the card the user applies. */
	why?: string;
	/** From an app: a repeat adds nothing. */
	requestId?: string;
}

/** `pl_project_add`: a run asks the user by card; a connected app allowed all projects adds it. */
@Injectable()
export class ProjectAdding {
	constructor(
		private readonly repositories: RepositoriesService,
		private readonly proposals: ProposalsService,
	) {}

	add(caller: ThreadCaller, input: ProjectAddInput): Promise<ToolOutcome> {
		return caller.self
			? this.propose(caller.self, input)
			: this.addNow(caller, input);
	}

	private async propose(
		threadId: string,
		{ source, why = "" }: ProjectAddInput,
	): Promise<ToolOutcome> {
		const card = await this.proposals.propose(
			threadId,
			{ kind: "project_add", source },
			why,
		);
		if ("error" in card)
			return (
				card.failure ??
				fail(
					card.invalid ? "invalid_input" : "limit_reached",
					card.error,
					card.invalid
						? "Leave it out and tell the user."
						: "Wait for the user to apply or dismiss the open cards.",
				)
			);
		return said(
			"A card now asks the user to add it. Not added yet: it is added when they click Apply. You hear nothing more unless they tell you, so do not poll or ask again.",
		);
	}

	private async addNow(
		caller: ThreadCaller,
		{ source, requestId = "" }: ProjectAddInput,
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
					const failure: Failure | null = projectFailure(error);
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
