// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ACCESS_LEVELS,
	type AccessLevel,
	type HarnessId,
} from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	ACCESS_LEVEL_LINE,
	type HarnessStatus,
} from "@prismalens/contracts";
import { useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import {
	defaultAccessOf,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { settingOf } from "@/components/kit/registry";
import { Confirm } from "@/components/shared/Confirm";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import {
	agentNote,
	asksLine,
	inForceLine,
	levelsOffered,
	permissionLine,
} from "@/lib/access-levels";
import { useUpdateHarnessSettings } from "@/lib/api/hooks";
import { AxisSelect, LEVEL_OPTIONS } from "./HarnessSettings";

/** The one level whose risk the row states and a second confirm guards. */
const DANGEROUS = "full-access" satisfies AccessLevel;
const FULL_ACCESS_RISK =
	"Risk: nothing asks first; the agent can delete files, push and run any command as you.";

/** Settings → Permissions (#1101 cat 18): the ladder and each agent's default. */
export function PermissionsSettings() {
	const { harnesses } = useAgentChoice();
	const listed = harnesses.filter((h) => h.runnable);
	return (
		<div data-testid="permissions-settings">
			<SettingGroup
				title={settingOf("permissions.permissionLevels").label}
				description={settingOf("permissions.permissionLevels").sentence}
				testId={settingOf("permissions.permissionLevels").anchor}
			>
				<Pool>
					{ACCESS_LEVELS.map((level) => (
						<SettingRow
							key={level}
							label={ACCESS_LEVEL_LABEL[level]}
							description={
								<>
									{ACCESS_LEVEL_LINE[level]}
									{level === DANGEROUS && (
										<span className="block text-warn">{FULL_ACCESS_RISK}</span>
									)}
								</>
							}
							wholeDescription
							testId={`permissions-level-${level}`}
						/>
					))}
				</Pool>
			</SettingGroup>

			<SettingGroup
				title={settingOf("permissions.defaultPermissionPerAgent").label}
				description={
					settingOf("permissions.defaultPermissionPerAgent").sentence
				}
				testId={settingOf("permissions.defaultPermissionPerAgent").anchor}
			>
				{listed.length === 0 ? (
					<p className="text-body text-text-2">No agent can run.</p>
				) : (
					<Pool>
						{listed.map((h) => (
							<AgentLevelRow key={h.id} harness={h} />
						))}
					</Pool>
				)}
			</SettingGroup>
		</div>
	);
}

/** One agent's default level; Full access states its risk and asks again before it saves. */
function AgentLevelRow({ harness }: { harness: HarnessStatus }) {
	const { axes } = useAgentChoice();
	const update = useUpdateHarnessSettings();
	const give = useUpdateHarnessSettings("The confirm dialog shows it");
	const [asking, setAsking] = useState(false);
	/** What the confirm saves: Full access itself, or null for a Reset that comes back to it. */
	const [toSave, setToSave] = useState<typeof DANGEROUS | null>(DANGEROUS);
	const ask = (next: typeof DANGEROUS | null) => {
		setToSave(next);
		setAsking(true);
	};
	const id = harness.id as HarnessId;
	const set = axes.accessLevels[id];
	const value = set ?? defaultAccessOf(harness, axes).level.level;
	const inherited = defaultAccessOf(harness, { accessLevels: {} }).level.level;
	const note = agentNote(harness);
	const held = inForceLine(harness, value);
	const asks = asksLine(harness, value);
	const offered = levelsOffered(harness);
	return (
		<SettingRow
			label={
				<span className="flex items-center gap-2 pb-1">
					<AgentMark id={harness.id} size="title" />
					{harness.label}
				</span>
			}
			description={
				<>
					{permissionLine(harness, set, axes.unread)}
					{value === DANGEROUS && (
						<span className="block text-warn">{FULL_ACCESS_RISK}</span>
					)}
					{note && <span className="block text-text-3">{note}</span>}
					{held && (
						<span
							className="block text-text-3"
							data-testid={`permissions-held-${harness.id}`}
						>
							{held}
						</span>
					)}
					{asks && <span className="block text-text-3">{asks}</span>}
				</>
			}
			wholeDescription
			testId={`permissions-agent-${harness.id}`}
			changed={!!set}
			onReset={() =>
				inherited === DANGEROUS && value !== DANGEROUS
					? ask(null)
					: update.mutate({ accessLevels: { [id]: null } })
			}
		>
			<AxisSelect
				value={value}
				// The stored level stays listed while the agent lacks it, so the row still shows it.
				options={LEVEL_OPTIONS.filter(
					(o) => offered.includes(o.value) || o.value === value,
				)}
				label={`Permission for ${harness.label}`}
				testId={`permissions-agent-${harness.id}`}
				onChange={(v) =>
					v === DANGEROUS
						? ask(DANGEROUS)
						: update.mutate({ accessLevels: { [id]: v } })
				}
			/>
			<Confirm
				open={asking}
				onOpenChange={setAsking}
				title={`Give ${harness.label} full access?`}
				description="Every ask is approved without you. The agent can delete files, push and run any command your user can."
				confirmLabel="Give full access"
				onConfirm={() => give.mutateAsync({ accessLevels: { [id]: toSave } })}
				testId="permissions-full-access-confirm"
			/>
		</SettingRow>
	);
}
