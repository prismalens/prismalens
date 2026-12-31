// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import {
	onPersonSettings,
	readPersonSetting,
	writePersonSetting,
} from "./person-settings";

/** `appearance.movableTabs` holds the same literal; importing it would put the registry in every page. */
export const MOVABLE_TABS_KEY = "pl.movableTabs";

/** Whether the side panel's tabs drag and split. */
export const movableTabs = (): boolean =>
	readPersonSetting(MOVABLE_TABS_KEY) === "on";

export const setMovableTabs = (on: boolean): void =>
	writePersonSetting(MOVABLE_TABS_KEY, on ? "on" : "off");

export const useMovableTabs = (): boolean =>
	useSyncExternalStore(onPersonSettings, movableTabs, () => false);
