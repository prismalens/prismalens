// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { previews } from "@prismalens/wire/config/previews";
import { Logger } from "../logger/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewLines, readPreview } from "./preview-state.js";
import { PreviewError, PreviewsService } from "./previews.service.js";
import { startService } from "../../../test/support/running.js";

const entry = (id: string, label: string) => ({
	kind: "preview" as const,
	id,
	label,
	sentence: "Try it.",
	turnedOff: { says: "Nothing is lost." },
	leaves: { when: "it is finished" },
});
previews.contribute("a test", [entry("alpha", "Alpha"), entry("beta", "Beta")]);
const ALPHA = "alpha" as never;
const BETA = "beta" as never;

/** Settings in memory; `failing` makes every read throw. */
function database(rows: Record<string, string> = {}) {
	const db = {
		rows,
		failing: false,
		setting: {
			findUnique: async ({ where }: { where: { key: string } }) => {
				if (db.failing) throw new Error("disk I/O error");
				const value = rows[where.key];
				return value === undefined ? null : { value };
			},
			upsert: async ({ where, update }: { where: { key: string }; update: { value: string } }) => {
				rows[where.key] = update.value;
			},
		},
	};
	return db;
}
let db: ReturnType<typeof database>;
let service: PreviewsService;
let log: string[];
const fresh = (rows?: Record<string, string>) => {
	db = database(rows);
	service = new PreviewsService(db as never);
	log = [];
};
const follower = (name: string, fails: { start?: boolean; stop?: boolean } = {}) => ({
	start: async () => {
		log.push(`${name} start`);
		if (fails.start) throw new Error("port_taken");
	},
	stop: async () => {
		log.push(`${name} stop`);
		if (fails.stop) throw new Error("still running");
	},
});
const alpha = async () => (await service.list()).find((p) => p.id === "alpha");
const refused = (work: Promise<unknown>) =>
	work.then(
		() => "it was not refused",
		(e: unknown) => (e instanceof PreviewError ? `${e.code}: ${e.message}` : String(e)),
	);

/** What the log said since the last look. A test that leaves a line unread fails. */
let logged: string[] = [];
const said = () => logged.splice(0);
const UNREADABLE = "Preview alpha is off: its switch can't be read";

beforeEach(() => {
	fresh();
	logged = [];
	vi.spyOn(Logger.prototype, "error").mockImplementation((message) => {
		logged.push(String(message));
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	expect(said()).toEqual([]);
});

describe("a preview's switch", () => {
	it.each([
		["never set", {}, false, "unset", []],
		["on", { "preview.alpha": "true" }, false, "on", []],
		["off", { "preview.alpha": "false" }, false, "off", []],
		["holding something else", { "preview.alpha": "TRUE" }, false, "unreadable", [UNREADABLE]],
		["behind a read that fails", { "preview.alpha": "true" }, true, "unreadable", [UNREADABLE]],
	])("reads one %s", async (_, rows, failing, state, lines) => {
		fresh(rows);
		db.failing = failing;
		expect(await service.state(ALPHA)).toBe(state);
		expect(said()).toEqual(lines);
		expect(await service.isOn(ALPHA)).toBe(state === "on");
		expect(said()).toEqual(lines);
	});

	it("tells its caller about a read that failed, and not about one never set", async () => {
		const failed = vi.fn();
		await readPreview(db, "alpha", failed);
		expect(failed).not.toHaveBeenCalled();
		db.failing = true;
		await readPreview(db, "alpha", failed);
		expect(failed.mock.calls).toEqual([[new Error("disk I/O error")]]);
	});

	it("reads one this build does not list as unset, whatever is stored", async () => {
		fresh({ "preview.gone": "true" });
		expect(await readPreview(db, "gone")).toBe("unset");
	});
});

it("links no issue for a preview that names none", async () => {
	expect((await alpha())?.issue).toBeNull();
});

describe("what a preview keeps running", () => {
	it("starts when it is turned on, once, and stops when it is turned off", async () => {
		service.follow(ALPHA, follower("door"));
		await service.set("alpha", true);
		await service.set("alpha", true);
		expect(log).toEqual(["door start"]);
		await service.set("alpha", false);
		expect(log).toEqual(["door start", "door stop"]);
		expect(await alpha()).toMatchObject({ on: false, problem: null });
	});

	it("goes back to off, stops what began and says so when it can't start", async () => {
		service.follow(ALPHA, follower("first"));
		service.follow(ALPHA, follower("door", { start: true }));
		expect(await refused(service.set("alpha", true))).toBe(
			"INTERNAL_SERVER_ERROR: Alpha couldn't start, so it is off.",
		);
		expect(said()).toEqual(["Preview alpha did not start"]);
		expect(log).toEqual(["first start", "door start", "first stop", "door stop"]);
		expect(db.rows).toEqual({ "preview.alpha": "false" });
		expect(await alpha()).toMatchObject({ on: false, problem: null });
	});

	it("stays off, stops the rest and names what still runs when one can't stop", async () => {
		service.follow(ALPHA, follower("command", { stop: true }));
		service.follow(ALPHA, follower("door"));
		await service.set("alpha", true);
		log = [];
		expect(await refused(service.set("alpha", false))).toBe(
			"INTERNAL_SERVER_ERROR: Alpha is off, but part of it is still running. Restart PrismaLens to end it.",
		);
		expect(said()).toEqual(["Preview alpha did not stop"]);
		expect(log).toEqual(["command stop", "door stop"]);
		expect(db.rows).toEqual({ "preview.alpha": "false" });
		expect(await alpha()).toMatchObject({ on: false, problem: "not_stopped" });
	});

	it.each([
		["on", "true", ["door start"]],
		["off, to end what a quit left behind", "false", ["door stop"]],
	])("at start-up runs what one %s needs", async (_, value, ran) => {
		fresh({ "preview.alpha": value });
		service.follow(ALPHA, follower("door"));
		await startService(service);
		expect(log).toEqual(ran);
	});

	it("lets PrismaLens start when one can't, still on, and says it didn't start", async () => {
		fresh({ "preview.alpha": "true" });
		service.follow(ALPHA, follower("door", { start: true }));
		await startService(service);
		expect(said()).toEqual(["Preview alpha did not start or stop cleanly"]);
		expect(await alpha()).toMatchObject({ on: true, problem: "not_started" });
	});

	it("leaves running work alone when the switch can't be read", async () => {
		service.follow(ALPHA, follower("door"));
		await service.set("alpha", true);
		db.failing = true;
		await service.reconcile();
		expect(said()).toEqual([UNREADABLE]);
		expect(log).toEqual(["door start"]);
	});

	it("stops after the settings were wiped", async () => {
		service.follow(ALPHA, follower("door"));
		await service.set("alpha", true);
		delete db.rows["preview.alpha"];
		await service.reconcile();
		expect(log).toEqual(["door start", "door stop"]);
	});

	it("stops the work when the switch can't be read back after it was saved", async () => {
		service.follow(ALPHA, follower("door"));
		await service.set("alpha", true);
		db.failing = true;
		const after = await service.set("alpha", false);
		// The answer lists every preview, and none can be read.
		expect(said().sort()).toEqual([
			UNREADABLE,
			"Preview beta is off: its switch can't be read",
			"Preview choose-repositories is off: its switch can't be read",
			"Preview connected-apps is off: its switch can't be read",
			"Preview message-queue is off: its switch can't be read",
			"Preview paired-hosts is off: its switch can't be read",
			"Preview sideways-questions is off: its switch can't be read",
		]);
		expect(log).toEqual(["door start", "door stop"]);
		expect(db.rows).toEqual({ "preview.alpha": "false" });
		expect(after.find((p) => p.id === "alpha")).toMatchObject({ on: false, problem: "unreadable" });
	});

	it("turns one off while another is still starting", async () => {
		let opened = () => {};
		service.follow(BETA, follower("beta"));
		await service.set("beta", true);
		service.follow(ALPHA, {
			start: () =>
				new Promise<void>((done) => {
					opened = done;
				}),
			stop: () => {},
		});
		const on = service.set("alpha", true);
		const off = service.set("beta", false).then(() => log.push("beta is off"));
		await vi.waitFor(() => expect(log).toEqual(["beta start", "beta stop", "beta is off"]));
		expect(db.rows["preview.beta"]).toBe("false");
		opened();
		await Promise.all([on, off]);
	});

	it("moves one switch at a time, in the order pressed", async () => {
		let opened = () => {};
		service.follow(ALPHA, {
			start: () => {
				log.push("start");
				return new Promise<void>((done) => {
					opened = done;
				});
			},
			stop: () => void log.push("stop"),
		});
		const on = service.set("alpha", true);
		const off = service.set("alpha", false);
		await vi.waitFor(() => expect(log).toEqual(["start"]));
		opened();
		await Promise.all([on, off]);
		expect(log).toEqual(["start", "stop"]);
		expect(db.rows).toEqual({ "preview.alpha": "false" });
	});
});

describe("a wipe of the settings", () => {
	const wipe = async () => {
		for (const key of Object.keys(db.rows)) delete db.rows[key];
		return "wiped";
	};

	it("stops what the lost switches kept running, and answers what the wipe did", async () => {
		service.follow(ALPHA, follower("door"));
		await service.set("alpha", true);
		expect(await service.whileWiping(wipe)).toBe("wiped");
		expect(log).toEqual(["door start", "door stop"]);
	});

	it("stops it too when the wipe fails after the switches went, and passes the failure on", async () => {
		service.follow(ALPHA, follower("door"));
		await service.set("alpha", true);
		const failing = service.whileWiping(async () => {
			await wipe();
			throw new Error("a file is in use");
		});
		expect(await refused(failing)).toBe("Error: a file is in use");
		expect(log).toEqual(["door start", "door stop"]);
	});

	it("refuses a press still waiting when it began, so nothing turns on after it", async () => {
		let opened = () => {};
		service.follow(ALPHA, {
			start: () => {
				log.push("start");
				return new Promise<void>((done) => {
					opened = done;
				});
			},
			stop: () => void log.push("stop"),
		});
		const first = service.set("alpha", true);
		await vi.waitFor(() => expect(log).toEqual(["start"]));
		const waiting = refused(service.set("alpha", true));
		const wiped = service.whileWiping(wipe);
		opened();
		await Promise.all([first, wiped]);
		expect(await waiting).toBe("CONFLICT: PrismaLens was being reset, so Alpha didn't change. Try again.");
		expect(log).toEqual(["start", "stop"]);
		expect(db.rows).toEqual({});
	});
});

describe("what pl doctor says about previews", () => {
	it("names the ones that are on", async () => {
		fresh({ "preview.beta": "true" });
		expect(await previewLines(db)).toEqual(["Previews on: Beta"]);
	});

	it("names the ones whose switch can't be read", async () => {
		fresh({ "preview.beta": "?" });
		expect(await previewLines(db)).toEqual([
			"Previews on: none",
			"Previews off, their switch can't be read: Beta",
		]);
	});
});
