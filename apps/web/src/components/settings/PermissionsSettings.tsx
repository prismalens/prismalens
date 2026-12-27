// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ACCESS_LEVEL_LABEL,
	ACCESS_LEVEL_LINE,
	type HarnessStatus,
} from "@prismalens/wire";
import {
	ACCESS_LEVELS,
	type AccessLevel,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import {
	defaultAccessOf,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { ActionButton } from "@/components/kit/ActionButton";
import { settingOf } from "@/components/kit/registry";
import { Confirm } from "@/components/shared/Confirm";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Loading, Problem } from "@/components/shared/State";
import {
	agentNote,
	asksLine,
	inForceLine,
	levelsOffered,
	permissionLine,
} from "@/lib/access-levels";
import { useUpdateHarnessSettings } from "@/lib/api/hooks";
import {
	useAllowances,
	useRemoveAllowance,
	useSetAllowanceEverywhere,
} from "@/lib/api/hooks/use-allowances-orpc";
import { allowanceAnchor, allowanceLine } from "@/lib/ask-lines";
import { AxisSelect, LEVEL_OPTIONS } from "./HarnessSettings";

/** The one level whose risk the row states and a second confirm guards. */
const DANGEROUS: AccessLevel = "full-access";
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
			<AlwaysAllowed />
		</div>
	);
}

/** What Always allow holds, each with a way to take it back. */
function AlwaysAllowed() {
	const allowed = useAllowances();
	const remove = useRemoveAllowance();
	const place = useSetAllowanceEverywhere();
	const setting = settingOf("permissions.alwaysAllowed");
	return (
		<SettingGroup
			title={setting.label}
			description={setting.sentence}
			testId={setting.anchor}
		>
			{allowed.isError ? (
				<Problem
					text="Couldn’t read the list."
					onRetry={() => void allowed.refetch()}
				/>
			) : !allowed.data ? (
				<Loading />
			) : allowed.data.length === 0 ? (
				<p className="text-body text-text-2">Nothing yet</p>
			) : (
				<Pool>
					{allowed.data.map((a) => (
						<SettingRow
							key={a.id}
							label={
								a.kind === "exact" ? (
									<code className="font-mono text-mono [overflow-wrap:break-word]">
										{a.label}
									</code>
								) : (
									allowanceLine(a)
								)
							}
							testId="permissions-always-row"
							anchor={allowanceAnchor(a.id)}
						>
							<AxisSelect
								value={a.everywhere ? "every" : "own"}
								options={[
									...(a.place.name === null
										? []
										: [{ value: "own" as const, label: a.place.name }]),
									{ value: "every" as const, label: "Every project" },
								]}
								label={`Where it holds: ${allowanceLine(a)}`}
								testId="permissions-always-place"
								disabled={place.isPending}
								onChange={(v) =>
									place.mutate({ id: a.id, everywhere: v === "every" })
								}
							/>
							<ActionButton
								action="decision.undo"
								ctx={{
									title: a.label,
									undo: () => remove.mutateAsync(a.id),
									facts: {},
								}}
								variant="secondary"
								aria-label={`Remove ${allowanceLine(a)}: ${a.label}`}
								data-testid="permissions-always-remove"
							>
								Remove
							</ActionButton>
						</SettingRow>
					))}
				</Pool>
			)}
		</SettingGroup>
	);
}

/** One agent's default level; Full access states its risk and asks again before it saves. */
function AgentLevelRow({ harness }: { harness: HarnessStatus }) {
	const { axes } = useAgentChoice();
	const update = useUpdateHarnessSettings();
	const give = useUpdateHarnessSettings("The confirm dialog shows it");
	const [asking, setAsking] = useState(false);
	const id = harness.id as HarnessId;
	const set = axes.accessLevels[id];
	const value = set ?? defaultAccessOf(harness, axes).level.level;
	const note = agentNote(harness);
	const held = inForceLine(harness, value);
	const asks = asksLine(harness, value);
	const offered = levelsOffered(harness);
	return (
		<SettingRow
			wholeDescription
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
			testId={`permissions-agent-${harness.id}`}
			changed={!!set}
			onReset={() => update.mutate({ accessLevels: { [id]: null } })}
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
						? setAsking(true)
						: update.mutate({ accessLevels: { [id]: v } })
				}
			/>
			<Confirm
				open={asking}
				onOpenChange={setAsking}
				title={`Give ${harness.label} full access?`}
				description="Every ask is approved without you. The agent can delete files, push and run any command your user can."
				confirmLabel="Give full access"
				onConfirm={() =>
					give.mutateAsync({ accessLevels: { [id]: DANGEROUS } })
				}
				testId="permissions-full-access-confirm"
			/>
		</SettingRow>
	);
}
