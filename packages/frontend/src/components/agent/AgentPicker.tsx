// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import type { HarnessSetting, HarnessStatus } from "@prismalens/contracts";
import { Picker } from "@/components/kit/Picker";
import { useUpdateHarnessSettings } from "@/lib/api/hooks";
import { AgentMark } from "./AgentMark";
import { shortModel, useAgentChoice } from "./agent-choice";
import { isAgentDefault, providerOf } from "./model-list";
import { type ModelRailProps, useModelRail } from "./model-rail";
import { effortLevels, effortNow } from "./run-choices";

export {
	agentCurrentModel,
	agentModelLabel,
	chipModel,
	defaultAccessOf,
	defaultModel,
	modelName,
	shortModel,
	unreadyLine,
	unreadyReason,
	useAgentChoice,
} from "./agent-choice";
export { CHIP } from "./chip";
export { effortLevels, effortNow } from "./run-choices";
export { providerOf };

/** The agent and model alone, for Settings: a trigger that opens {@link useModelRail}'s list. */
export function ModelChip({
	disabled,
	side = "top",
	...props
}: ModelRailProps & { disabled?: boolean; side?: "top" | "bottom" }) {
	const list = useModelRail(props);
	return (
		<>
			<Picker
				label="Model"
				fact="model"
				options={list.options}
				onOpenChange={(open) => {
					if (open) list.reset();
				}}
				rail={list.rail}
				emptyText={list.emptyText}
				{...(list.via ? { hint: `via ${list.via}` } : {})}
				value={list.value}
				onChange={list.pick}
				display={{
					name: list.name,
					...(list.agent
						? { mark: <AgentMark id={list.agent} className="size-3.5" /> }
						: {}),
				}}
				searchPlaceholder="Search all models"
				short={shortModel}
				disabled={disabled}
				side={side}
				testId="agent-picker"
				listTestId="agent-picker-list"
			/>
			{list.dialog}
		</>
	);
}

/** An effort row's tooltip: which level the agent takes when none is picked. */
const effortNote = (
	h: HarnessStatus | undefined,
	l: { id: string; default: boolean },
) =>
	h && l.default && !isAgentDefault({ id: l.id })
		? `${h.label}'s pick`
		: undefined;

/** Settings' effort picker, locked with its reason where the agent has no levels (#673). */
export function EffortChip({
	harness,
	effort,
	onEffort,
	disabled,
	side = "top",
}: {
	harness: HarnessStatus | undefined;
	effort: string | null;
	onEffort: (id: string) => void;
	disabled?: boolean;
	side?: "top" | "bottom";
}) {
	const current = effortNow(harness, effort);
	if (!harness || !current)
		return (
			<Picker
				label="Effort"
				fact="effort"
				options={[{ id: "fixed", name: "Effort" }]}
				value="fixed"
				onChange={() => undefined}
				locked={`${harness?.label ?? "This agent"} sets its own effort`}
				side={side}
				testId="effort-chip"
			/>
		);
	return (
		<Picker
			label="Effort"
			fact="effort"
			options={effortLevels(harness).map((l) => ({
				id: l.id,
				name: l.name,
				description: effortNote(harness, l),
				testId: "effort-option",
			}))}
			value={current.id}
			onChange={onEffort}
			disabled={disabled}
			side={side}
			testId="effort-chip"
			listTestId="effort-menu"
		/>
	);
}

/** Settings' Next run row: the chip on the stored choice; choosing saves at once. */
export function AgentModelPicker({
	side = "bottom",
}: {
	side?: "top" | "bottom";
}) {
	const { effective, model } = useAgentChoice();
	const update = useUpdateHarnessSettings();
	return (
		<ModelChip
			harness={effective}
			model={model}
			known="default"
			side={side}
			onPick={(h, id) =>
				update.mutate({
					harness: h.id as HarnessSetting,
					models: { [h.id]: id || null },
				})
			}
		/>
	);
}
