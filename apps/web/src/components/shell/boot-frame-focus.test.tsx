// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { useBootFrameGone } from "./AppFrame";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const BAR =
	'<a data-testid="nav-home" href="/new">Home</a><a data-testid="nav-settings" href="/settings">Settings</a>';

function App() {
	useBootFrameGone();
	return (
		<>
			<a data-testid="nav-home" href="/new">
				Home
			</a>
			<a data-testid="nav-settings" href="/settings">
				Settings
			</a>
			<main>
				<input data-testid="composer" />
			</main>
		</>
	);
}

let root: Root;
const drawApp = () => {
	root = createRoot(document.getElementById("root") as HTMLElement);
	return act(async () => root.render(<App />));
};
const at = (where: string, id: string) =>
	document.querySelector<HTMLElement>(`${where} [data-testid=${id}]`);

afterEach(() => act(async () => root.unmount()));

it("keeps the keyboard on the control it was on when the app replaces the boot frame", async () => {
	document.body.innerHTML = `<div id="root"></div><div id="boot">${BAR}</div>`;
	at("#boot", "nav-settings")?.focus();
	await drawApp();
	expect(document.getElementById("boot")).toBeNull();
	expect(document.activeElement).toBe(at("#root", "nav-settings"));
});

it("moves the keyboard to the page when a late app replaces the notice whose Reload had it", async () => {
	document.body.innerHTML =
		'<div id="root"></div><div id="boot"><button data-testid="fault-retry">Reload</button></div>';
	at("#boot", "fault-retry")?.focus();
	await drawApp();
	expect(document.getElementById("boot")).toBeNull();
	expect(document.activeElement).toBe(document.querySelector("#root main"));
});

it("moves no focus when the boot frame had none", async () => {
	document.body.innerHTML = `<div id="root"></div><div id="boot">${BAR}</div>`;
	await drawApp();
	expect(document.getElementById("boot")).toBeNull();
	expect(document.activeElement).toBe(document.body);
});
