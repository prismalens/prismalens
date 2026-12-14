// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	alive,
	controller,
	until,
} from "../../../scripts/lib/desktop-control.mjs";

function restored(actual, saved) {
	assert.equal(actual.x, saved.x);
	assert.equal(actual.y, saved.y);
	// Windows frame rounding at fractional scale: one rounding of the first saved size.
	const tolerance = process.platform === "win32" ? 3 : 0;
	for (const key of ["width", "height"]) {
		assert.ok(
			Math.abs(actual[key] - saved[key]) <= tolerance,
			`${key}: saved ${saved[key]}, restored ${actual[key]}`,
		);
	}
}

export async function smokeLifecycle(executable, workspace) {
	const dir = mkdtempSync(join(tmpdir(), "pl-lifecycle-"));
	const control = controller(dir);
	const lock = join(workspace, "run", "prismalens.lock");
	const profile = join(workspace, "desktop");
	const file = join(profile, "window-state.json");
	const stored = () => JSON.parse(readFileSync(file, "utf8"));
	const launch = () =>
		spawn(executable, [], {
			env: {
				...process.env,
				PRISMALENS_HOME: workspace,
				PRISMALENS_TELEMETRY: "off",
				PRISMALENS_UPDATE_CHECK: "off",
				ELECTRON_RUN_AS_NODE: undefined,
				PRISMALENS_DESKTOP_SMOKE_CONTROL: dir,
			},
			stdio: "inherit",
		});
	const state = () => control.call({ op: "window-state" });
	const poll = (pid, what) =>
		control.event(
			(event) =>
				event.pid === pid && event.kind === "tick" && event.status === 200,
			what,
			35_000,
			control.events().length,
		);
	const visible = () =>
		until(
			async () => {
				const current = await state();
				return current.visible && current.windows === 1 && current;
			},
			"one visible main window",
			30_000,
		);
	const start = async () => {
		const child = launch();
		await control.event(
			(event) => event.pid === child.pid && event.kind === "ready",
			"desktop ready",
			120_000,
		);
		const current = await visible();
		assert.equal(realpathSync(current.profile), realpathSync(profile));
		assert.ok(current.tray && current.backend && alive(current.backend));
		assert.ok(existsSync(lock));
		return { child, ...current };
	};
	const quit = async ({ child, backend }) => {
		control.send({ op: "quit" });
		await until(
			() => child.exitCode !== null && !alive(backend) && !existsSync(lock),
			"Quit to stop the shell and backend and release the lock",
			45_000,
		);
		assert.equal(child.exitCode, 0);
	};
	try {
		const first = await start();
		await control.call({ op: "open-settings" });
		await until(
			async () => {
				const url = await control.call({ op: "url" });
				return (
					url &&
					new URL(url).pathname.startsWith("/settings") &&
					/Appearance/.test(await control.call({ op: "text" }))
				);
			},
			"Settings to render",
			30_000,
		);
		await control.call({ op: "resize-window" });
		const resized = await visible();
		assert.notDeepEqual(resized.bounds, first.bounds);
		await control.call({ op: "close-window" });
		await until(
			async () => (await state()).windows === 0,
			"Close to remove the window",
			15_000,
		);
		const closed = await state();
		const persistedBounds = () => {
			const { x, y, width, height } = stored();
			return { x, y, width, height };
		};
		const persisted = persistedBounds();
		assert.deepEqual(persisted, resized.bounds);
		assert.equal(closed.backend, first.backend);
		assert.equal(closed.tray, true);
		await poll(first.child.pid, "tray poll after Close");
		const duplicate = launch();
		await until(() => duplicate.exitCode !== null, "duplicate to exit", 30_000);
		assert.equal(duplicate.exitCode, 0);
		const reopened = await visible();
		assert.equal(first.child.exitCode, null);
		assert.equal(reopened.backend, first.backend);
		restored(reopened.bounds, resized.bounds);
		console.log(
			`Close kept tray and backend ${first.backend}; duplicate reopened one window in ${first.child.pid}`,
		);
		await poll(first.child.pid, "tray poll after duplicate launch");
		await quit(first);
		const saved = stored();
		if (process.platform === "win32")
			assert.deepEqual(persistedBounds(), persisted);
		const next = await start();
		assert.deepEqual(next.bounds, reopened.bounds);
		await poll(next.child.pid, "tray poll after restart");
		await quit(next);
		writeFileSync(file, JSON.stringify({ ...saved, x: 100_000, y: 100_000 }));
		const recovered = await start();
		await poll(recovered.child.pid, "tray poll after recovery");
		await quit(recovered);
		const display = stored().displayBounds;
		const overlaps = (start, size) =>
			Math.min(
				recovered.bounds[start] + recovered.bounds[size],
				display[start] + display[size],
			) > Math.max(recovered.bounds[start], display[start]);
		assert.ok(
			overlaps("x", "width") && overlaps("y", "height"),
			`recovered ${JSON.stringify(recovered.bounds)} misses display ${JSON.stringify(display)}`,
		);
		console.log(
			"Settings, profile, Quit and restored bounds verified",
			next.bounds,
		);
	} catch (error) {
		control.send({ op: "quit" });
		throw error;
	}
}
