// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const pad = (n: number) => String(n).padStart(2, "0");

function sameDay(a: Date, b: Date) {
	return (
		a.getFullYear() === b.getFullYear() &&
		a.getMonth() === b.getMonth() &&
		a.getDate() === b.getDate()
	);
}

/** "today, 21:00", "Mon 2 Nov, 09:00": the viewer's own clock, as every other date in the app. */
export function whenText(iso: string | null, now = new Date()): string {
	if (!iso) return "";
	const d = new Date(iso);
	const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	if (sameDay(d, now)) return `today, ${time}`;
	const day = new Intl.DateTimeFormat("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
	}).format(d);
	return `${day}, ${time}`;
}

export const clock = (iso: string) => {
	const d = new Date(iso);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** "Today", "Yesterday", "Mon 2 Nov", with the year once it isn't this one. */
export function dayText(iso: string, now = new Date()): string {
	const d = new Date(iso);
	if (sameDay(d, now)) return "Today";
	const before = new Date(now);
	before.setDate(before.getDate() - 1);
	if (sameDay(d, before)) return "Yesterday";
	return new Intl.DateTimeFormat("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
		...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
	}).format(d);
}

/** "Next: today 21:00, Mon 28 Dec 09:00, 10:00": a day is said once, in the schedule's own zone. */
export function nextTimesText(
	next: string[],
	timeZone: string,
	now = new Date(),
): string {
	if (!next.length) return "No time in sight";
	const dayOf = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "short",
		day: "numeric",
		month: "short",
	});
	const timeOf = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
	let last = "";
	const times = next.map((iso) => {
		const at = new Date(iso);
		const day = dayOf.format(at);
		const said =
			day === last ? "" : day === dayOf.format(now) ? "today " : `${day} `;
		last = day;
		return `${said}${timeOf.format(at)}`;
	});
	return `Next: ${times.join(", ")}`;
}
