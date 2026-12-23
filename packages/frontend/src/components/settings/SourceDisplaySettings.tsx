// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContextSettings } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { Read } from "@/components/kit/Read";
import { settingOf } from "@/components/kit/registry";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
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
	const update = useUpdateThreadContextSettings();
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
				description={
					projectId && !changed
						? `Using app default. ${setting.sentence}`
						: setting.sentence
				}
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
	return (
		<SettingGroup title={projectId ? "Pull requests" : "Project defaults"}>
			<Pool>
				{row("prDraft", settingOf("pullRequests.draft"))}
				{row("prSettle", settingOf("pullRequests.settle"))}
			</Pool>
			{update.isError && <p role="alert">Could not save the default.</p>}
		</SettingGroup>
	);
}
