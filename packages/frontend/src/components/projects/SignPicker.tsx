// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isOneEmoji,
	type Repository,
	SIGN_ICONS,
	SIGN_TONES,
	type SignChoice,
} from "@prismalens/contracts";
import { ImagePlus } from "lucide-react";
import { type DragEvent, useId, useRef, useState } from "react";
import { KitPopover } from "@/components/kit/Popover";
import { MutationError } from "@/components/shared/MutationError";
import { ProjectMark } from "@/components/shared/ProjectMark";
import {
	ProjectMarkView,
	SIGN_ICON,
	toneStyle,
} from "@/components/shared/ProjectMarkView";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSetProjectSign } from "@/lib/api/hooks/use-project-settings-orpc";
import { signPicture } from "@/lib/sign-picture";

const CELL =
	"flex size-8 items-center justify-center rounded-control outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent aria-pressed:bg-surface-4 touch:size-11";

/** A project's sign at its page's head; a press shows every way to change it. */
export function SignPicker({
	project: p,
	open,
	onOpenChange,
}: {
	project: Pick<Repository, "id" | "fullName" | "iconUrl" | "sign">;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const save = useSetProjectSign();
	const emojiId = useId();
	const file = useRef<HTMLInputElement>(null);
	const [refused, setRefused] = useState<string | null>(null);
	const [emoji, setEmoji] = useState<string | null>(null);
	const sign = p.sign;
	const tone = sign?.tone ?? 0;
	const set = (choice: SignChoice) => {
		setRefused(null);
		save.mutate({ id: p.id, sign: choice });
	};
	const take = async (f: File | undefined) => {
		if (!f) return;
		const picture = await signPicture(f);
		if (picture) set({ kind: "picture", picture });
		else setRefused("That file is not a picture this browser can read.");
	};
	const mark = (
		<ProjectMark
			name={p.fullName}
			iconUrl={p.iconUrl}
			sign={sign}
			size="hero"
		/>
	);
	return (
		<KitPopover
			family="panel"
			align="start"
			label="Sign"
			hint="Change its sign"
			open={open}
			onOpenChange={onOpenChange}
			trigger={
				<button
					type="button"
					aria-label={`Change ${p.fullName}'s sign`}
					className="shrink-0 rounded-[12px] outline-none focus-visible:ring-2 focus-visible:ring-accent"
					onDragOver={(e) => e.preventDefault()}
					onDrop={(e: DragEvent) => {
						e.preventDefault();
						void take(e.dataTransfer.files[0]);
					}}
					data-testid="project-sign"
				>
					{mark}
				</button>
			}
		>
			<div className="flex flex-col gap-3 p-3" data-testid="sign-panel">
				<div className="flex flex-wrap items-center gap-1.5">
					{sign?.foundLogo && (
						<button
							type="button"
							aria-label="The logo found in the repository"
							aria-pressed={sign.kind === "logo"}
							className={CELL}
							onClick={() => set({ kind: "logo" })}
							data-testid="sign-logo"
						>
							<ProjectMark
								name={p.fullName}
								iconUrl={sign.foundLogo}
								size="title"
							/>
						</button>
					)}
					<button
						type="button"
						aria-label="Its letter"
						aria-pressed={sign?.kind === "letter"}
						className={CELL}
						onClick={() => set({ kind: "letter" })}
						data-testid="sign-letter"
					>
						<ProjectMarkView
							name={p.fullName}
							sign={{ kind: "letter", tone }}
							size="title"
							images={false}
						/>
					</button>
					<Button
						variant="secondary"
						className="ml-auto"
						onClick={() => file.current?.click()}
					>
						<ImagePlus />
						Picture…
					</Button>
					<input
						ref={file}
						type="file"
						accept="image/*"
						className="hidden"
						onChange={(e) => {
							void take(e.target.files?.[0]);
							// The same file again is a new pick.
							e.target.value = "";
						}}
						data-testid="sign-file"
					/>
				</div>
				<fieldset aria-label="Colour" className="grid grid-cols-8 gap-0.5">
					{SIGN_TONES.map((name, i) => (
						<button
							key={name}
							type="button"
							aria-label={name}
							aria-pressed={
								(sign?.kind === "letter" || sign?.kind === "icon") && tone === i
							}
							className={CELL}
							onClick={() =>
								set(
									sign?.kind === "icon" && sign.icon
										? { kind: "icon", icon: sign.icon, tone: i }
										: { kind: "letter", tone: i },
								)
							}
							data-testid="sign-tone"
						>
							<span
								className="sign-tone size-5 rounded-full"
								style={toneStyle(i)}
							/>
						</button>
					))}
				</fieldset>
				<fieldset
					aria-label="Icon"
					className="grid grid-cols-8 gap-0.5 text-text-2"
				>
					{SIGN_ICONS.map((icon) => {
						const Icon = SIGN_ICON[icon];
						return (
							<button
								key={icon}
								type="button"
								aria-label={icon}
								aria-pressed={sign?.kind === "icon" && sign.icon === icon}
								className={CELL}
								onClick={() => set({ kind: "icon", icon })}
								data-testid="sign-icon"
							>
								<Icon className="size-4" />
							</button>
						);
					})}
				</fieldset>
				<label
					htmlFor={emojiId}
					className="flex items-center justify-between gap-3 text-body text-text-2"
				>
					Emoji
					<Input
						id={emojiId}
						value={emoji ?? (sign?.kind === "emoji" ? sign.emoji : "") ?? ""}
						onChange={(e) => {
							const last = [...new Intl.Segmenter().segment(e.target.value)]
								.at(-1)
								?.segment.trim();
							setEmoji(last ?? "");
							if (last && isOneEmoji(last)) set({ kind: "emoji", emoji: last });
						}}
						onBlur={() => setEmoji(null)}
						className="w-16 text-center"
						data-testid="sign-emoji"
					/>
				</label>
				<MutationError
					error={refused ? new Error(refused) : (save.error as Error | null)}
				/>
			</div>
		</KitPopover>
	);
}
