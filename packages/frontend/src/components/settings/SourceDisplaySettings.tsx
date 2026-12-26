// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContextSettings } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { Read } from "@/components/kit/Read";
import { settingOf } from "@/components/kit/registry";
import { MutationError } from "@/components/shared/MutationError";
import { Pool } from "@/components/shared/Row";
import {
	PANEL_ROW_ON,
	SettingGroup,
	SettingRow,
} from "@/components/shared/SettingRow";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useOperator } from "@/hooks/use-operator";
import {
	useGitHosts,
	useSetHostImages,
	useThreadContextSettings,
	useUpdateThreadContextSettings,
} from "@/lib/api/hooks/use-app-settings-orpc";
import { useHostImages } from "@/lib/api/hooks/use-sources-orpc";
import { useRead } from "@/lib/api/read";
import { UnattendedGithubRow } from "./HarnessSettings";

export function SourceDisplayGroup() {
	const images = useHostImages();
	const setImages = useSetHostImages();
	const s = settingOf("sources.hostImages");
	return (
		<SettingGroup title="From the git host" testId="sources-host-display">
			<Pool>
				<SettingRow
					label={<label htmlFor="sources-host-images">{s.label}</label>}
					description={s.sentence}
					testId={s.anchor}
					below={
						setImages.error && (
							<p className="text-meta text-danger" role="alert">
								{setImages.error.message}
							</p>
						)
					}
				>
					<Switch
						id="sources-host-images"
						checked={images}
						disabled={setImages.isPending}
						onCheckedChange={(enabled) => setImages.mutate({ enabled })}
						data-testid="sources-host-images"
					/>
				</SettingRow>
			</Pool>
		</SettingGroup>
	);
}

const HOST_ONLY = "Only the computer running PrismaLens can change this.";

export function PullRequestSettings() {
	const context = useThreadContextSettings();
	const update = useUpdateThreadContextSettings("The line under the group");
	const hosts = useGitHosts();
	const { managesPairing: host } = useOperator();
	const disabled = !context.data || update.isPending || !host;
	const follow = context.data?.prStatus !== false;
	const status = settingOf("pullRequests.follow");
	const rerun = settingOf("pullRequests.rerun");
	const links = settingOf("pullRequests.links");
	return (
		<div className="grid gap-4">
			{hosts.data && !hosts.data.some((h) => h.access?.account) && (
				<Link
					className="text-body text-accent"
					to="/settings"
					search={{ tab: "gitHosts" }}
				>
					Connect an account in Git hosts
				</Link>
			)}
			<SettingGroup title="Tracking">
				<Pool>
					<SettingRow
						label={status.label}
						description={host ? status.sentence : HOST_ONLY}
						testId={status.anchor}
					>
						<Switch
							aria-label={status.label}
							checked={follow}
							disabled={disabled}
							onCheckedChange={(prStatus) => update.mutate({ prStatus })}
							data-testid="sources-pr-status"
						/>
					</SettingRow>
					<SettingRow
						label={rerun.label}
						description={host ? rerun.sentence : HOST_ONLY}
						testId={rerun.anchor}
					>
						<Switch
							aria-label={rerun.label}
							checked={context.data?.rerunChecks === true}
							disabled={disabled || !follow}
							onCheckedChange={(rerunChecks) => update.mutate({ rerunChecks })}
							data-testid="sources-rerun-checks"
						/>
					</SettingRow>
					<UnattendedGithubRow />
					<SettingRow
						label={links.label}
						description={links.sentence}
						testId={links.anchor}
					>
						<Select
							disabled={disabled}
							value={context.data?.prLinks ?? "panel"}
							onValueChange={(value) =>
								update.mutate({
									prLinks: value === "browser" ? "browser" : "panel",
								})
							}
						>
							<SelectTrigger aria-label={links.label}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="panel">Panel</SelectItem>
								<SelectItem value="browser">Browser</SelectItem>
							</SelectContent>
						</Select>
					</SettingRow>
				</Pool>
			</SettingGroup>
			{update.isError && (
				<p role="alert">Could not save pull request settings.</p>
			)}
			<PrDefaults />
		</div>
	);
}

export function PrDefaults({ projectId }: { projectId?: string }) {
	const read = useRead("Pull request settings", useThreadContextSettings());
	return (
		<Read
			read={read}
			failed="Could not load pull request settings."
			empty={null}
		>
			{(data) => <DefaultRows projectId={projectId} data={data} />}
		</Read>
	);
}
function DefaultRows({
	projectId,
	data,
}: {
	projectId?: string;
	data: ThreadContextSettings;
}) {
	const update = useUpdateThreadContextSettings("The line under the group");
	const { managesPairing: host } = useOperator();
	const project = projectId ? data?.prProjects?.[projectId] : undefined;
	const disabled = !data || update.isPending || !host;
	function save(key: "prDraft" | "prSettle", value?: boolean) {
		if (disabled) return;
		if (!projectId) return update.mutate({ [key]: value });
		const projects = { ...data?.prProjects };
		const next = { ...project };
		if (value === undefined) delete next[key];
		else next[key] = value;
		if (Object.keys(next).length) projects[projectId] = next;
		else delete projects[projectId];
		update.mutate({ prProjects: projects });
	}
	function row(
		key: "prDraft" | "prSettle",
		setting: ReturnType<typeof settingOf>,
	) {
		const inherited = data?.[key] ?? key === "prSettle";
		const changed = project ? project[key] !== undefined : false;
		return (
			<SettingRow
				label={setting.label}
				testId={setting.anchor}
				description={setting.sentence}
				className={projectId ? PANEL_ROW_ON : undefined}
				besideOnPhone={!!projectId}
				changed={changed}
				onReset={disabled ? undefined : () => save(key)}
			>
				<Switch
					aria-label={setting.label}
					disabled={disabled}
					checked={project?.[key] ?? inherited}
					onCheckedChange={(value) => save(key, value)}
				/>
			</SettingRow>
		);
	}
	const rows = (
		<>
			{row("prDraft", settingOf("pullRequests.draft"))}
			{row("prSettle", settingOf("pullRequests.settle"))}
		</>
	);
	// A project's page holds them in its own panel.
	if (projectId)
		return (
			<>
				{rows}
				<MutationError error={update.error} className="px-3.5 pb-2" />
			</>
		);
	return (
		<SettingGroup title="Project defaults">
			<Pool>{rows}</Pool>
			{update.isError && <p role="alert">Could not save the default.</p>}
		</SettingGroup>
	);
}
