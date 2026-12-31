// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import { useState } from "react";
import {
	CHANNEL_LABEL,
	CommandLine,
	useAbout,
} from "@/components/settings/AboutSettings";
import { Confirm } from "@/components/shared/Confirm";
import { Mono } from "@/components/shared/Mono";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { useFactoryReset, useResetData } from "@/lib/api/hooks";

export function DangerZoneSettings() {
	const { data: about } = useAbout();
	const [showResetDialog, setShowResetDialog] = useState(false);
	const [showFactoryResetDialog, setShowFactoryResetDialog] = useState(false);

	const resetData = useResetData();
	const factoryReset = useFactoryReset();

	const handleResetData = () =>
		resetData.mutateAsync({ confirmation: "RESET" });

	const handleFactoryReset = async () => {
		const { stillRunning } = await factoryReset.mutateAsync({
			confirmation: "FACTORY RESET",
		});
		if (stillRunning?.length)
			throw new Error(
				`Everything is deleted, but part of this is still running: ${stillRunning.join(", ")}. Restart PrismaLens to end it.`,
			);
		// /setup went with the account (#701); / lands on the Inbox (#673 w6-32).
		window.location.href = "/";
	};

	return (
		<>
			<SettingGroup title="Danger zone" testId="danger-zone">
				<Pool>
					<SettingRow
						label="Reset all data"
						description="Deletes every thread, with any schedule set inside it; projects, other schedules, integrations and settings stay"
					>
						<Button
							variant="danger"
							onClick={() => setShowResetDialog(true)}
							data-testid="reset-data"
						>
							Reset data
						</Button>
					</SettingRow>
					<SettingRow
						label="Factory reset"
						description="Reset data, plus every integration and setting; local projects and paired devices stay"
					>
						<Button
							variant="danger"
							onClick={() => setShowFactoryResetDialog(true)}
						>
							Factory reset
						</Button>
					</SettingRow>
				</Pool>
			</SettingGroup>

			<Confirm
				open={showResetDialog}
				onOpenChange={setShowResetDialog}
				title="Reset all data?"
				description={
					<>
						<p>
							This permanently deletes every thread, the files attached to it
							and any schedule set inside it.
						</p>
						<p>Projects, other schedules, integrations and settings stay.</p>
					</>
				}
				confirmWord="RESET"
				confirmLabel="Reset all data"
				onConfirm={handleResetData}
			/>

			{about && (
				<SettingGroup
					title="Uninstall PrismaLens"
					description={
						<>
							Uninstalling keeps the workspace at{" "}
							<Mono>{about.workspaceDir}</Mono>. Factory reset first to remove
							the data too.
						</>
					}
				>
					<Pool>
						<SettingRow
							label={`Installed with ${CHANNEL_LABEL[about.channel]}`}
							description={
								about.channel === "electron"
									? "Quit PrismaLens from the tray, then delete the app"
									: "Stop pl up, then run this"
							}
							below={
								about.channel !== "electron" && (
									<CommandLine command={about.uninstallCommand} />
								)
							}
						/>
					</Pool>
				</SettingGroup>
			)}

			<Confirm
				open={showFactoryResetDialog}
				onOpenChange={setShowFactoryResetDialog}
				title="Factory reset?"
				description={
					<>
						<p>This permanently deletes:</p>
						<ul>
							<li>
								All threads, the files attached to them and any schedule set
								inside them
							</li>
							<li>
								All integrations and connections, with any project tied to one
							</li>
							<li>All settings and added agent instances</li>
						</ul>
						<p>Other projects, other schedules and paired devices stay.</p>
					</>
				}
				confirmWord="FACTORY RESET"
				confirmLabel="Factory reset"
				onConfirm={handleFactoryReset}
			/>
		</>
	);
}
