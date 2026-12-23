// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Beaker, Bell, Book, Box, Bug, Calendar, ChartLine, Check, Cloud, Code, Cog, CreditCard, Database, FileText, Flag, Flame, Folder, Gauge, Globe, Heart, House, Inbox, Key, Lightbulb, type LucideIcon, Map as MapIcon, Megaphone, Package, Paintbrush, Rocket, Search, Server, Shield, ShoppingCart, Smartphone, Sparkles, Star, Terminal, Truck, Users, Wrench, X } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { editGroup, type Group, pathOf, startIn, useGroups, useStarting } from "./f2-place";

const ICONS: Record<string, [LucideIcon, string]> = {
	folder: [Folder, "folder files"], code: [Code, "code source"], terminal: [Terminal, "terminal shell script"], bug: [Bug, "bug fix issue"], wrench: [Wrench, "wrench fix repair tools"], beaker: [Beaker, "beaker test experiment"], rocket: [Rocket, "rocket release launch ship"], package: [Package, "package dependency library"], server: [Server, "server backend infra"], database: [Database, "database data sql"], cloud: [Cloud, "cloud deploy"], globe: [Globe, "globe web site"],
	phone: [Smartphone, "phone mobile app"], paint: [Paintbrush, "paint design ui"], sparkles: [Sparkles, "sparkles ai new"], gauge: [Gauge, "gauge speed performance"], chart: [ChartLine, "chart metrics data"], shield: [Shield, "shield security"], key: [Key, "key auth login"], card: [CreditCard, "card payment billing"], cart: [ShoppingCart, "cart shop checkout"], bell: [Bell, "bell alert notification"], flame: [Flame, "flame fire outage incident"], cog: [Cog, "cog settings config"],
	book: [Book, "book docs reading"], file: [FileText, "file document notes"], search: [Search, "search research"], bulb: [Lightbulb, "bulb idea"], map: [MapIcon, "map plan"], flag: [Flag, "flag goal milestone"], calendar: [Calendar, "calendar date week"], inbox: [Inbox, "inbox triage"], megaphone: [Megaphone, "megaphone marketing news"], users: [Users, "users team people"], star: [Star, "star favourite"], heart: [Heart, "heart personal"], home: [House, "home house"], truck: [Truck, "truck delivery"], box: [Box, "box product"],
};
/** Red, amber and green are left out: in a list of threads they already mean failed, waiting and healthy. */
const COLORS: Record<string, string> = { Blue: "oklch(0.62 0.15 255)", Cyan: "oklch(0.62 0.11 215)", Teal: "oklch(0.6 0.1 185)", Olive: "oklch(0.6 0.11 115)", Brown: "oklch(0.58 0.08 50)", Pink: "oklch(0.62 0.17 350)", Violet: "oklch(0.6 0.17 295)" };

export const colorOf = (g: Pick<Group, "color"> | undefined) => (g?.color ? COLORS[g.color] : undefined);
export function GroupIcon({ group, className }: { group: Pick<Group, "icon" | "color">; className?: string }) {
	if (!group.icon) return null;
	const Icon = ICONS[group.icon]?.[0];
	return (
		<span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center text-[13px] leading-none", className)} style={{ color: colorOf(group) }}>
			{Icon ? <Icon className="size-3.5" /> : group.icon}
		</span>
	);
}

const PICK = "flex items-center justify-center rounded-control outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent";
/** Name, colour and icon in one place. Each change shows on the heading at once, so there is nothing to save. */
export function GroupEdit({ id, onDone }: { id: string; onDone: () => void }) {
	const group = useGroups().groups.find((g) => g.id === id);
	const [q, setQ] = useState("");
	if (!group) return null;
	const words = q.trim().toLowerCase();
	const found = Object.entries(ICONS).filter(([k, [, says]]) => !words || `${k} ${says}`.includes(words));
	const emoji = q.match(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*/u)?.[0];
	const on = (yes: boolean) => yes && "bg-surface-3 ring-1 ring-accent ring-inset";
	const field = "h-7 w-full min-w-0 rounded-control bg-surface-2 px-2 text-body text-text-1 outline-none placeholder:text-text-3 focus-visible:ring-2 focus-visible:ring-accent touch:h-11";
	return (
		<div className="flex flex-col gap-3 p-3" data-testid="group-edit">
			<input
				// biome-ignore lint/a11y/noAutofocus: the person just opened it to change the name.
				autoFocus
				onFocus={(e) => e.currentTarget.select()}
				aria-label="Group name"
				defaultValue={group.name}
				onChange={(e) => e.target.value.trim() && editGroup(id, { name: e.target.value.trim() })}
				onKeyDown={(e) => { if (e.key === "Enter") onDone(); }}
				className={field}
				data-testid="group-name"
			/>
			<div role="radiogroup" aria-label="Color" className="flex justify-between">
				{[undefined, ...Object.keys(COLORS)].map((c) => (
					// biome-ignore lint/a11y/useSemanticElements: a swatch, drawn as a button like the icons under it.
					<button key={c ?? "none"} type="button" role="radio" aria-checked={group.color === c} aria-label={c ?? "No color"} title={c ?? "No color"} onClick={() => editGroup(id, { color: c })} className={cn(PICK, "size-7 touch:h-11 touch:w-auto touch:flex-1")}>
						<span className={cn("flex size-4 items-center justify-center rounded-full", !c && "border border-text-3")} style={{ background: c && COLORS[c] }}>
							{group.color === c && <Check aria-hidden className={cn("size-3", c ? "text-white" : "text-text-1")} strokeWidth={3} />}
						</span>
					</button>
				))}
			</div>
			<div className="flex flex-col gap-1.5">
				<input aria-label="Find an icon or type an emoji" placeholder="Find an icon or type an emoji" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (emoji || found[0])) editGroup(id, { icon: emoji ?? found[0]?.[0] }); }} className={field} />
				<div role="radiogroup" aria-label="Icon" className="grid max-h-[152px] grid-cols-8 gap-0.5 overflow-y-auto touch:grid-cols-7">
					{!words && (
						// biome-ignore lint/a11y/useSemanticElements: an icon choice, drawn as a button.
						<button type="button" role="radio" aria-checked={!group.icon} aria-label="No icon" title="No icon" onClick={() => editGroup(id, { icon: undefined })} className={cn(PICK, "size-7 text-text-3 touch:size-11", on(!group.icon))}><X aria-hidden className="size-3.5" /></button>
					)}
					{emoji && (
						// biome-ignore lint/a11y/useSemanticElements: an icon choice, drawn as a button.
						<button type="button" role="radio" aria-checked={group.icon === emoji} aria-label={`Use ${emoji}`} onClick={() => editGroup(id, { icon: emoji })} className={cn(PICK, "size-7 touch:size-11", on(group.icon === emoji))}>{emoji}</button>
					)}
					{!emoji && found.map(([k, [Icon]]) => (
						// biome-ignore lint/a11y/useSemanticElements: an icon choice, drawn as a button.
						<button key={k} type="button" role="radio" aria-checked={group.icon === k} aria-label={k} title={k} onClick={() => editGroup(id, { icon: k })} className={cn(PICK, "size-7 text-text-2 touch:size-11", on(group.icon === k))} style={{ color: group.icon === k ? colorOf(group) : undefined }}><Icon aria-hidden className="size-4" /></button>
					))}
					{!emoji && found.length === 0 && <p className="col-span-full m-0 py-1 text-meta text-text-3">No icon matches</p>}
				</div>
			</div>
		</div>
	);
}

/** On the new-thread page: the group its thread will join, until taken off. */
export function StartingIn() {
	const id = useStarting();
	const group = useGroups().groups.find((g) => g.id === id);
	if (!group) return null;
	return (
		<p className="-mt-1 mb-0 flex items-center justify-center gap-1.5 text-body text-text-2" data-testid="starting-in">
			<span className="text-text-3">in group</span>
			<GroupIcon group={group} />
			<span className="min-w-0 truncate" dir="auto">{pathOf(group.id).map((g) => g.name).join(" › ")}</span>
			<button type="button" aria-label={`Not in ${group.name}`} title={`Not in ${group.name}`} onClick={() => startIn(null)} className={cn(PICK, "size-6 text-text-3 touch:size-11")}><X aria-hidden className="size-3.5" /></button>
		</p>
	);
}
