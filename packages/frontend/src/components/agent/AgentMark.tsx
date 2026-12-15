// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	HARNESS_REGISTRY,
	type ModelMaker,
	makerLetters,
} from "@prismalens/config/harness";
import { Star } from "lucide-react";
import type { CSSProperties } from "react";
import { type Brand, brandOf, brandUrl, octiconUrl } from "@/assets/brands";
import { type FactId, fact as factAttr } from "@/components/kit/fact";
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
	className,
}: {
	id: string;
	className?: string;
}) {
	const agent = agentFacts(id);
	if (agent?.brand) {
		const size = className?.split(/\s+/).includes("size-5") ? 24 : 16;
		const src = octiconUrl(agent.brand, size);
		if (src)
			return (
				<svg
					aria-hidden
					data-testid="agent-logo"
					data-brand={agent.brand}
					{...factAttr("agent")}
					className={cn("size-4 shrink-0 dark:invert", className)}
					viewBox={`0 0 ${size} ${size}`}
				>
					<image href={src} width={size} height={size} />
				</svg>
			);
	}
	const brand = brandOf(agent?.brand);
	if (brand) return <Logo brand={brand} className={className} fact="agent" />;
	return (
		<Tile
			letters={agent?.mark?.letters ?? makerLetters(id)}
			className={className}
			testId="agent-lettermark"
			fact="agent"
		/>
	);
}

/** A model's maker: its published logo, else its letters. */
export function MakerMark({
	maker,
	className,
}: {
	maker: ModelMaker | null;
	className?: string;
}) {
	const brand = brandOf(maker?.id);
	if (brand) return <Logo brand={brand} className={className} />;
	return (
		<Tile
			letters={maker?.letters ?? "?"}
			className={className}
			testId="maker-lettermark"
		/>
	);
}

/** Only registry agents without a built-in owner keep their initials. */
export function RegistryMark({
	id,
	mark,
	className,
}: {
	id: string;
	mark: string | undefined;
	className?: string;
}) {
	const owner = acpOwners.get(id);
	if (owner) return <AgentMark id={owner} className={className} />;
	return (
		<Tile
			letters={mark ?? "?"}
			className={className}
			testId="registry-lettermark"
		/>
	);
}

export function Logo({
	integration,
	brand,
	className,
	fact,
}: {
	integration?: boolean;
	brand: Brand;
	className?: string;
	/** The fact it shows on the screen (`registry/closed/fact.ts`), for an agent's own mark. */
	fact?: FactId;
}) {
	// The shipped file is the background as it is; the theme only picks which of the owner's files.
	const style = {
		"--logo-light": `url("${brandUrl(brand, "light")}")`,
		"--logo-dark": `url("${brandUrl(brand, "dark")}")`,
		backgroundSize: brand.backgroundSize,
		minWidth: brand.min?.width,
		minHeight: brand.min?.height,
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
				"inline-block size-4 shrink-0 bg-contain bg-center bg-no-repeat bg-(image:--logo-light) dark:bg-(image:--logo-dark)",
				className,
			)}
		/>
	);
}

function Tile({
	letters,
	className,
	testId,
	fact,
}: {
	letters: string;
	className?: string;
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
				"after:content-[attr(data-letters)] inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-surface-4 text-[9px] leading-none font-semibold text-text-1 [&.size-5]:rounded-[5px] [&.size-5]:text-[10px]",
				className,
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
