// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@prismalens/wire";
import { useState } from "react";
import { Help } from "@/components/kit/Help";
import { Confirm } from "@/components/shared/Confirm";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Switch } from "@/components/ui/switch";
import { failedWith, resolved } from "@/lib/feedback";

/** Why a switch and what runs don't agree, and the way out. */
const PROBLEM: Record<NonNullable<Preview["problem"]>, string> = {
	unreadable: "This switch couldn't be read, so the feature is off.",
	not_started: "Didn't start. Turn it off and on again.",
	not_stopped: "Still running in part. Restart PrismaLens to stop it.",
};

/** Settings, Previews: each unfinished feature with its switch. */
export function PreviewsView({
	previews,
	onChange,
	locked,
	busy,
}: {
	previews: readonly Preview[];
	onChange: (id: string, on: boolean) => Promise<unknown>;
	/** Read-only here: the reason. */
	locked?: string;
	busy?: boolean;
}) {
	const [asking, setAsking] = useState<Preview | null>(null);
	return (
		<SettingGroup title="Unfinished features" testId="previews-settings">
			<Pool>
				{previews.map((p) => (
					<SettingRow
						key={p.id}
						label={
							<span className="inline-flex min-w-0 items-center gap-1">
								<label htmlFor={`preview-${p.id}`}>{p.label}</label>
								<Help
									about={`turning off ${p.label}`}
									text={`When you turn it off: ${p.turnedOff.says}`}
								/>
							</span>
						}
						description={
							<>
								<span className="block">{p.sentence}</span>
								{p.problem && (
									<span
										className="mt-1 block text-warn"
										data-testid={`preview-problem-${p.id}`}
									>
										{PROBLEM[p.problem]}
									</span>
								)}
								{p.issue && (
									<a
										href={p.issue}
										target="_blank"
										rel="noreferrer"
										className="mt-1 inline-block text-accent hover:underline"
									>
										Tell us what's wrong
									</a>
								)}
							</>
						}
						wholeDescription
						besideOnPhone
						locked={locked}
						testId={`preview-row-${p.id}`}
					>
						<Switch
							id={`preview-${p.id}`}
							checked={p.on}
							disabled={!!locked || busy}
							onCheckedChange={(on) => {
								if (!on && p.turnedOff.stopsWork) setAsking(p);
								else
									onChange(p.id, on).then(
										() => resolved(`preview:${p.id}`),
										(e) =>
											failedWith(e, {
												key: `preview:${p.id}`,
												what: `Could not turn ${p.label} ${on ? "on" : "off"}`,
											}),
									);
							}}
							data-testid={`preview-switch-${p.id}`}
						/>
					</SettingRow>
				))}
			</Pool>
			<Confirm
				open={asking !== null}
				onOpenChange={(open) => !open && setAsking(null)}
				title={`Turn off ${asking?.label ?? ""}?`}
				description={asking?.turnedOff.says ?? ""}
				confirmLabel="Turn off"
				onConfirm={async () => {
					if (!asking) return;
					await onChange(asking.id, false);
					resolved(`preview:${asking.id}`);
				}}
				// Nothing is lost for good: it can be turned on again.
				tone="plain"
				testId="preview-off-confirm"
			/>
		</SettingGroup>
	);
}
