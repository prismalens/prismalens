// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import type { AgentInstance } from "@prismalens/contracts";
import { KeyRound, UserRound } from "lucide-react";
import { Picker, type PickerOption } from "@/components/kit/Picker";

const OWN = "own";

/**
 * Which sign-in a new run of `harness` uses: the person's own login, or one of its isolated
 * instances (#1398). Absent while the agent has no isolated instance.
 */
export function InstancePicker({
	harness,
	instances: all,
	value,
	onChange,
	testId = "composer-instance",
}: {
	harness: HarnessId | undefined;
	instances: readonly AgentInstance[] | undefined;
	value: string | null;
	onChange: (agentInstance: string | null) => void;
	testId?: string;
}) {
	const instances = (all ?? []).filter((i) => i.harness === harness);
	if (!harness || instances.length === 0) return null;
	const options: PickerOption[] = [
		{
			id: OWN,
			name: "Your own login",
			icon: UserRound,
			description: "The sign-in this computer's agent already uses",
			testId: `${testId}-own`,
		},
		...instances.map((i) => ({
			id: i.id,
			name: i.label,
			icon: KeyRound,
			description: i.home,
			testId: `${testId}-${i.id}`,
		})),
	];
	return (
		<Picker
			label="Sign-in"
			side="bottom"
			options={options}
			value={value && instances.some((i) => i.id === value) ? value : OWN}
			onChange={(id) => onChange(id === OWN ? null : id)}
			testId={testId}
		/>
	);
}
