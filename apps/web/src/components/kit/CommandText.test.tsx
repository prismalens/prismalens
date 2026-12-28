// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeAll, expect, it } from "vitest";
import { DIFF_THEMES } from "@/components/thread/diff/diff-themes";
import { renderWithApp, renderWithAppSync } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { CommandText } from "./CommandText";

const COMMAND =
	'kubectl get pods -n prod --since 2h | grep "api  server"\necho done';

// The first load of the highlighter is slow: no single case pays for it.
beforeAll(async () => {
	const { getSharedHighlighter } = await import("@pierre/diffs");
	await getSharedHighlighter({
		themes: Object.values(DIFF_THEMES),
		langs: ["bash"],
		preferredHighlighter: "shiki-js",
	});
}, 300_000);

const coloured = (box: Element) =>
	box.querySelectorAll('span[style*="color"]').length > 0;

it.each([
	["whole", undefined, undefined, COMMAND],
	["cut from the start", undefined, 20, COMMAND.slice(0, 20)],
	["cut to the end", 20, undefined, COMMAND.slice(20)],
	["cut on both sides", 8, 31, COMMAND.slice(8, 31)],
])(
	"reads exactly as written, before and after its colours, %s",
	async (_case, from, to, text) => {
		const app = renderWithAppSync(
			<CommandText text={COMMAND} lang="bash" from={from} to={to} />,
		);
		expect(app.container.textContent).toBe(text);
		expect(coloured(app.container)).toBe(false);
		await waitForUi(() => expect(coloured(app.container)).toBe(true));
		expect(app.container.textContent).toBe(text);
	},
);

it("stays plain with no language, while the same text in bash takes colours", async () => {
	const plain = await renderWithApp(<CommandText text={COMMAND} lang={null} />);
	const bash = await renderWithApp(<CommandText text={COMMAND} lang="bash" />);
	await waitForUi(() => expect(coloured(bash.container)).toBe(true));
	expect(plain.container.textContent).toBe(COMMAND);
	expect(coloured(plain.container)).toBe(false);
});
