// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { previews } from "@prismalens/config/previews";

/** `unset`: never chosen. `unreadable`: chosen or not, the read failed. Only `on` turns a preview on. */
export type PreviewState = "on" | "off" | "unset" | "unreadable";

export const previewKey = (id: string) => `preview.${id}`;

interface SettingRead {
	setting: {
		findUnique(q: {
			where: { key: string };
		}): PromiseLike<{ value: string } | null>;
	};
}

/** The one read of a preview's switch, for the server and for a command that opens the database itself. */
export async function readPreview(
	db: SettingRead,
	id: string,
	onError?: (error: unknown) => void,
): Promise<PreviewState> {
	// A choice left by a build that listed it turns nothing on here.
	if (!previews.get(id)) return "unset";
	try {
		const row = await db.setting.findUnique({ where: { key: previewKey(id) } });
		if (!row) return "unset";
		if (row.value === "true") return "on";
		if (row.value === "false") return "off";
		onError?.(new Error("its stored value is not true or false"));
	} catch (error) {
		onError?.(error);
	}
	return "unreadable";
}
