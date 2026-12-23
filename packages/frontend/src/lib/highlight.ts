// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useState } from "react";

/** Above this, text stays plain: colouring runs on the page's own thread. */
const COLOUR_UP_TO = 30_000;

/** A coloured stretch of the text it was made from. */
export interface Paint {
	from: number;
	to: number;
	color?: string;
}

type Mode = "dark" | "light";

async function paint(
	text: string,
	from: { lang?: string; path?: string },
	mode: Mode,
): Promise<Paint[] | null> {
	const [diffs, { DIFF_THEMES }] = await Promise.all([
		import("@pierre/diffs"),
		import("@/components/thread/diff/diff-themes"),
	]);
	const lang =
		from.lang ?? diffs.getFiletypeFromFileName(from.path ?? "") ?? "text";
	if (lang === "text") return null;
	const theme = DIFF_THEMES[mode];
	const highlighter = await diffs.getSharedHighlighter({
		themes: [theme],
		langs: [lang],
		// The app's CSP blocks WebAssembly.
		preferredHighlighter: "shiki-js",
	});
	const { tokens } = highlighter.codeToTokens(text, { lang, theme });
	return tokens.flat().map((t) => ({
		from: t.offset,
		to: t.offset + t.content.length,
		color: t.color,
	}));
}

/** The text's colours once they are ready; null keeps it plain, which is also what a failure does. */
export function usePaint(
	text: string,
	from: { lang?: string; path?: string },
	mode: Mode,
): readonly Paint[] | null {
	const { lang, path } = from;
	const [done, setDone] = useState<{ key: string; paint: Paint[] } | null>(
		null,
	);
	const key = `${mode}:${lang ?? path}:${text}`;
	const small = text.length <= COLOUR_UP_TO && !!(lang ?? path);
	useEffect(() => {
		if (!small) return;
		let live = true;
		paint(text, { lang, path }, mode).then(
			(p) => live && p && setDone({ key, paint: p }),
			() => {},
		);
		return () => {
			live = false;
		};
	}, [small, text, lang, path, mode, key]);
	return done?.key === key ? done.paint : null;
}

/** Which shell a command is written for, from its own words. */
export function shellLang(command: string): "powershell" | "bash" {
	return /\$env:|\b(?:Get|Set|New|Remove|Select|Where|ForEach|Start|Stop|Test|Write|Out)-[A-Z]\w+/.test(
		command,
	)
		? "powershell"
		: "bash";
}
