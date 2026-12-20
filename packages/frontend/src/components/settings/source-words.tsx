// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Settings, Git hosts in words (#848): one state per token and one credential
 * chip. How a repository picks its token stays in the report and `pl doctor`.
 */
import { codeHostNamed, memberOf } from "@prismalens/config/code-hosts";
import {
	CircleCheck,
	CircleDashed,
	CircleX,
	GitBranch,
	Lock,
	SquareTerminal,
	TriangleAlert,
} from "lucide-react";
import type { ReactNode } from "react";
import {
	BrandMark,
	brandMarkId as brandMarkOf,
} from "@/components/icons/brand-marks";
import { cn } from "@/lib/utils";

export type WordTone = "ok" | "warn" | "danger" | "neutral";
export interface Word {
	text: string;
	tone: WordTone;
}

const CONNECTED: Word = { text: "Connected", tone: "ok" };
const UNTESTED: Word = { text: "Not tested yet", tone: "neutral" };

/** A stored git token's state; "Not tested yet" until a Test passes (OBJ-007). */
export function tokenState(t: {
	status: string;
	testedAt: string | null;
}): Word {
	if (t.status === "CREDENTIALS_INVALID" || t.status === "REFRESH_FAILED")
		return { text: "Credential refused", tone: "warn" };
	if (t.status === "TOKEN_EXPIRED") return { text: "Expired", tone: "warn" };
	if (t.status === "ERROR") return { text: "Problem", tone: "warn" };
	return t.testedAt ? CONNECTED : UNTESTED;
}

/** The kind a git host's icon is drawn for: its code host member, else the generic git kind. */
export function hostKind(host: string): string {
	const c = codeHostNamed(host);
	return c ? memberOf(c) : "git";
}

const TONE_CLASS: Record<WordTone, string> = {
	ok: "bg-ok/12 text-ok",
	warn: "bg-warn/12 text-warn",
	danger: "bg-danger/12 text-danger",
	neutral: "bg-text-2/10 text-text-2",
};

const TONE_ICON: Record<WordTone, typeof CircleCheck> = {
	ok: CircleCheck,
	warn: TriangleAlert,
	danger: CircleX,
	neutral: CircleDashed,
};

/** A state: icon, word and colour together, never colour alone. */
export function StatePill({
	word,
	className,
	testId,
}: {
	word: Word;
	className?: string;
	testId?: string;
}) {
	const Icon = TONE_ICON[word.tone];
	return (
		<span
			className={cn(
				"inline-flex h-5 shrink-0 items-center gap-1 rounded-full pr-[7px] pl-[5px] text-meta font-medium whitespace-nowrap",
				TONE_CLASS[word.tone],
				className,
			)}
			data-tone={word.tone}
			data-testid={testId}
		>
			<Icon className="size-[13px] stroke-2" aria-hidden />
			{word.text}
		</span>
	);
}

const CRED_ICON: Record<string, typeof Lock> = {
	"Set in PrismaLens": Lock,
	"From environment": SquareTerminal,
	"Not set": CircleDashed,
};

/** The credential chip; "Not set" is the one drawn as an outline, the rest as a fill. */
export function CredentialChip({
	text,
	testId,
}: {
	text: string;
	testId?: string;
}) {
	const Icon = text.endsWith("stored") ? Lock : (CRED_ICON[text] ?? Lock);
	const ghost = text === "Not set";
	return (
		<span
			className={cn(
				"inline-flex h-[22px] max-w-full shrink-0 items-center gap-1.5 rounded-control px-2 text-meta whitespace-nowrap",
				ghost
					? "text-text-2 outline-1 -outline-offset-1 outline-text-3/60"
					: "bg-surface-3 text-text-1",
			)}
			data-testid={testId}
		>
			<Icon className="size-[13px] text-text-2" aria-hidden />
			<span className="truncate">{text}</span>
		</span>
	);
}

/** The kind's icon in its well. */
export function KindIcon({
	kind,
	small,
	className,
}: {
	kind: string;
	small?: boolean;
	className?: string;
}): ReactNode {
	const size = small ? "size-3.5" : "size-4";
	const brand = <BrandMark id={kind} className={size} />;
	return (
		<span
			aria-hidden
			className={cn(
				"grid shrink-0 place-items-center bg-well-in-pool text-text-2",
				small ? "size-6 rounded-control" : "size-8 rounded-pool",
				className,
			)}
		>
			{brandMarkOf(kind) ? brand : <GitBranch className={size} />}
		</span>
	);
}
