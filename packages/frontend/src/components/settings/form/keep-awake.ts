// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopBridge } from "@/lib/desktop";
import type { SettingStoreState } from "./setting-stores";

/** The desktop app's keep-awake file, as one of the form's stores. */
export function useKeepAwake(): SettingStoreState {
	const power = desktopBridge()?.keepAwake;
	const [data, setData] = useState<boolean | null>();
	const [failed, setFailed] = useState(false);
	const read = useCallback(() => {
		if (!power) return;
		setFailed(false);
		power().then(setData, () => setFailed(true));
	}, [power]);
	useEffect(read, [read]);
	return useMemo(
		() => ({
			data: data ?? undefined,
			failed,
			retry: read,
			// Null: the agents run on another computer, so this one has nothing to keep awake.
			canEdit: data !== null,
			write: async (_, value) => {
				if (power) setData(await power(value === true));
			},
		}),
		[data, failed, read, power],
	);
}
