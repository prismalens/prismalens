// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeepAwake } from "./keep-awake.js";

type Power = "on-ac" | "on-battery";

class FakeMonitor {
	onBattery = false;
	private readonly handlers = new Map<Power, Set<() => void>>();
	isOnBatteryPower(): boolean {
		return this.onBattery;
	}
	on(event: Power, handler: () => void): this {
		const set = this.handlers.get(event) ?? new Set();
		set.add(handler);
		this.handlers.set(event, set);
		return this;
	}
	off(event: Power, handler: () => void): this {
		this.handlers.get(event)?.delete(handler);
		return this;
	}
	listenerCount(): number {
		return [...this.handlers.values()].reduce((n, set) => n + set.size, 0);
	}
	plug(): void {
		this.onBattery = false;
		for (const h of [...(this.handlers.get("on-ac") ?? [])]) h();
	}
	unplug(): void {
		this.onBattery = true;
		for (const h of [...(this.handlers.get("on-battery") ?? [])]) h();
	}
}

/** Ids start at 0, so a release that skips a falsy id leaks the blocker. */
class FakeBlocker {
	private next = 0;
	readonly active = new Set<number>();
	readonly started: string[] = [];
	readonly stopped: number[] = [];
	start(type: "prevent-app-suspension"): number {
		this.started.push(type);
		const id = this.next++;
		this.active.add(id);
		return id;
	}
	stop(id: number): boolean {
		this.stopped.push(id);
		return this.active.delete(id);
	}
}

describe("KeepAwake", () => {
	let dir: string;
	let path: string;
	let monitor: FakeMonitor;
	let blocker: FakeBlocker;
	const make = () => new KeepAwake(path, monitor, blocker);

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "keep-awake-"));
		path = join(dir, "keep-awake.json");
		monitor = new FakeMonitor();
		blocker = new FakeBlocker();
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("is enabled by default", () => {
		expect(make().enabled).toBe(true);
	});

	it("holds the app-suspension blocker while plugged in and working", () => {
		const keep = make();
		keep.setWorking(1);
		expect(blocker.started).toEqual(["prevent-app-suspension"]);
		expect([...blocker.active]).toEqual([0]);
	});

	it("takes no blocker while idle", () => {
		make().setWorking(0);
		expect(blocker.started).toEqual([]);
	});

	it("takes no blocker on battery while working", () => {
		monitor.onBattery = true;
		make().setWorking(2);
		expect(blocker.started).toEqual([]);
	});

	it("holds one blocker across several working turns", () => {
		const keep = make();
		keep.setWorking(1);
		keep.setWorking(3);
		keep.setWorking(2);
		expect(blocker.started).toEqual(["prevent-app-suspension"]);
		expect([...blocker.active]).toEqual([0]);
	});

	it("releases blocker id 0 when the count returns to 0", () => {
		const keep = make();
		keep.setWorking(2);
		keep.setWorking(0);
		expect(blocker.stopped).toEqual([0]);
		expect(blocker.active.size).toBe(0);
	});

	it("takes a blocker again for the next working turn after a release", () => {
		const keep = make();
		keep.setWorking(1);
		keep.setWorking(0);
		keep.setWorking(1);
		expect(blocker.started).toHaveLength(2);
		expect([...blocker.active]).toEqual([1]);
	});

	it("releases at once when unplugged mid-work", () => {
		const keep = make();
		keep.setWorking(1);
		monitor.unplug();
		expect(blocker.stopped).toEqual([0]);
		expect(blocker.active.size).toBe(0);
		expect(keep.enabled).toBe(true);
	});

	it("takes the blocker at once when plugged in mid-work", () => {
		monitor.onBattery = true;
		const keep = make();
		keep.setWorking(1);
		monitor.plug();
		expect(blocker.started).toEqual(["prevent-app-suspension"]);
		expect([...blocker.active]).toEqual([0]);
	});

	it("takes nothing on plugging in while idle", () => {
		monitor.onBattery = true;
		make();
		monitor.plug();
		expect(blocker.started).toEqual([]);
	});

	it("does not stack a second blocker when plugged in while already holding one", () => {
		const keep = make();
		keep.setWorking(1);
		monitor.plug();
		expect(blocker.started).toHaveLength(1);
	});

	it("releases when turned off mid-work and holds nothing while off", () => {
		const keep = make();
		keep.setWorking(1);
		keep.setEnabled(false);
		expect(keep.enabled).toBe(false);
		expect(blocker.stopped).toEqual([0]);

		keep.setWorking(4);
		monitor.plug();
		expect(blocker.started).toHaveLength(1);
		expect(blocker.active.size).toBe(0);
	});

	it("takes the blocker when turned back on while working", () => {
		const keep = make();
		keep.setEnabled(false);
		keep.setWorking(1);
		keep.setEnabled(true);
		expect(blocker.started).toEqual(["prevent-app-suspension"]);
		expect([...blocker.active]).toEqual([0]);
	});

	it("persists the choice in the given file across instances", () => {
		const first = make();
		first.setEnabled(false);
		expect(existsSync(path)).toBe(true);
		expect(make().enabled).toBe(false);

		first.setEnabled(true);
		expect(make().enabled).toBe(true);
	});

	it("dispose removes its power listeners and releases the blocker", () => {
		const keep = make();
		keep.setWorking(1);
		expect(monitor.listenerCount()).toBeGreaterThan(0);

		keep.dispose();
		expect(monitor.listenerCount()).toBe(0);
		expect(blocker.stopped).toEqual([0]);
		expect(blocker.active.size).toBe(0);
	});

	it("takes nothing after dispose when power changes", () => {
		monitor.onBattery = true;
		const keep = make();
		keep.setWorking(1);
		keep.dispose();
		monitor.plug();
		expect(blocker.started).toEqual([]);
	});
});
