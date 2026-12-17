// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** The page's actions (#1127). */
const ENTRIES = [
	"incident.details",
	"incident.newConversation",
	"-",
	"incident.investigateAgain",
	"-",
	"incident.mergedInto",
	"incident.export",
] as const;

/** An incident or chat page's header: its ⋯ and right-click hold its actions. */
export const incidentHeader = defineSurface({
	id: "incident.header",
	label: "Incident actions",
	menus: { more: ENTRIES, context: ENTRIES },
	states: { default: "incident-header-menu", phone: "incident-header-menu" },
	marks: ["status", "severity"],
});
