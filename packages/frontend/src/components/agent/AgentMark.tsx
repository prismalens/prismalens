// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY, makerLetters } from "@prismalens/config/harness";
import { Star } from "lucide-react";
import type { CSSProperties } from "react";
import { type Brand, brandOf, brandUrl, octiconUrl } from "@/assets/brands";
import { type FactId, fact as factAttr } from "@/components/kit/fact";
import { MARK_SIZE, type MarkSize } from "@/components/shared/mark-size";
import { agentFacts } from "@/lib/agent-facts";
import { cn } from "@/lib/utils";

export const acpOwners = new Map(
	Object.entries(HARNESS_REGISTRY).flatMap(([id, agent]) =>
		(agent.acpRegistryIds ?? []).map((alias) => [alias, id] as const),
	),
);

/** Draw the mark declared by the agent, including its letter fallback. */
export function AgentMark({
	id,
	size = "row",
	className,
}: {
	id: string;
} & (
	| { size: MarkSize; className?: never }
	// The two callers still on a class: RowAskCard and DetailsStarted. No other string passes.
	| { size?: never; className: "size-3.5" | "size-3.5 mr-1" }
)) {
	const mark = <SizedMark id={id} size={size} />;
	return className?.endsWith("mr-1") ? (
		<span className="mr-1 flex shrink-0">{mark}</span>
	) : (
		mark
	);
}

function SizedMark({ id, size }: { id: string; size: MarkSize }) {
	const agent = agentFacts(id);
	if (agent?.brand) {
		const px = size === "title" ? 24 : 16;
		const src = octiconUrl(agent.brand, px);
		if (src)
			return (
				<svg
					aria-hidden
					data-testid="agent-logo"
					data-brand={agent.brand}
					{...factAttr("agent")}
					className={cn("shrink-0 dark:invert", MARK_SIZE[size])}
					viewBox={`0 0 ${px} ${px}`}
				>
					<image href={src} width={px} height={px} />
				</svg>
			);
	}
	const brand = brandOf(agent?.brand);
	if (brand) return <Logo brand={brand} size={size} fact="agent" />;
	return (
		<Tile
			letters={agent?.mark?.letters ?? makerLetters(id)}
			size={size}
			testId="agent-lettermark"
			fact="agent"
		/>
	);
}

/** Only registry agents without a built-in owner keep their initials. */
export function RegistryMark({
	id,
	mark,
	size,
}: {
	id: string;
	mark: string | undefined;
	size: MarkSize;
}) {
	const owner = acpOwners.get(id);
	if (owner) return <AgentMark id={owner} size={size} />;
	return (
		<Tile letters={mark ?? "?"} size={size} testId="registry-lettermark" />
	);
}

export function Logo({
	integration,
	brand,
	size,
	fact,
}: {
	integration?: boolean;
	brand: Brand;
	size: MarkSize;
	/** The fact it shows on the screen (`registry/closed/fact.ts`), for an agent's own mark. */
	fact?: FactId;
}) {
	// The shipped file is the background as it is; the theme only picks which of the owner's files.
	const style = {
		"--logo-light": `url("${brandUrl(brand, "light")}")`,
		"--logo-dark": `url("${brandUrl(brand, "dark")}")`,
		backgroundSize: brand.backgroundSize,
	} as CSSProperties;
	return (
		<span
			aria-hidden
			data-testid={integration ? undefined : "agent-logo"}
			data-brand-mark={integration ? brand.id : undefined}
			data-brand={brand.id}
			data-clear-space={brand.clearSpace}
			{...factAttr(fact)}
			style={style}
			className={cn(
				"inline-block shrink-0 bg-contain bg-center bg-no-repeat bg-(image:--logo-light) dark:bg-(image:--logo-dark)",
				MARK_SIZE[size],
			)}
		/>
	);
}

function Tile({
	letters,
	size,
	testId,
	fact,
}: {
	letters: string;
	size: MarkSize;
	testId: string;
	fact?: FactId;
}) {
	return (
		<span
			aria-hidden
			data-testid={testId}
			{...factAttr(fact)}
			data-letters={letters}
			className={cn(
				"after:content-[attr(data-letters)] inline-flex shrink-0 items-center justify-center bg-surface-4 leading-none font-semibold text-text-1",
				MARK_SIZE[size],
				size === "title"
					? "rounded-[5px] text-[10px]"
					: "rounded-[4px] text-[9px]",
			)}
		/>
	);
}

/** The Starred tile's mark: the one star in the rail. */
export function StarredMark({ className }: { className?: string }) {
	return (
		<Star
			aria-hidden
			className={cn("size-4 shrink-0 fill-warn text-warn", className)}
		/>
	);
}
