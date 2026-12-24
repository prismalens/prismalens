// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useState } from "react";
import { Confirm } from "@/components/shared/Confirm";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Switch } from "@/components/ui/switch";

/** One preview as the server lists it. */
export interface PreviewItem {
	id: string;
	label: string;
	sentence: string;
	on: boolean;
	/** What turning it off does; `stopsWork` asks first. */
	turnedOff: { says: string; stopsWork?: boolean };
	/** The public issue that tracks it, when there is one. */
	issue?: string;
}

/** Settings, Previews: each unfinished feature with its switch. */
export function PreviewsView({
	previews,
	onChange,
	locked,
	busy,
}: {
	previews: readonly PreviewItem[];
	onChange: (id: string, on: boolean) => Promise<unknown>;
	/** Read-only here: the reason. */
	locked?: string;
	busy?: boolean;
}) {
	const [asking, setAsking] = useState<PreviewItem | null>(null);
	return (
		<SettingGroup
			title="Try features before they're finished. You can turn each one off again."
			testId="previews-settings"
		>
			<Pool>
				{previews.map((p) => (
					<SettingRow
						key={p.id}
						label={<label htmlFor={`preview-${p.id}`}>{p.label}</label>}
						description={
							<>
								<span className="block">{p.sentence}</span>
								<span className="mt-1 block text-text-3">
									When you turn it off: {p.turnedOff.says}
								</span>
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
						locked={locked}
						testId={`preview-row-${p.id}`}
					>
						<Switch
							id={`preview-${p.id}`}
							checked={p.on}
							disabled={!!locked || busy}
							onCheckedChange={(on) => {
								if (!on && p.turnedOff.stopsWork) setAsking(p);
								else void onChange(p.id, on);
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
					if (asking) await onChange(asking.id, false);
				}}
				tone="plain"
				testId="preview-off-confirm"
			/>
		</SettingGroup>
	);
}
