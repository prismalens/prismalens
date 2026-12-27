// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Facts } from "./ScheduleParts";

type Schedule = ComponentProps<typeof Facts>["schedule"];

const agentLine = (accessLevel: Schedule["accessLevel"]) => {
	const html = renderToStaticMarkup(
		<Facts
			schedule={
				{
					harness: "codex",
					model: "gpt-5",
					accessLevel,
					enabled: false,
					recurrence: { type: "interval" },
					description: "Every hour",
					missedPolicy: "skip",
				} as unknown as Schedule
			}
		/>,
	);
	return html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
};

describe("a schedule's Agent fact", () => {
	it.each([
		["supervised", "Ask always"],
		["full-access", "Full access"],
		[null, "Your default access"],
	] as const)("reads %s as %s, with no second 'access'", (level, words) => {
		expect(agentLine(level)).toContain(`|Codex, gpt-5|${words}|`);
	});
});
