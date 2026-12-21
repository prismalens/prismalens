// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { statusKinds, statusShort, statusWord } from "@/components/kit/Status";
import { drift, leadWord, STATUS_WORDS, unlisted } from "./status-words";

describe("the one status-word list", () => {
	it("holds every status kind's word and short word, so a renamed status fails here", () => {
		const drawn = statusKinds.members.flatMap((k) =>
			[statusWord(k), statusShort(k)].filter((w): w is string => w !== null),
		);
		expect(unlisted(drawn)).toEqual([]);
	});

	it("names each word's meaning", () => {
		expect(Object.entries(STATUS_WORDS).filter(([, means]) => means.trim().length < 8)).toEqual([]);
	});

	it("unlisted returns each word not on the list once, in first-seen order", () => {
		expect(unlisted(["Failed", "Broken", "Done", "Broken", "Gone"])).toEqual(["Broken", "Gone"]);
	});

	it("leadWord reads an overridden word's status before its detail", () => {
		expect(
			["Failed: The agent exited with code 1", "Usage limit, resets 13:30",
				"Ran late at 00:20 after sleep: nothing wrong found", "Done", "  Limited  "].map(leadWord),
		).toEqual(["Failed", "Usage limit", "Ran late at 00:20 after sleep", "Done", "Limited"]);
	});

	it("drift fails a drawn word neither listed nor owed, and an owed word no longer drawn", () => {
		expect(drift(["Done", "Merged", "Broken", "Broken"], ["Merged", "Gone"])).toEqual({
			unlisted: ["Broken"],
			staleOwed: ["Gone"],
		});
	});
});
