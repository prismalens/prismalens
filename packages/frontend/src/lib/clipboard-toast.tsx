// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { failed } from "@/lib/feedback";

/** A failed copy in product words, never the browser's error (#1101 23.4); `save` offers a file. */
export function notCopied(
	text: string | null,
	save: (() => void) | null,
	key?: string,
) {
	failed({
		key,
		what: "Not copied",
		...(text === null
			? {
					why: "PrismaLens couldn't load the text to copy.",
					next: "Try again.",
				}
			: {
					why: "The browser kept the clipboard closed to this page.",
					next: save
						? "Save the text as a file instead."
						: "Copy it by hand from the page.",
				}),
		...(save
			? {
					action: {
						label: "Save as a file",
						onClick: save,
						testId: "copy-save-file",
					},
				}
			: {}),
	});
}
