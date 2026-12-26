// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import {
	onPersonSettings,
	readPersonSetting,
	writePersonSetting,
} from "./person-settings";

/** `appearance.temporaryTabs` holds the same literal; importing it would put the registry in every page. */
export const TEMPORARY_TABS_KEY = "pl.temporaryTabs";

/** Whether a file, pull request or sub-agent opened from a list gives way to the next one. */
export const temporaryTabs = (): boolean =>
	readPersonSetting(TEMPORARY_TABS_KEY) !== "off";

export const setTemporaryTabs = (on: boolean): void =>
	writePersonSetting(TEMPORARY_TABS_KEY, on ? "on" : "off");

export const useTemporaryTabs = (): boolean =>
	useSyncExternalStore(onPersonSettings, temporaryTabs, () => true);
