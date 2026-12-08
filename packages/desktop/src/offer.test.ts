// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UpdateChannel } from "@prismalens/config";
import { describe, expect, it, vi } from "vitest";
import { finishDownload, offerToOpen, openUpdateOffer } from "./offer.js";
import type { Update, UpdateCheck } from "./updates.js";

const offer = (version: string, channel: UpdateChannel): Update => ({
	version,
	channel,
	url: `https://github.com/prismalens/prismalens/releases/tag/v${version}`,
});

const N9 = offer("0.9.1-nightly.20990101.9", "nightly");
const N10 = offer("0.9.1-nightly.20990101.10", "nightly");
const STABLE = offer("0.9.1", "stable");

const found = (update: Update): UpdateCheck => ({ kind: "found", update });

type Answer = {
	result: UpdateCheck;
	/** The channel saved by the time this check answers. */
	switchedTo?: UpdateChannel;
};

/** An io over scripted check answers, logging every effect in order. */
function fakeIo(saved: UpdateChannel, answers: Answer[] = []) {
	const log: unknown[][] = [];
	let channel = saved;
	return {
		log,
		io: {
			check: async (): Promise<UpdateCheck> => {
				log.push(["check"]);
				const next = answers.shift();
				if (!next) throw new Error("a check nothing scripted");
				channel = next.switchedTo ?? channel;
				return next.result;
			},
			channel: () => channel,
			publish: (update: Update | null) => {
				log.push(["publish", update]);
			},
			showNoUpdate: async (result: UpdateCheck) => {
				log.push(["showNoUpdate", result]);
			},
		},
	};
}

describe("offerToOpen", () => {
	it("returns null for no offer, without a check", async () => {
		const { io, log } = fakeIo("nightly");
		expect(await offerToOpen(null, false, io)).toBeNull();
		expect(log).toEqual([]);
	});

	it("opens an offer checked just now on the saved channel, without a check", async () => {
		const { io, log } = fakeIo("nightly");
		expect(await offerToOpen(N9, true, io)).toBe(N9);
		expect(log).toEqual([]);
	});

	it("replaces a pruned nightly with the current offer, the channel unchanged", async () => {
		const { io, log } = fakeIo("nightly", [{ result: found(N10) }]);
		expect(await offerToOpen(N9, false, io)).toBe(N10);
		expect(log).toEqual([["check"], ["publish", N10]]);
	});

	it("clears a pruned nightly's offer and says there is none", async () => {
		const { io, log } = fakeIo("nightly", [{ result: { kind: "none" } }]);
		expect(await offerToOpen(N9, false, io)).toBeUndefined();
		expect(log).toEqual([
			["check"],
			["publish", null],
			["showNoUpdate", { kind: "none" }],
		]);
	});

	it("says the check failed and leaves the published offer alone", async () => {
		const { io, log } = fakeIo("nightly", [{ result: { kind: "failed" } }]);
		expect(await offerToOpen(N9, false, io)).toBeUndefined();
		expect(log).toEqual([["check"], ["showNoUpdate", { kind: "failed" }]]);
	});

	it("looks again when the channel changed since an offer was checked", async () => {
		const { io, log } = fakeIo("stable", [{ result: found(STABLE) }]);
		expect(await offerToOpen(N9, true, io)).toBe(STABLE);
		expect(log).toEqual([["check"], ["publish", STABLE]]);
	});

	it("checks again when the channel flips during a check", async () => {
		const { io, log } = fakeIo("nightly", [
			{ result: found(N10), switchedTo: "stable" },
			{ result: found(STABLE) },
		]);
		expect(await offerToOpen(N9, false, io)).toBe(STABLE);
		expect(log).toEqual([
			["check"],
			["publish", N10],
			["check"],
			["publish", STABLE],
		]);
	});

	it("gives up as failed after 3 checks that each met a channel flip", async () => {
		const { io, log } = fakeIo("nightly", [
			{ result: found(N10), switchedTo: "stable" },
			{ result: found(STABLE), switchedTo: "nightly" },
			{ result: found(N10), switchedTo: "stable" },
		]);
		expect(await offerToOpen(N9, false, io)).toBeUndefined();
		expect(log).toEqual([
			["check"],
			["publish", N10],
			["check"],
			["publish", STABLE],
			["check"],
			["publish", N10],
			["showNoUpdate", { kind: "failed" }],
		]);
	});
});

it("opens the current native release before quitting on newer-workspace recovery", async () => {
	const native = { ...STABLE, download: new Promise<never>(() => {}) };
	const { io, log } = fakeIo("stable", [{ result: found(native) }]);
	await openUpdateOffer(native, false, {
		...io,
		action: () => ({ kind: "download", label: "Download", url: "https://github.com/prismalens/prismalens/releases" }),
		showSource: async (label) => { log.push(["source", label]); },
		showCommand: async (command) => { log.push(["command", command]); return false; },
		copyCommand: (command) => { log.push(["copy", command]); },
		openExternal: async (url) => { log.push(["open", url]); },
	}, () => { log.push(["quit"]); });
	expect(log).toEqual([["check"], ["publish", native], ["open", STABLE.url], ["quit"]]);
});

it("refreshes the offer instead of copying a command for a channel changed during the dialog", async () => {
	let channel: "nightly" | "stable" = "nightly";
	const copyCommand = vi.fn();
	const showCommand = vi.fn(async (command: string) => {
		if (command === "nightly command") channel = "stable";
		return true;
	});
	const check = vi.fn(async () => found(STABLE));
	await openUpdateOffer(N10, true, {
		channel: () => channel,
		check,
		publish: vi.fn(),
		showNoUpdate: vi.fn(),
		action: (offer) => ({ kind: "command", command: `${offer?.channel} command` }),
		showCommand,
		copyCommand,
		showSource: vi.fn(),
		openExternal: vi.fn(),
	});
	expect(check).toHaveBeenCalledTimes(1);
	expect(showCommand.mock.calls.map(([command]) => command)).toEqual(["nightly command", "stable command"]);
	expect(copyCommand.mock.calls).toEqual([["stable command"]]);
});

it("retains the downloaded offer's release link and explains how to retry a failed manual download", async () => {
	const log: unknown[][] = [];
	await finishDownload({ ...N10, download: Promise.resolve(null) }, {
		isCurrent: () => true,
		publish: (offer) => { log.push(["publish", offer]); },
		stage: () => { log.push(["stage"]); },
		showFailure: (message, detail) => { log.push(["failure", message, detail]); },
	});
	expect(log).toEqual([
		["publish", N10],
		["failure", "Couldn't download PrismaLens 0.9.1-nightly.20990101.10", "Try Check for Updates again or open the release from the tray."],
	]);
});
