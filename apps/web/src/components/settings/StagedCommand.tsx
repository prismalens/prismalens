// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { runnableCommand } from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useContext } from "react";
import { RunInTerminalSent } from "@/components/terminal/RunInTerminal";
import { Button } from "@/components/ui/button";
import { CommandChip } from "@/components/ui/command-chip";
import { harnessKeys } from "@/lib/api/hooks";
import { hostOf } from "@/lib/host/session";
import { ownError } from "@/lib/save-errors";
import { terminalStore, useTerminalState } from "@/lib/terminal/store";
import { useTerminalAvailability } from "@/lib/terminal/use-terminal-availability";
import { cn } from "@/lib/utils";

/** Each agent checked again once its staged command's tab ends (#1171, #1180). */
export function useRecheck(ids: readonly string[], agentInstance?: string) {
	return recheckWith(useQueryClient(), ids, agentInstance);
}

/** `agentInstance`: the isolated instance the command ran in; absent, each agent's own login. */
export function recheckWith(
	queryClient: QueryClient,
	ids: readonly string[],
	agentInstance?: string,
) {
	return () =>
		// One failed check still leaves the others' new status to show.
		void Promise.allSettled(
			ids.map((id) =>
				ownError(
					"Quiet: the agent's row shows its last check",
					hostOf(queryClient).client.settings.harnesses.checkHarness({
						id: id as HarnessId,
						...(agentInstance ? { agentInstance } : {}),
					}),
				),
			),
		)
			.then(() =>
				queryClient.invalidateQueries({ queryKey: harnessKeys.status() }),
			)
			.catch(() => {});
}

/** Whether a line can be staged here: a terminal panel, the host's terminal, and a line it runs. */
export function useCanStage(line: string): boolean {
	const hasPanel = useTerminalState((s) => s.hosts > 0);
	const availability = useTerminalAvailability();
	return hasPanel && !!availability?.available && !!runnableCommand(line);
}

/**
 * The agent's own command, staged in a new terminal tab; the user's Enter runs it, and
 * the tab's end checks `agents` again. Without a terminal it is a command to copy.
 */
export function StagedCommand({
	agents,
	onEnd,
	onStage,
	accessibleLabel,
	agentInstance,
	command,
	label,
	testId,
	copyTestId = `${testId}-copy`,
	copyToo = false,
	className,
}: {
	agents: readonly string[];
	onEnd?: () => void;
	onStage?: () => void;
	accessibleLabel?: string;
	/** The isolated instance the command runs in; its own check follows (#1398). */
	agentInstance?: string;
	command: string;
	label: string;
	testId: string;
	copyTestId?: string;
	/** Also offer the command to copy beside the button. */
	copyToo?: boolean;
	className?: string;
}) {
	const sent = useContext(RunInTerminalSent);
	const recheck = useRecheck(agents, agentInstance);
	const line = `${command}; exit`;
	const canStage = useCanStage(line);
	// Beside the button the chip only copies: its own run would skip the recheck.
	const chip = (
		<CommandChip
			command={command}
			path={canStage}
			className={cn("relative z-10", className)}
			testId={copyTestId}
		/>
	);
	if (!canStage) return chip;
	return (
		<>
			<Button
				type="button"
				aria-label={accessibleLabel}
				variant="secondary"
				size="sm"
				className={cn("relative z-10", className)}
				onClick={() => {
					terminalStore.stage(line, { fresh: true, onEnd: onEnd ?? recheck });
					sent?.();
					onStage?.();
				}}
				data-testid={testId}
			>
				{label}
			</Button>
			{copyToo && chip}
		</>
	);
}
