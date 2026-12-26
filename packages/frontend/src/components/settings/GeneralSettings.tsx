// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContextSettings } from "@prismalens/contracts";
import { useCallback, useEffect, useState } from "react";
import { settingOf } from "@/components/kit/registry";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { type SidebarRest, useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { useOperator } from "@/hooks/use-operator";
import {
	useEditors,
	useThreadContextSettings,
	useUpdateThreadContextSettings,
} from "@/lib/api/hooks/use-app-settings-orpc";
import {
	useThreadSettings,
	useUpdateThreadSettings,
} from "@/lib/api/hooks/use-threads-orpc";
import { desktopBridge } from "@/lib/desktop";

const SETTLE_DAYS = [1, 3, 7, 14, 30] as const;

/**
 * Settings, General (#848): app-wide behaviour: the sidebar's width, and when
 * quiet threads settle (#1020), and the editor files open in (#1024).
 */
export function GeneralSettings() {
	const { sidebarRest, setSidebarRest } = useLayoutPrefs();
	return (
		<>
			<SidebarGroup sidebarRest={sidebarRest} setSidebarRest={setSidebarRest} />
			<PowerGroup />
			<ThreadsGroup />
			<FilesGroup />
		</>
	);
}

function SidebarGroup({
	sidebarRest,
	setSidebarRest,
}: {
	sidebarRest: SidebarRest;
	setSidebarRest: (v: SidebarRest) => void;
}) {
	return (
		<SettingGroup title="Layout" testId="general-layout">
			<Pool>
				<SettingRow
					label={settingOf("general.sidebar").label}
					description={settingOf("general.sidebar").sentence}
					testId={settingOf("general.sidebar").anchor}
				>
					<Select
						value={sidebarRest}
						onValueChange={(v) => setSidebarRest(v as SidebarRest)}
					>
						<SelectTrigger
							aria-label={settingOf("general.sidebar").label}
							data-testid="general-sidebar"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="full">Full</SelectItem>
							<SelectItem value="folded">Folded</SelectItem>
						</SelectContent>
					</Select>
				</SettingRow>
			</Pool>
		</SettingGroup>
	);
}

function PowerGroup() {
	const power = desktopBridge()?.keepAwake;
	const [enabled, setEnabled] = useState<boolean | null>();
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const apply = useCallback(
		async (next?: boolean) => {
			if (!power) return;
			setSaving(true);
			setFailed(false);
			try {
				setEnabled(await (next === undefined ? power() : power(next)));
			} catch {
				setFailed(true);
			} finally {
				setSaving(false);
			}
		},
		[power],
	);
	useEffect(() => {
		void apply();
	}, [apply]);
	if (!power) return null;
	const setting = settingOf("general.keepAwake");
	return (
		<SettingGroup title="Power">
			<Pool>
				<SettingRow
					label={setting.label}
					testId={setting.anchor}
					description={
						<span>
							{enabled === null
								? "Available when agents run on this computer."
								: setting.sentence}
						</span>
					}
					below={
						failed && (
							<span role="alert">
								{enabled === undefined
									? "Could not load the power setting."
									: "Could not save the power setting. Try again."}
							</span>
						)
					}
				>
					{enabled === undefined && failed ? (
						<Button size="sm" variant="ghost" onClick={() => void apply()}>
							Try again
						</Button>
					) : (
						enabled !== null && (
							<Switch
								aria-label={setting.label}
								checked={enabled ?? false}
								disabled={saving || enabled === undefined}
								onCheckedChange={apply}
							/>
						)
					)}
				</SettingRow>
			</Pool>
		</SettingGroup>
	);
}

function ThreadsGroup() {
	const settings = useThreadSettings();
	const update = useUpdateThreadSettings();
	const days = settings.data?.settleAfterDays;
	return (
		<SettingGroup title="Threads" testId="general-threads">
			<Pool>
				<SettingRow
					label={settingOf("general.settleQuietThreads").label}
					// A node, not a string, so the line shows rather than hiding in a hint.
					description={
						<span data-testid="general-settle-hint">
							{settingOf("general.settleQuietThreads").sentence}
						</span>
					}
					testId={settingOf("general.settleQuietThreads").anchor}
				>
					<Select
						value={days ? String(days) : undefined}
						disabled={!days || update.isPending}
						onValueChange={(v) => update.mutate({ settleAfterDays: Number(v) })}
					>
						<SelectTrigger
							aria-label="Settle quiet threads"
							data-testid="general-settle-days"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{Array.from(new Set([...SETTLE_DAYS, ...(days ? [days] : [])]))
								.sort((a, b) => a - b)
								.map((d) => (
									<SelectItem key={d} value={String(d)}>
										{d === 1 ? "1 day" : `${d} days`}
									</SelectItem>
								))}
						</SelectContent>
					</Select>
				</SettingRow>
			</Pool>
		</SettingGroup>
	);
}

/** "Open files in": the system's default app, or an editor found on this computer's PATH. */
function FilesGroup() {
	const settings = useThreadContextSettings();
	const editors = useEditors();
	const update = useUpdateThreadContextSettings();
	const { managesPairing: host } = useOperator();
	const value = settings.data?.editor ?? "system";
	const listed = (editors.data?.editors ?? []).filter(
		(e) => e.kind === "editor",
	);
	// A saved editor that left PATH stays listed, so the choice never vanishes.
	const missing = value !== "system" && !listed.some((e) => e.id === value);
	return (
		<SettingGroup title="Files" testId="general-files">
			<Pool>
				<SettingRow
					label={
						<span id="general-editor-label">
							{settingOf("general.openFilesIn").label}
						</span>
					}
					description={
						host
							? settingOf("general.openFilesIn").sentence
							: "Only the computer running PrismaLens can change this."
					}
					testId={settingOf("general.openFilesIn").anchor}
				>
					<Select
						value={value}
						disabled={!settings.data || update.isPending || !host}
						onValueChange={(v) =>
							update.mutate({ editor: v as ThreadContextSettings["editor"] })
						}
					>
						<SelectTrigger
							aria-labelledby="general-editor-label"
							data-testid="general-editor"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="system">System default</SelectItem>
							{listed.map((e) => (
								<SelectItem key={e.id} value={e.id}>
									{e.label}
								</SelectItem>
							))}
							{missing && (
								<SelectItem value={value}>{`${value} (not found)`}</SelectItem>
							)}
						</SelectContent>
					</Select>
				</SettingRow>
			</Pool>
		</SettingGroup>
	);
}
