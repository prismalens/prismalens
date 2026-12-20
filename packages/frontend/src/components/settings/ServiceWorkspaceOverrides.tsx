// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ServiceWorkspaceSection } from "@/components/services/ServiceWorkspaceSection";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Problem } from "@/components/shared/State";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { orpc } from "@/lib/api/orpc-client";

/** Each service's own workspace fields, one service at a time; nothing is drawn without a service. */
export function ServiceWorkspaceOverrides() {
	const services = useQuery(
		orpc.services.list.queryOptions({ input: { limit: 100 } }),
	);
	const [picked, setPicked] = useState("");
	if (services.isError)
		return (
			<Problem
				text="Workspace overrides did not load."
				onRetry={() => void services.refetch()}
			/>
		);
	const list = services.data?.data ?? [];
	if (list.length === 0) return null;
	return (
		<SettingGroup
			title="Overrides by service"
			testId="service-workspace-overrides"
		>
			<Select value={picked} onValueChange={setPicked}>
				<SelectTrigger
					className="w-full max-w-64"
					aria-label="Service"
					data-testid="service-workspace-pick"
				>
					<SelectValue placeholder="Choose a service" />
				</SelectTrigger>
				<SelectContent>
					{list.map((s) => (
						<SelectItem key={s.id} value={s.id}>
							{s.displayName || s.name}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{picked && <ServiceWorkspaceSection key={picked} serviceId={picked} />}
		</SettingGroup>
	);
}
