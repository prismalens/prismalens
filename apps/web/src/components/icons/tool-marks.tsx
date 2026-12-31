// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	siBun,
	siDocker,
	siGo,
	siNodedotjs,
	siNpm,
	siPnpm,
	siPython,
	siRust,
	siTerraform,
	siYarn,
} from "simple-icons";
import { TerminalSign } from "@/components/kit/signs";
import { cn } from "@/lib/utils";

/** By a command's first word. simple-icons: CC0 paths, trademarks of their owners, shown only to name the tool. */
const TOOLS: Record<string, { path: string; hex: string }> = {
	pnpm: siPnpm,
	npm: siNpm,
	npx: siNpm,
	yarn: siYarn,
	bun: siBun,
	bunx: siBun,
	node: siNodedotjs,
	docker: siDocker,
	python: siPython,
	python3: siPython,
	uv: siPython,
	pip: siPython,
	terraform: siTerraform,
	cargo: siRust,
	go: siGo,
};

/** The tool a command starts with; a plain terminal for any other. */
export function ToolMark({
	command,
	className,
}: {
	command: string;
	className?: string;
}) {
	const word = command.trim().split(/\s/)[0] ?? "";
	const mark = Object.hasOwn(TOOLS, word) ? TOOLS[word] : undefined;
	if (!mark)
		return (
			<TerminalSign
				aria-hidden
				className={cn("size-4 shrink-0 text-text-3", className)}
			/>
		);
	// A black brand paints in the text color, or a dark theme hides it.
	const black =
		Number.parseInt(mark.hex.slice(0, 2), 16) < 0x20 &&
		/^(.)\1*$/.test(mark.hex);
	return (
		<svg
			aria-hidden
			viewBox="0 0 24 24"
			className={cn("size-4 shrink-0", black && "text-text-1", className)}
			fill={black ? "currentColor" : `#${mark.hex}`}
			data-tool-mark={word}
		>
			<path d={mark.path} />
		</svg>
	);
}
