// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FolderAppId } from "@prismalens/contracts";
import {
	siApple,
	siCursor,
	siGitforwindows,
	siGnometerminal,
	siIterm2,
	siJetbrains,
	siKde,
	siSublimetext,
	siZedindustries,
} from "simple-icons";
import { brandOf } from "@/assets/brands";
import { Logo } from "@/components/agent/AgentMark";

/** simple-icons: CC0 paths, trademarks of their owners, shown only to name the app. Null paints in the text color. */
const PATHS: Partial<
	Record<FolderAppId, { path: string; color: string | null }>
> = {
	cursor: { path: siCursor.path, color: null },
	zed: { path: siZedindustries.path, color: `#${siZedindustries.hex}` },
	jetbrains: { path: siJetbrains.path, color: null },
	sublime: { path: siSublimetext.path, color: `#${siSublimetext.hex}` },
	"git-bash": { path: siGitforwindows.path, color: `#${siGitforwindows.hex}` },
	"macos-terminal": { path: siApple.path, color: null },
	iterm2: { path: siIterm2.path, color: null },
	"gnome-terminal": { path: siGnometerminal.path, color: null },
	konsole: { path: siKde.path, color: `#${siKde.hex}` },
};

/** An app's own logo, as wide as a menu's icon. */
export function AppMark({ id }: { id: FolderAppId }) {
	const mark = PATHS[id];
	if (!mark) {
		const brand = brandOf(id);
		return brand ? (
			<Logo integration brand={brand} className="size-3.5" />
		) : null;
	}
	return (
		<svg
			aria-hidden
			viewBox="0 0 24 24"
			className="size-3.5 shrink-0 text-text-1"
			fill={mark.color ?? "currentColor"}
			data-brand-mark={id}
		>
			<path d={mark.path} />
		</svg>
	);
}
