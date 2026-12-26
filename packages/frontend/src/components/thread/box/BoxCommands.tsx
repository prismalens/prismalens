// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunningCommand } from "@prismalens/contracts";
import { SquareTerminal } from "lucide-react";
import { useState } from "react";
import { Text } from "@/components/kit/Text";
import { Loading } from "@/components/shared/State";
import { useNow } from "@/hooks/use-now";
import type { useThreadCommands } from "@/lib/api/hooks/use-scheduled-orpc";
import { lazyPart } from "@/lib/lazy";
import { ageWord } from "@/lib/thread-status";
import { BoxAct, BoxRow, BoxUnread } from "./BoxRow";
import type { useKeptRows } from "./turn-rows";

const Confirm = lazyPart(
	() => import("@/components/shared/Confirm").then((m) => m.Confirm),
	<Loading rows={2} />,
);

type Commands = ReturnType<typeof useThreadCommands>;

/** One row per command the agent left running past its turn, each with Stop. */
export function CommandRows({
	commands,
	kept,
}: {
	commands: Commands;
	kept: ReturnType<typeof useKeptRows<RunningCommand>>;
}) {
	const now = useNow(30_000) ?? Date.now();
	const { list, stop } = commands;
	if (list.isError && !list.data)
		return (
			<BoxUnread
				id="commands-unread"
				icon={SquareTerminal}
				what="Running commands"
				onRetry={() => void list.refetch()}
			/>
		);
	return kept.rows.map(({ row: c, here }) =>
		here ? (
			<CommandRow
				key={c.id}
				command={c}
				now={now}
				onStop={() => {
					kept.drop(c.id);
					return stop(c.id);
				}}
			/>
		) : (
			<BoxRow
				key={c.id}
				id="command"
				part="command"
				is="ended"
				icon={SquareTerminal}
				label={
					<span className="flex min-w-0 font-mono text-mono">
						<Text overflow="truncate" told>
							{c.command}
						</Text>
					</span>
				}
				value="Ended"
				hint={c.command}
				quiet
			/>
		),
	);
}

function CommandRow({
	command: c,
	now,
	onStop,
}: {
	command: RunningCommand;
	now: number;
	onStop: () => Promise<unknown>;
}) {
	const [asking, setAsking] = useState(false);
	return (
		<>
			<BoxRow
				id="command"
				part="command"
				is="running"
				icon={SquareTerminal}
				label={
					<span className="flex min-w-0 font-mono text-mono">
						<Text overflow="truncate" told>
							{c.command}
						</Text>
					</span>
				}
				value={ageWord(Date.parse(c.startedAt), now)}
				hint={c.command}
				meta={`Still running. ${c.reason}`}
				act={
					<BoxAct
						label="Stop"
						hint="Stop this command and everything it started"
						tone="danger"
						testId="details-command-stop"
						onSelect={() => setAsking(true)}
					/>
				}
			/>
			{asking && (
				<Confirm
					open={asking}
					onOpenChange={setAsking}
					title="Stop this command?"
					description={
						<>
							<code className="my-2 block max-h-24 overflow-y-auto font-mono text-mono wrap-anywhere text-text-1">
								{c.command}
							</code>
							It and everything it started end now. The thread stays as it is.
						</>
					}
					confirmLabel="Stop command"
					onConfirm={onStop}
				/>
			)}
		</>
	);
}
