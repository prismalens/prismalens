// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { threadFolder } from "@prismalens/engine";
import { fail, type ToolOutcome } from "@prismalens/integrations/harness";
import type { CommandView } from "../gateway/tools/commands.js";
import type { ActExecutor } from "../thread-tree/pending-actions.service.js";
import type { ThreadCommandsService } from "./thread-commands.service.js";

/** A command bound to the folder it runs in, as the person approves it. */
export interface CommandArgs {
	command: string;
	reason: string;
	cwd: string;
	requestId: string;
}

export const NO_FOLDER = () =>
	fail(
		"disabled",
		"This thread has no folder on disk to run a command in.",
		"Run it yourself, or tell the user.",
	);

/** `pl_command_start` behind the approval gate: the level reads it as it reads any shell command. */
export function commandExecutor(commands: ThreadCommandsService): ActExecutor {
	return {
		byLevel: true,
		action: (args) => {
			const { command, cwd } = args as CommandArgs;
			return {
				action: { kind: "execute", title: command, rawInput: { command } },
				folder: threadFolder(cwd),
			};
		},
		check: async (caller, args) =>
			(await commands.folderOf(caller)) === (args as CommandArgs).cwd
				? null
				: NO_FOLDER(),
		already: async (_caller, _args, actionId) =>
			!!(await commands.startedBy(actionId)),
		run: async (caller, args, actionId): Promise<ToolOutcome> => {
			const { command, reason, cwd } = args as CommandArgs;
			const got = await commands.start(
				caller,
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
		describe: (args) => {
			const { command, reason, cwd } = args as CommandArgs;
			return {
				title: "Run a background command",
				detail: `${reason}\n\n${command}\n\nIn ${cwd}`,
			};
		},
		done: (_args, value) =>
			`the command is running; read it with pl_command_read, id ${(value as CommandView).id}.`,
	};
}
