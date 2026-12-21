// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it } from "vitest";
import {
	confirmed,
	failed,
	notice,
	resolved,
	sendFeedbackTo,
} from "./feedback";

type Drawn = {
	title?: unknown;
	description?: unknown;
	variant?: unknown;
	duration?: unknown;
	action?: unknown;
	open: boolean;
	close: () => void;
};
let drawn: Drawn[];

beforeEach(() => {
	drawn = [];
	sendFeedbackTo(
		({ title, description, variant, duration, action, onOpenChange }) => {
			const d: Drawn = {
				title,
				description,
				variant,
				duration,
				action,
				open: true,
				// The person's close: Radix reports it through onOpenChange.
				close: () => {
					d.open = false;
					onOpenChange?.(false);
				},
			};
			drawn.push(d);
			return {
				id: String(drawn.length),
				dismiss: () => {
					d.open = false;
				},
				update: () => {},
			};
		},
	);
});

const open = () =>
	drawn
		.filter((d) => d.open)
		.map(({ title, description }) => ({ title, description }));

describe("the feedback presenter (NOTIFY callers)", () => {
	it("keeps a failure until dismissed, in three parts, and lets a confirmation go after its time", () => {
		failed({
			what: "Not copied",
			why: "The browser kept the clipboard closed.",
			next: "Save the text as a file instead.",
		});
		const shape = ({ close: _, ...d }: Drawn) => d;
		expect(drawn.map(shape)).toEqual([
			{
				title: "Not copied",
				description:
					"The browser kept the clipboard closed. Save the text as a file instead.",
				variant: "destructive",
				duration: Number.POSITIVE_INFINITY,
				action: undefined,
				open: true,
			},
		]);
		confirmed({ what: "Link copied" });
		expect(drawn).toHaveLength(1);
		drawn[0]?.close();
		confirmed({ what: "Link copied" });
		expect(drawn.map(shape)[1]).toEqual({
			title: "Link copied",
			description: undefined,
			variant: undefined,
			duration: undefined,
			action: undefined,
			open: true,
		});
	});

	it("clears a failed copy when the same copy succeeds, leaving one confirmation and no Retry", () => {
		failed({
			key: "copy:https://x/1",
			what: "Not copied",
			why: "The browser kept the clipboard closed.",
			action: { label: "Retry", onClick: () => {} },
		});
		confirmed({ key: "copy:https://x/1", what: "Link copied" });
		expect(open()).toEqual([{ title: "Link copied", description: undefined }]);
	});

	it("never lets another action's success evict a failure", () => {
		failed({ key: "copy:https://x/1", what: "Not copied", why: "Closed." });
		confirmed({ key: "copy:https://x/2", what: "Link copied" });
		confirmed({ what: "Run started" });
		notice({ title: "Schedule added" });
		resolved("copy:https://x/2");
		expect(open()).toEqual([{ title: "Not copied", description: "Closed." }]);
	});

	it("shows a newer failure in place of an older one, one slot for the person's actions", () => {
		failed({ key: "a", what: "Run not started", why: "Busy." });
		failed({ key: "b", what: "Schedule not updated", why: "Gone." });
		expect(open()).toEqual([
			{ title: "Schedule not updated", description: "Gone." },
		]);
	});

	it("reads the older title/description shape: destructive fails, anything else confirms", () => {
		notice({
			title: "Not undone",
			description: "Expired.",
			variant: "destructive",
		});
		expect(drawn[0]?.duration).toBe(Number.POSITIVE_INFINITY);
		drawn[0]?.close();
		notice({ title: "Settled", duration: 9000 });
		expect(drawn.map((d) => [d.title, d.variant, d.duration])).toEqual([
			["Not undone", "destructive", Number.POSITIVE_INFINITY],
			["Settled", undefined, 9000],
		]);
	});
});
