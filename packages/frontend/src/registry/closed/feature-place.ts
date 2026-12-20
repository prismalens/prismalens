// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineClosed } from "@prismalens/registry";

/** Where a feature can show up. Adding a place makes every feature answer for it. */
export type FeaturePlaceId =
	"settings" | "actions" | "surfaces" | "notifications" | "cli";

interface FeaturePlace {
	/** The entries that fill it: a kind, or a `declared` source in registry.workspace.json. */
	readonly kind: string;
	readonly label: string;
}

const PLACES: Record<FeaturePlaceId, FeaturePlace> = {
	settings: { kind: "setting", label: "Settings" },
	actions: { kind: "action", label: "Palette, menus and keys" },
	surfaces: { kind: "surface", label: "Things on screen" },
	notifications: { kind: "notification", label: "Notifications" },
	cli: { kind: "command", label: "pl commands" },
};

export const featurePlaces = defineClosed(
	"featurePlace",
	["settings", "actions", "surfaces", "notifications", "cli"],
	PLACES,
);
