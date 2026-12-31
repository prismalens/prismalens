// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UpdateChannel } from "prismalens/host/config";
import { describe, expect, it, vi } from "vitest";
import {
	createUpdateSession,
	finishDownload,
	offerToOpen,
	openUpdateOffer,
	scheduledUpdate,
} from "./offer.js";
import type { DownloadedUpdate, Update, UpdateCheck } from "./updates.js";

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

describe("createUpdateSession", () => {
	const deferred = <T>() => {
		let resolve!: (value: T) => void;
		const promise = new Promise<T>((done) => {
			resolve = done;
		});
		return { promise, resolve };
	};
	const settle = () => new Promise<void>((done) => setImmediate(done));
	const downloaded = (): DownloadedUpdate => ({
		restart: () => {},
		setInstallOnQuit: () => {},
	});
	const pendingOffer = () => {
		const download = deferred<DownloadedUpdate | null>();
		const update: Update = { ...N10, download: download.promise };
		return { download, update };
	};
	function setup(check: () => Promise<UpdateCheck>) {
		const state = { channel: "nightly" as UpdateChannel, quitting: false };
		const io = {
			channel: () => state.channel,
			check: vi.fn(check),
			stage: vi.fn<(offer: Update, download: DownloadedUpdate) => void>(),
			publish: vi.fn<(offer: Update | null) => void>(),
			quitting: () => state.quitting,
		};
		return { state, io, session: createUpdateSession(io) };
	}

	it("goes idle, checking, downloading, ready, settling at discovery and staging once", async () => {
		const metadata = deferred<UpdateCheck>();
		const { download, update } = pendingOffer();
		const { io, session } = setup(() => metadata.promise);
		expect(session.status()).toEqual({ phase: "idle", channel: "nightly" });

		const run = session.run();
		expect(session.status()).toEqual({ phase: "checking", channel: "nightly" });

		metadata.resolve(found(update));
		expect(await run).toEqual(found(update));
		expect(session.status()).toEqual({
			phase: "downloading",
			channel: "nightly",
			version: N10.version,
		});
		expect(io.stage).not.toHaveBeenCalled();

		const file = downloaded();
		download.resolve(file);
		await settle();
		expect(session.status()).toEqual({
			phase: "ready",
			channel: "nightly",
			version: N10.version,
		});
		expect(io.stage.mock.calls).toEqual([[update, file]]);
	});

	it("shares one check between concurrent runs and does not check again while downloading", async () => {
		const metadata = deferred<UpdateCheck>();
		const { download, update } = pendingOffer();
		const { io, session } = setup(() => metadata.promise);

		const first = session.run();
		const second = session.run();
		metadata.resolve(found(update));
		expect(await first).toEqual(found(update));
		expect(await second).toEqual(found(update));
		expect(io.check).toHaveBeenCalledTimes(1);

		expect(await session.run()).toEqual(found(update));
		expect(io.check).toHaveBeenCalledTimes(1);

		download.resolve(downloaded());
		await settle();
		expect(io.stage).toHaveBeenCalledTimes(1);
	});

	it("reports a failed scheduled download once when manual checks join it", async () => {
		const { download, update } = pendingOffer();
		const { io, session } = setup(async () => found(update));
		const report = vi.fn();
		await session.run();
		await session.run(report);
		await session.run(report);
		download.resolve(null);
		await settle();
		expect(io.check).toHaveBeenCalledTimes(1);
		expect(report.mock.calls).toEqual([
			[
				`Couldn't download PrismaLens ${N10.version}`,
				"Try Check for Updates again or open the release from the tray.",
			],
		]);
	});

	const notifyOnly = async () => ({
		checkForUpdates: true,
		autoInstall: "notify",
		update: { check: "checked" },
	});

	it("replaces a failed check with the version found by Notify me", async () => {
		const { session } = setup(async () => ({ kind: "failed", reason: "Offline" }));
		await session.run();
		expect(session.status().reason).toBe("Offline");
		const metadata = vi.fn(async () => found(N10));
		expect(await session.scheduled(notifyOnly, metadata)).toEqual(found(N10));
		expect(metadata).toHaveBeenCalledTimes(1);
		expect(session.status()).toEqual({ phase: "idle", channel: "nightly", version: N10.version });
	});

	it("keeps a failed download when Notify me later finds no update", async () => {
		const { download, update } = pendingOffer();
		const { session } = setup(async () => found(update));
		await session.run();
		download.resolve(null);
		await settle();
		await session.scheduled(notifyOnly, async () => ({ kind: "none" }));
		expect(session.status()).toEqual({
			phase: "failed", channel: "nightly", version: N10.version,
			reason: `Could not download PrismaLens ${N10.version}.`,
		});
	});

	it("reports current when there is no update", async () => {
		const { io, session } = setup(async () => ({ kind: "none" }));
		expect(await session.run()).toEqual({ kind: "none" });
		expect(session.status()).toEqual({ phase: "current", channel: "nightly" });
		expect(io.stage).not.toHaveBeenCalled();
	});

	it("reports failed metadata with its reason and checks again on retry", async () => {
		const failure: UpdateCheck = {
			kind: "failed",
			reason: "Invalid update signature.",
		};
		const { io, session } = setup(async () => failure);
		io.check.mockResolvedValueOnce(failure);
		io.check.mockResolvedValueOnce({ kind: "none" });

		expect(await session.run()).toEqual(failure);
		expect(session.status()).toEqual({
			phase: "failed",
			channel: "nightly",
			reason: "Invalid update signature.",
		});

		expect(await session.run()).toEqual({ kind: "none" });
		expect(io.check).toHaveBeenCalledTimes(2);
		expect(session.status()).toEqual({ phase: "current", channel: "nightly" });
	});

	it("reports a null download as failed, publishes the manual fallback and allows a retry", async () => {
		const failing = pendingOffer();
		const retried = pendingOffer();
		const { io, session } = setup(async () => found(retried.update));
		io.check.mockResolvedValueOnce(found(failing.update));

		await session.run();
		failing.download.resolve(null);
		await settle();
		expect(session.status()).toEqual({
			phase: "failed",
			channel: "nightly",
			version: N10.version,
			reason: `Could not download PrismaLens ${N10.version}.`,
		});
		expect(io.publish.mock.lastCall).toStrictEqual([N10]);
		expect(io.stage).not.toHaveBeenCalled();

		await session.run();
		expect(io.check).toHaveBeenCalledTimes(2);
		const file = downloaded();
		retried.download.resolve(file);
		await settle();
		expect(session.status()).toEqual({
			phase: "ready",
			channel: "nightly",
			version: N10.version,
		});
		expect(io.stage.mock.calls).toEqual([[retried.update, file]]);
	});

	it("hides a download for a channel switched away from and never stages it", async () => {
		const { download, update } = pendingOffer();
		const { state, io, session } = setup(async () => found(update));
		await session.run();

		state.channel = "stable";
		expect(session.status()).toEqual({ phase: "idle", channel: "stable" });

		download.resolve(downloaded());
		await settle();
		expect(io.stage).not.toHaveBeenCalled();
		expect(session.status()).toEqual({ phase: "idle", channel: "stable" });
	});

	it("does not stage a download that finishes while quitting", async () => {
		const { download, update } = pendingOffer();
		const { state, io, session } = setup(async () => found(update));
		await session.run();

		state.quitting = true;
		download.resolve(downloaded());
		await settle();
		expect(io.stage).not.toHaveBeenCalled();
	});
});

describe("scheduledUpdate", () => {
	type About = {
		checkForUpdates: boolean;
		autoInstall: "idle" | "notify";
		update: { disabledBy: string | null; check: string };
	};
	const about = (patch: Partial<About> = {}): About => ({
		checkForUpdates: true,
		autoInstall: "idle",
		update: { disabledBy: null, check: "enabled" },
		...patch,
	});
	const checker = () => {
		const result = found(N10);
		const check = vi.fn(async (_download: boolean) => result);
		return { result, check };
	};

	it.each([
		["the saved setting is Never check", about({ checkForUpdates: false })],
		["updates are disabled by something", about({ update: { disabledBy: "environment", check: "enabled" } })],
		["the update check is disabled", about({ update: { disabledBy: null, check: "disabled" } })],
	])("returns null without a check when %s", async (_name, saved) => {
		const { check } = checker();
		expect(await scheduledUpdate(async () => saved, check)).toBeNull();
		expect(check.mock.calls).toEqual([]);
	});

	it("returns null without a check when the saved settings cannot be read", async () => {
		const { check } = checker();
		const readAbout = async (): Promise<About> => {
			throw new Error("unreadable");
		};
		expect(await scheduledUpdate(readAbout, check)).toBeNull();
		expect(check.mock.calls).toEqual([]);
	});

	it.each([
		["notify", false],
		["idle", true],
	] as const)("checks once on %s with download %s and returns the result", async (autoInstall, download) => {
		const { result, check } = checker();
		expect(await scheduledUpdate(async () => about({ autoInstall }), check)).toBe(result);
		expect(check.mock.calls).toEqual([[download]]);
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
