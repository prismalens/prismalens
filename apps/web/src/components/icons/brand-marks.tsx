// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { CODE_HOSTS, memberOf } from "@prismalens/wire/config/code-hosts";
import { siBitbucket, siGitlab, siPrometheus, siRender } from "simple-icons";
import { brandOf } from "@/assets/brands";
import { Logo } from "@/components/agent/AgentMark";
import { MARK_SIZE, type MarkSize } from "@/components/shared/mark-size";
import { cn } from "@/lib/utils";

/**
 * Integration marks from simple-icons (CC0 paths; trademarks of their owners,
 * shown only to name the integration, #1020). A null color paints in the theme
 * text color, because the brand color is black.
 */
const MARKS: Record<string, { path: string; color: string | null }> = {
	prometheus: { path: siPrometheus.path, color: `#${siPrometheus.hex}` },
	gitlab: { path: siGitlab.path, color: `#${siGitlab.hex}` },
	bitbucket: { path: siBitbucket.path, color: `#${siBitbucket.hex}` },
	render: { path: siRender.path, color: null },
};

/** The mark id a source kind, template id or git host stands for, if it has one. */
export function brandMarkId(id: string): string | undefined {
	const key = id.replace(/-token$/, "");
	if (key === "git" || key === "git-host") return "git";
	const host = CODE_HOSTS.find((c) => memberOf(c) === key);
	if (host && "brand" in host.mark) return host.mark.brand;
	return Object.hasOwn(MARKS, key) ? key : undefined;
}

/** The integration's mark, or null when it has none so the caller keeps its own icon. */
export function BrandMark({ id, size }: { id: string; size: MarkSize }) {
	const key = brandMarkId(id);
	const brand = brandOf(key);
	if (brand) return <Logo integration brand={brand} size={size} />;
	const mark = key && MARKS[key];
	if (!mark) return null;
	return (
		<svg
			aria-hidden
			viewBox="0 0 24 24"
			className={cn(
				"shrink-0",
				MARK_SIZE[size],
				!mark.color && "text-text-1",
				key === "bitbucket" && "dark:rounded-[3px] dark:bg-white dark:p-px",
			)}
			fill={mark.color ?? "currentColor"}
			data-brand-mark={key}
		>
			<path d={mark.path} />
		</svg>
	);
}
