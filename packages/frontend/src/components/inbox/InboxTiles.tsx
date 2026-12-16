// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type IncidentWithRelations,
	isAlertFiring,
} from "@prismalens/contracts";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { Mark } from "@/components/kit/Mark";
import type { MarkId } from "@/components/kit/marks";
import { useServices } from "@/lib/api/hooks";
import { incidentServices } from "@/lib/service-lanes";
import { cn } from "@/lib/utils";
import { firingOf, newlyFiring } from "./inbox-model";

interface Tile {
	key: string;
	label: string;
	value: string;
	sub: string;
	/** The tile's state as a kit mark: its id and state. */
	mark: [MarkId, string];
	hot?: boolean;
	link: LinkProps;
}

const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

/** The two tiles above Needs you (spec §1); Agent replaces Getting worse until one is set up. */
export function InboxTiles({
	incidents,
	now,
	agentReady,
	loading,
}: {
	incidents: IncidentWithRelations[];
	now: number;
	agentReady: boolean;
	loading: boolean;
}) {
	const services = useServices();

	const tiles = useMemo<Tile[] | null>(() => {
		if (loading || !services.data) return null;
		let steady = 0;
		let top: IncidentWithRelations | undefined;
		let incomplete: IncidentWithRelations | undefined;
		const all = services.data.data;
		const state = new Map<string, "worse" | "degraded">();
		for (const i of incidents) {
			if (i.status === "closed") continue;
			if (i.alertCount > (i.alerts?.length ?? 0)) {
				incomplete ??= i;
				continue;
			}
			const f = firingOf(i, now);
			if (f !== "worse" && f !== "steady") continue;
			if (f === "steady") steady++;
			else top ??= i;
			for (const s of incidentServices(i)) {
				if (state.get(s.id) !== "worse")
					state.set(s.id, f === "worse" ? "worse" : "degraded");
			}
		}
		const named = (id: string) => {
			const s = all.find((x) => x.id === id);
			return s ? s.displayName || s.name : null;
		};
		const degraded = Array.from(state.keys()).filter((id) => named(id));
		const worse = degraded.filter((id) => state.get(id) === "worse");
		const servicesTile: Tile = {
			key: "services",
			label: "Services",
			value:
				all.length === 0
					? "None yet"
					: degraded.length > 0
						? `${degraded.length} of ${all.length} degraded`
						: incomplete
							? "Health unknown"
							: `${all.length} of ${all.length} healthy`,
			sub:
				all.length === 0
					? "Add a service to track its health"
					: worse.length > 0
						? `${worse.map(named).join(", ")} getting worse`
						: degraded.length > 0
							? degraded.map(named).join(", ")
							: all.map((s) => s.displayName || s.name).join(", "),
			mark: [
				"health",
				degraded.length > 0 ? "degraded" : incomplete ? "silent" : "ok",
			],
			link: { to: "/services" },
		};

		if (!agentReady) {
			return [
				servicesTile,
				{
					key: "agent",
					label: "Agent",
					value: "Not set up",
					sub: "Runs wait until one is",
					mark: ["agentReady", "signIn"],
					link: { to: "/settings", search: { tab: "agent" } },
				},
			];
		}

		const worseTile: Tile = top
			? {
					key: "worse",
					label: "Getting worse",
					value: `INC-${top.number} ${top.title}`,
					sub: worseLine(top, now),
					mark: ["firing", "worse"],
					hot: true,
					link: { to: "/incidents/$id", params: { id: top.id } },
				}
			: incomplete
				? {
						key: "worse",
						label: "Getting worse",
						value: "Incomplete history",
						sub: `Open INC-${incomplete.number} to check all alerts`,
						mark: ["health", "silent"],
						link: { to: "/incidents/$id", params: { id: incomplete.id } },
					}
				: {
						key: "worse",
						label: "Getting worse",
						value: steady > 0 ? "None worsening" : "All quiet",
						sub:
							steady > 0
								? `${plural(steady, "incident")} steady`
								: "Nothing is firing",
						mark: ["firing", steady > 0 ? "steady" : "clear"],
						link: { to: "/incidents" },
					};
		return [worseTile, servicesTile];
	}, [loading, services.data, incidents, now, agentReady]);

	return (
		<section
			aria-label="Right now"
			className="grid shrink-0 grid-cols-1 gap-3 md:grid-cols-2"
			data-testid="inbox-tiles"
		>
			{tiles === null
				? [0, 1].map((i) => (
						<div key={i} className="shimmer h-[72px] rounded-pool" />
					))
				: tiles.map((t) => (
						<Link
							key={t.key}
							{...t.link}
							className={cn(
								"flex min-w-0 items-center gap-3 rounded-pool px-3 py-2.5 transition-colors duration-(--dur-instant) hover:bg-surface-3",
								t.hot ? "bg-danger/8 dark:bg-danger/12" : "bg-surface-1",
							)}
							data-testid={`inbox-tile-${t.key}`}
						>
							<span className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span className="flex items-center gap-2 text-meta text-text-3">
									<Mark id={t.mark[0]} state={t.mark[1]} word={t.value} />
									{t.label}
								</span>
								<span
									dir="auto"
									className="truncate text-title text-text-1"
									data-testid="inbox-tile-value"
								>
									{t.value}
								</span>
								<span className="truncate text-body text-text-2">{t.sub}</span>
							</span>
							<ChevronRight
								aria-hidden
								className="size-4 shrink-0 stroke-[1.75] text-text-3"
							/>
						</Link>
					))}
		</section>
	);
}

/** `booklogr-api, 3 alerts firing, 2 since an hour ago`. */
function worseLine(incident: IncidentWithRelations, now: number): string {
	const service = incidentServices(incident)[0]?.name;
	const firing = (incident.alerts ?? []).filter((a) =>
		isAlertFiring(a.status),
	).length;
	const fresh = newlyFiring(incident, now);
	return [
		service,
		`${plural(firing, "alert")} firing, ${fresh} in the last hour`,
	]
		.filter(Boolean)
		.join(", ");
}
