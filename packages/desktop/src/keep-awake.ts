// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync, writeFileSync } from "node:fs";

interface Monitor {
	isOnBatteryPower(): boolean;
	on(event: "on-ac" | "on-battery", listener: () => void): void;
	off(event: "on-ac" | "on-battery", listener: () => void): void;
}

interface Blocker {
	start(type: "prevent-app-suspension"): number;
	stop(id: number): boolean;
}

export class KeepAwake {
	private id: number | undefined;
	private active = false;
	private allowed: boolean;
	private disposed = false;

	constructor(
		private readonly path: string,
		private readonly monitor: Monitor,
		private readonly blocker: Blocker,
	) {
		try {
			this.allowed = readFileSync(path, "utf8").trim() === "true";
		} catch (error) {
			this.allowed =
				error instanceof Error && "code" in error && error.code === "ENOENT";
		}
		monitor.on("on-ac", this.sync);
		monitor.on("on-battery", this.sync);
	}

	get enabled(): boolean {
		return this.allowed;
	}

	setEnabled(value: boolean): void {
		writeFileSync(this.path, JSON.stringify(value));
		this.allowed = value;
		this.sync();
	}

	setWorking(count: number): void {
		this.active = count > 0;
		this.sync();
	}

	private readonly sync = () => {
		if (
			!this.disposed &&
			this.allowed &&
			this.active &&
			!this.monitor.isOnBatteryPower()
		) {
			this.id ??= this.blocker.start("prevent-app-suspension");
		} else if (this.id !== undefined) {
			this.blocker.stop(this.id);
			this.id = undefined;
		}
	};

	dispose(): void {
		this.disposed = true;
		this.monitor.off("on-ac", this.sync);
		this.monitor.off("on-battery", this.sync);
		this.sync();
	}
}
