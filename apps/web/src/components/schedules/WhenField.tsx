// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useId } from "react";
import { Picker, type PickerOption } from "@/components/kit/Picker";
import { Press } from "@/components/shared/Press";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { type Preset, spanText, type WhenForm } from "./schedule-form";

export const HOST_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

const PRESETS: [Preset, string][] = [
	["daily", "Every day"],
	["weekdays", "Weekdays"],
	["weekly", "Chosen days"],
	["interval", "Every few minutes or hours"],
	["once", "Once"],
	["cron", "Cron expression"],
];
const DAYS: [number, string][] = [
	[1, "Monday"],
	[2, "Tuesday"],
	[3, "Wednesday"],
	[4, "Thursday"],
	[5, "Friday"],
	[6, "Saturday"],
	[0, "Sunday"],
];
const EVERY = [5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720];
/** A stored interval off the list (45 minutes, 5 hours) stays selectable as itself. */
const everyWith = (m: number) =>
	EVERY.includes(m) ? EVERY : [...EVERY, m].sort((a, b) => a - b);

function zones(current: string): PickerOption[] {
	const all = Intl.supportedValuesOf?.("timeZone") ?? [];
	return Array.from(new Set([HOST_ZONE, current, "UTC", ...all])).map((id) => ({
		id,
		name: id,
		...(id === HOST_ZONE ? { description: "This computer's" } : {}),
	}));
}

const FIELD = "max-sm:h-11 [&::-webkit-calendar-picker-indicator]:ml-auto";
const BAD = "ring-1 ring-danger";

/** When it is sent: one line that reads as a sentence, and under it the next times or what is wrong. */
export function WhenField({
	when,
	set,
	fault,
	next,
}: {
	when: WhenForm;
	set: (patch: Partial<WhenForm>) => void;
	fault: string | null;
	/** The next times; empty while they are unknown. */
	next: string;
}) {
	const line = useId();
	const word = "text-body text-text-2";
	const told = {
		"aria-describedby": line,
		// With no day chosen it is the days that are wrong, not the time.
		"aria-invalid":
			(!!fault && !(when.preset === "weekly" && !when.days.length)) ||
			undefined,
	};
	return (
		<fieldset className="grid min-w-0 gap-2" data-testid="schedule-when">
			<legend className="mb-1.5 text-body font-medium">When</legend>
			<div className="flex min-h-8 flex-wrap items-center gap-2 max-sm:min-h-11">
				<Select
					value={when.preset}
					onValueChange={(v) => set({ preset: v as Preset })}
				>
					<SelectTrigger
						aria-label="Repeats"
						className="-ml-2 max-sm:h-11"
						data-testid="schedule-repeats"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{PRESETS.map(([value, text]) => (
							<SelectItem key={value} value={value}>
								{text}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{when.preset === "interval" && (
					<>
						<Select
							value={String(when.everyMinutes)}
							onValueChange={(v) => set({ everyMinutes: Number(v) })}
						>
							<SelectTrigger aria-label="How often" className="max-sm:h-11">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{everyWith(when.everyMinutes).map((m) => (
									<SelectItem key={m} value={String(m)}>
										{spanText(m)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<span className={word}>from</span>
						<Input
							{...told}
							aria-label="Starting at"
							type="time"
							className={cn("w-24", FIELD, fault && BAD)}
							value={when.startAt}
							onChange={(e) => set({ startAt: e.target.value })}
						/>
					</>
				)}
				{when.preset === "once" && (
					<Input
						{...told}
						aria-label="Date"
						type="date"
						className={cn("w-36", FIELD, fault && BAD)}
						value={when.date}
						onChange={(e) => set({ date: e.target.value })}
					/>
				)}
				{when.preset === "cron" && (
					<Input
						{...told}
						aria-label="Cron expression"
						spellCheck={false}
						autoCapitalize="off"
						className={cn("w-44 font-mono max-sm:h-11", fault && BAD)}
						value={when.cron}
						onChange={(e) => set({ cron: e.target.value })}
					/>
				)}
				{when.preset !== "interval" && when.preset !== "cron" && (
					<>
						<span className={word}>at</span>
						<Input
							{...told}
							aria-label="Time"
							type="time"
							className={cn("w-24", FIELD, fault && !when.time && BAD)}
							value={when.time}
							onChange={(e) => set({ time: e.target.value })}
						/>
					</>
				)}
				{when.preset !== "interval" && (
					<Picker
						label="Time zone"
						side="bottom"
						options={zones(when.timezone)}
						value={when.timezone}
						onChange={(timezone) => set({ timezone })}
						searchPlaceholder="Search time zones"
						testId="schedule-zone"
					/>
				)}
			</div>
			{when.preset === "weekly" && (
				// biome-ignore lint/a11y/useSemanticElements: a fieldset inside a fieldset would read "When" twice.
				<div
					role="group"
					aria-label="Days"
					aria-describedby={line}
					className="grid grid-cols-7 gap-1 sm:flex"
				>
					{DAYS.map(([d, name]) => {
						const on = when.days.includes(d);
						return (
							<Press
								key={d}
								type="button"
								aria-pressed={on}
								aria-label={name}
								onClick={() =>
									set({
										days: on
											? when.days.filter((x) => x !== d)
											: [...when.days, d],
									})
								}
								className={cn(
									"h-7 rounded-control text-meta max-sm:h-11 sm:w-11",
									on
										? "bg-surface-4 font-medium text-text-1"
										: "bg-surface-1 text-text-2 hover:bg-surface-3",
								)}
							>
								{name.slice(0, 3)}
							</Press>
						);
					})}
				</div>
			)}
			<p
				id={line}
				aria-live="polite"
				className={cn(
					"min-h-4 text-meta tabular-nums",
					fault ? "text-danger" : "text-text-2",
				)}
				data-testid="schedule-next"
			>
				{fault ?? next}
			</p>
		</fieldset>
	);
}
