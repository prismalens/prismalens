// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { CHECKOUT_BUSY } from "./checkout-lease.js";
import { FOLDER_BUSY } from "./folder-lock.js";
import { STILL_FINISHING } from "./job-store.js";
import {
	afterRefusedStart,
	lineIdle,
	lineStart,
	opensWith,
	waitsForProvider,
} from "./line-wake.js";

describe("a thread whose line may start a run", () => {
	it.each(["completed", "failed", "cancelled"])("is one that ended (%s)", (status) => {
		expect(lineIdle(status, false)).toBe(true);
	});

	it("is one between two runs", () => {
		expect(lineIdle("pending", true)).toBe(true);
	});

	it("is not one that works", () => {
		expect(lineIdle("running", false)).toBe(false);
	});

	it("is not one whose first run has yet to start", () => {
		expect(lineIdle("pending", false)).toBe(false);
	});
});

describe("a line behind a provider stop", () => {
	const stop = { person: false, stopped: true, released: false, resumes: false };

	it("waits for the stop's resume", () => {
		expect(waitsForProvider({ ...stop, resumes: true })).toBe(true);
	});

	it("waits while no message was sent since the stop", () => {
		expect(waitsForProvider(stop)).toBe(true);
	});

	it("goes on for a message sent since, when no resume is scheduled", () => {
		expect(waitsForProvider({ ...stop, released: true })).toBe(false);
	});

	it("still waits for a scheduled resume after a message sent since", () => {
		expect(waitsForProvider({ ...stop, released: true, resumes: true })).toBe(
			true,
		);
	});

	it("goes on for a person's Send now", () => {
		expect(waitsForProvider({ ...stop, person: true, resumes: true })).toBe(
			false,
		);
	});

	it("goes on when no provider stop holds the thread", () => {
		expect(waitsForProvider({ ...stop, stopped: false })).toBe(false);
	});
});

describe("the first message of an idle thread's line", () => {
	const line = {
		status: "completed",
		by: {},
		released: false,
		sentNowByPerson: false,
	};

	it("opens a run after a run that ended well", () => {
		expect(lineStart(line)).toEqual({
			start: true,
			pressed: false,
			retry: false,
		});
	});

	it("waits for a person after a failed run", () => {
		expect(lineStart({ ...line, status: "failed" })).toEqual({ start: false });
	});

	it("waits for a person when its run just failed", () => {
		expect(lineStart({ ...line, by: { failed: true } })).toEqual({
			start: false,
		});
	});

	it("goes past a failed run when a person sent a message since", () => {
		expect(lineStart({ ...line, status: "failed", released: true })).toEqual({
			start: true,
			pressed: true,
			retry: false,
		});
	});

	it("goes past a failed run when it is the person's Send now", () => {
		expect(
			lineStart({ ...line, status: "failed", sentNowByPerson: true }),
		).toEqual({ start: true, pressed: true, retry: false });
	});

	it("waits when its run just failed, even as a Send now pressed before", () => {
		expect(
			lineStart({ ...line, by: { failed: true }, sentNowByPerson: true }),
		).toEqual({ start: false });
	});

	it("goes past a failed run on Retry, as a retry the person pressed", () => {
		expect(
			lineStart({
				...line,
				status: "failed",
				by: { person: true, retry: true },
			}),
		).toEqual({ start: true, pressed: true, retry: true });
	});

	it("counts as the person's when they changed the line", () => {
		expect(lineStart({ ...line, by: { typed: true } })).toEqual({
			start: true,
			pressed: true,
			retry: false,
		});
	});
});

describe("what the run a line opens was picked with", () => {
	const first = { to: { agent: "first" } };
	const newest = { fresh: true as const };

	it("is the newest pick among the waiting messages", () => {
		expect(
			opensWith({ retry: false, first, waiting: [first, undefined, newest] }),
		).toEqual({ fresh: true });
	});

	it("is the first message's pick on Retry", () => {
		expect(
			opensWith({ retry: true, first, waiting: [first, newest] }),
		).toEqual({ to: { agent: "first" } });
	});

	it("is the newest pick on Retry when the first message has none", () => {
		expect(
			opensWith({ retry: true, first: undefined, waiting: [undefined, newest] }),
		).toEqual({ fresh: true });
	});

	it("is nothing when no waiting message picked anything", () => {
		expect(
			opensWith({ retry: false, first: undefined, waiting: [undefined] }),
		).toBeUndefined();
	});
});

describe("a start the line was refused", () => {
	it.each([
		FOLDER_BUSY,
		CHECKOUT_BUSY,
		STILL_FINISHING,
	])("waits for the next beat when it clears by itself (%s)", (message) => {
		expect(afterRefusedStart(message, true)).toBe("wait");
	});

	it("holds the line for a person on any other refusal", () => {
		expect(afterRefusedStart("Pick an agent to continue in.", false)).toBe(
			"hold",
		);
	});

	it("also fails a thread that was between two runs", () => {
		expect(afterRefusedStart("Pick an agent to continue in.", true)).toBe(
			"hold_and_fail",
		);
	});
});
