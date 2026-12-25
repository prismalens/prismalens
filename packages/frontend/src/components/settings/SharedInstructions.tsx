// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The person's own text for the agents they pick (#1180 §3.3), on the Agents page. */
import type { SharedSet } from "@prismalens/contracts";
import { useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { settingOf } from "@/components/kit/registry";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useHarnesses } from "@/lib/api/hooks";
import {
	useSharedSet,
	useUpdateSharedSet,
} from "@/lib/api/hooks/use-agent-setup-orpc";
import { errorText } from "./AgentDetail";
import { type AgentChoice, installedAgents } from "./tool-text";

export function SharedInstructionsView({
	set,
	agents,
	saving,
	saveError,
	onSave,
	onAgents,
}: {
	set: SharedSet;
	agents: readonly AgentChoice[];
	saving: boolean;
	saveError?: unknown;
	/** Settles once the save does; the draft is kept until it succeeds. */
	onSave: (text: string) => Promise<unknown>;
	onAgents: (ids: string[]) => void;
}) {
	const s = settingOf("agent.sharedInstructions");
	const [draft, setDraft] = useState<string | null>(null);
	const text = draft ?? set.instructions;
	return (
		<SettingGroup title={s.label} description={s.sentence} testId={s.anchor}>
			{set.unreadable && (
				<p role="status" className="pt-2.5 text-meta text-text-2">
					<span className="text-warn">
						This version can't read your saved tools.
					</span>{" "}
					These can't be changed until it can.
				</p>
			)}
			<div className="flex flex-col items-end gap-2 pt-2.5 pb-1">
				<Textarea
					readOnly={set.unreadable}
					value={text}
					onChange={(e) => setDraft(e.target.value)}
					maxLength={32768}
					aria-label={s.label}
					data-testid="shared-instructions-input"
				/>
				<Button
					variant="secondary"
					size="sm"
					disabled={
						set.unreadable ||
						draft === null ||
						draft === set.instructions ||
						saving
					}
					onClick={() => {
						const sent = text;
						void onSave(sent).then(
							() => setDraft((d) => (d === sent ? null : d)),
							() => undefined,
						);
					}}
					data-testid="shared-instructions-save"
				>
					Save
				</Button>
				{!!saveError && (
					<p
						role="alert"
						className="text-meta text-danger"
						data-testid="shared-instructions-error"
					>
						{errorText(saveError)}
					</p>
				)}
			</div>
			<Pool>
				{agents.map((a) => (
					<Row
						key={a.id}
						near
						testId={`shared-instructions-agent-${a.id}`}
						lead={<AgentMark id={a.id} className="size-4" />}
						label={a.label}
						trailing={
							<Switch
								checked={set.instructionsFor.includes(a.id)}
								disabled={set.unreadable}
								aria-label={`${s.label} for ${a.label}`}
								onCheckedChange={(on) =>
									onAgents(
										on
											? [...set.instructionsFor, a.id]
											: set.instructionsFor.filter((id) => id !== a.id),
									)
								}
							/>
						}
					/>
				))}
			</Pool>
		</SettingGroup>
	);
}

export function SharedInstructions() {
	const set = useSharedSet();
	const harnesses = useHarnesses().data?.harnesses ?? [];
	const update = useUpdateSharedSet("The line under the instructions");
	if (set.isError)
		return (
			<Problem
				text="Could not read your shared instructions"
				onRetry={() => void set.refetch()}
			/>
		);
	if (!set.data) return <Loading rows={3} />;
	return (
		<SharedInstructionsView
			set={{
				...set.data,
				// Until a change is saved the switches show it, so a second one builds on it.
				instructionsFor:
					(update.isPending && update.variables?.instructionsFor) ||
					set.data.instructionsFor,
			}}
			agents={installedAgents(harnesses)}
			saving={update.isPending}
			saveError={update.error}
			onSave={(instructions) => update.mutateAsync({ instructions })}
			onAgents={(instructionsFor) => update.mutate({ instructionsFor })}
		/>
	);
}
