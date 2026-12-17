// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Download,
	MessageSquarePlus,
	PanelRight,
	RotateCw,
	SquareArrowOutUpRight,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";

/** An incident or chat thread's page header: the run's details, its report and new runs. */
export interface IncidentCtx {
	/** The incident's id: the target its writes are admitted on. */
	id: string;
	toggleDetails: () => void;
	detailsLabel: string;
	newConversation: () => void;
	/** Starts a new run; returns its request so a second press on this incident waits for it. */
	investigateAgain: () => unknown;
	exportReport: () => void;
	openMerged: () => void;
	facts: Facts<IncidentState>;
}

export type IncidentState =
	| "hasRun"
	| "detailsOpen"
	| "canInvestigateAgain"
	| "hasReport"
	| "merged";

/** The incident object: the context its actions run with and the states they test. */
export const incidentObject = defineObject<IncidentCtx, IncidentState>(
	"incident",
);

export const incidentDetails = defineAction({
	id: "incident.details",
	label: (c: IncidentCtx) => c.detailsLabel,
	icon: PanelRight,
	when: (f) => !!f.is?.hasRun,
	checked: (c) => !!c.facts.is?.detailsOpen,
	run: (c) => c.toggleDetails(),
});

export const incidentNewConversation = defineAction({
	id: "incident.newConversation",
	label: "New conversation",
	icon: MessageSquarePlus,
	run: (c) => c.newConversation(),
});

export const incidentInvestigateAgain = defineAction({
	id: "incident.investigateAgain",
	label: "Investigate again",
	icon: RotateCw,
	when: (f) => !!f.is?.canInvestigateAgain,
	target: (c) => c.id,
	run: (c) => c.investigateAgain(),
});

export const incidentExport = defineAction({
	id: "incident.export",
	label: "Export report as Markdown",
	icon: Download,
	when: (f) => !!f.is?.hasReport,
	run: (c) => c.exportReport(),
});

export const incidentMergedInto = defineAction({
	id: "incident.mergedInto",
	label: "Open the incident it merged into",
	icon: SquareArrowOutUpRight,
	when: (f) => !!f.is?.merged,
	run: (c) => c.openMerged(),
});
