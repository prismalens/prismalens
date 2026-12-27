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
	it("keeps a failure until dismissed, in three parts, and gives a confirmation no lasting duration", () => {
		failed({
			key: "copy:a",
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
		expect(drawn.at(-1)?.action).toBeUndefined();
		drawn.at(-1)?.close();
		expect(open()).toEqual([]);
	});

	it("shows another action's result and the failure again once that closes", () => {
		failed({ key: "copy:https://x/1", what: "Not copied", why: "Closed." });
		confirmed({ key: "copy:https://x/2", what: "Link copied" });
		expect(open()).toEqual([{ title: "Link copied", description: undefined }]);
		notice({ title: "Schedule added" });
		resolved("copy:https://x/2");
		expect(open()).toEqual([
			{ title: "Schedule added", description: undefined },
		]);
		drawn.at(-1)?.close();
		expect(open()).toEqual([{ title: "Not copied", description: "Closed." }]);
		drawn.at(-1)?.close();
		expect(open()).toEqual([]);
		confirmed({ what: "Run started" });
		drawn.at(-1)?.close();
		expect(open()).toEqual([]);
	});

	it("does not bring back a failure its own action cleared while a result covered it", () => {
		failed({ key: "a", what: "Run not started", why: "Busy." });
		confirmed({ what: "Link copied" });
		resolved("a");
		expect(open()).toEqual([{ title: "Link copied", description: undefined }]);
		drawn.at(-1)?.close();
		expect(open()).toEqual([]);
	});

	it("gives a press that did nothing yet the plain mark, not a success's", () => {
		notice({ title: "Open the composer to attach", variant: "neutral" });
		expect(drawn.map((d) => [d.title, d.variant])).toEqual([
			["Open the composer to attach", "neutral"],
		]);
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
			key: "undo:a",
			title: "Not undone",
			description: "Expired.",
			variant: "destructive",
		});
		drawn[0]?.close();
		notice({ title: "Settled", duration: 9000 });
		expect(
			drawn.map((d) => [d.title, d.description, d.variant, d.duration]),
		).toEqual([
			["Not undone", "Expired.", "destructive", Number.POSITIVE_INFINITY],
			["Settled", undefined, undefined, 9000],
		]);
	});
});
