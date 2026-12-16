// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AlertStatus, Severity } from "@prismalens/contracts";
import { createFileRoute, Outlet } from "@tanstack/react-router";

export type AlertsTab = "all" | "unmapped";

export interface AlertsSearch {
	tab?: AlertsTab;
	view?: "stats";
	status?: AlertStatus;
	severity?: Severity;
}

function str<T extends string>(v: unknown): T | undefined {
	return typeof v === "string" && v.length > 0 ? (v as T) : undefined;
}

export const Route = createFileRoute("/_authenticated/alerts")({
	validateSearch: (search: Record<string, unknown>): AlertsSearch => ({
		tab: search.tab === "unmapped" ? "unmapped" : undefined,
		view: search.view === "stats" ? "stats" : undefined,
		status: str<AlertStatus>(search.status),
		severity: str<Severity>(search.severity),
	}),
	component: AlertsFrame,
});

function AlertsFrame() {
	return (
		<div className="flex h-full flex-col bg-canvas" data-testid="alerts-frame">
			<Outlet />
		</div>
	);
}
