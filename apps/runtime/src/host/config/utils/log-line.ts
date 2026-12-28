// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const LOG_LEVEL = /^(ERROR|WARN|FATAL|INFO):\s+/;

/**
 * A logger line ends with its record's fields as JSON, after its level word;
 * a dialog shows only the sentence (#673 w50).
 */
export function withoutLogFields(line: string): string {
	const text = line.replace(LOG_LEVEL, "");
	const open = ' {"';
	for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, at + 1)) {
		try {
			const record: unknown = JSON.parse(text.slice(at + 1));
			// Only the logger's record (service/context); JSON inside a message stays.
			if (
				record &&
				typeof record === "object" &&
				("service" in record || "context" in record)
			)
				return text.slice(0, at).trimEnd();
		} catch {
			// A brace inside the message, not the record's tail.
		}
	}
	return text;
}
