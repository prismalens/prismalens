// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { fail } from "../../integrations/harness/index.js";
import type { CommandsData } from "../../transport/gateway/tools/commands.js";
import type { ThreadCommandsService } from "./thread-commands.service.js";

const NO_FOLDER = () =>
	fail(
		"disabled",
		"This thread has no folder on disk to run a command in.",
		"Run it yourself, or tell the user.",
	);

const NO_COMMAND = () =>
	fail(
		"not_found",
		"This thread started no command with that id.",
		"List them with pl_command_read.",
	);

/** What the `pl_command_*` tools answer. */
export function commandsData(commands: ThreadCommandsService): CommandsData {
	return {
		folder: async (runId) => (await commands.folderOf(runId)) ?? NO_FOLDER(),
		start: async (runId, { command, reason, requestId }, approvedIn) => {
			// The same call again, from the agent or from an approval run twice, finds the first command.
			const actionId = `${runId}:${requestId}`;
			const seen = await commands.startedBy(actionId);
			if (seen && seen.command !== command)
				return fail(
					"request_id_conflict",
					`requestId "${requestId}" was already used for another call.`,
					"Use a new requestId for a new call.",
				);
			if (seen) return { value: seen };
			const cwd = await commands.folderOf(runId);
			if (!cwd || (approvedIn && approvedIn !== cwd)) return NO_FOLDER();
			const got = await commands.start(
				runId,
				{ command, reason, cwd },
				actionId,
			);
			return got.state === "failed"
				? fail(
						"internal",
						`The command did not start: ${got.error}`,
						"Run it yourself, or tell the user.",
					)
				: { value: got };
		},
		read: async (runId, id) => {
			const found = await commands.read(runId, id);
			if (id && !found.length) return NO_COMMAND();
			return { value: id ? found[0] : { commands: found } };
		},
		stop: async (runId, id) => {
			const stopped = await commands.stop([runId], id);
			const [now] = await commands.read(runId, id);
			if (!now) return NO_COMMAND();
			if (now.state === "running")
				return fail(
					"internal",
					"Some of what the command started is still running.",
					"Try once more, then tell the user.",
				);
			return { value: { stopped: stopped > 0, command: now } };
		},
	};
}
