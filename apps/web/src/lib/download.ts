// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { fileSave } from "browser-fs-access";

/**
 * Saves an HTML file where the person picks, or through the browser's own download where there is
 * no picker. False when they cancel; throws when the file could not be written.
 */
export async function saveHtml(
	fileName: string,
	html: string,
): Promise<boolean> {
	try {
		await fileSave(new Blob([html], { type: "text/html" }), {
			fileName,
			extensions: [".html"],
			mimeTypes: ["text/html"],
			description: "HTML page",
			id: "save-page",
		});
		return true;
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError")
			return false;
		throw error;
	}
}
