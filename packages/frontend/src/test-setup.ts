// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The app loads the registry and the markdown renderer after a page's first content
// (#1101 category 12); a unit test renders in one pass, so it starts with both.
// The menus' Radix half too: warm in the module cache, a test's act sees its lazy load resolve.
import "@/components/kit/MenuImpl";
import "@/components/kit/PopoverImpl";
import "@/components/kit/SurfaceMenus";
import { afterAll, afterEach, beforeAll } from "vitest";
import * as registry from "@/components/kit/registry";
import { primeRegistry } from "@/components/kit/registry-load";
import { primeHintTip } from "@/components/shared/Hint";
import * as hintTip from "@/components/shared/HintTip";
import { alertDialogImpl } from "@/components/ui/alert-dialog";
import { dialogImpl } from "@/components/ui/dialog";
import { primeMarkdown } from "@/lib/markdown-render";
import * as markdown from "@/lib/markdown-render-impl";

primeRegistry(registry);
primeMarkdown(markdown);
primeHintTip(hintTip);
// The dialogs' Radix half and the picker's list load after a test file's own mocks apply.
beforeAll(async () => {
	try {
		dialogImpl.prime(await import("@/components/ui/dialog-impl"));
		alertDialogImpl.prime(await import("@/components/ui/alert-dialog-impl"));
		const { pickerList } = await import("@/components/kit/Picker");
		pickerList.prime(await import("@/components/kit/PickerList"));
	} catch {
		// A file that mocks React whole draws no dialog; its load fails harmlessly.
	}
});

// Every file renders under act, so React must know it runs in a test (#1392).
(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
// A file that turns that off again fails rather than printing React's warning.
const actWarnings: string[] = [];
const consoleError = console.error;
console.error = (...args: unknown[]) => {
	if (String(args[0]).includes("not configured to support act"))
		actWarnings.push(String(args[0]));
	consoleError(...args);
};
const checkAct = () => {
	const seen = actWarnings.splice(0);
	if (seen.length)
		throw new Error(
			`React ran outside an act environment: set IS_REACT_ACT_ENVIRONMENT (${seen.length}x)`,
		);
};
afterEach(checkAct);
afterAll(checkAct);

// A unit test has no API: a request to the page's origin fails the test that made it (#1154).
if (typeof window !== "undefined") {
	const strays: string[] = [];
	const passThrough = globalThis.fetch;
	globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(
			input instanceof Request ? input.url : String(input),
			window.location.href,
		);
		if (url.origin !== window.location.origin) return passThrough(input, init);
		strays.push(url.href);
		return Promise.reject(new TypeError(`unit tests have no API: ${url.href}`));
	}) as typeof fetch;
	const check = () => {
		const seen = strays.splice(0);
		if (seen.length)
			throw new Error(
				`The test asked the API, which a unit test must mock: ${seen.join(", ")}`,
			);
	};
	afterEach(check);
	afterAll(check);
}
// The presenter's one slot outlives a test; a failure left in it would hide the next test's confirmation.
afterEach(async () => (await import("@/lib/feedback")).resetFeedback());
