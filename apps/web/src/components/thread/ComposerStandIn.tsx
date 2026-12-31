// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	PromptInput,
	PromptInputBody,
	PromptInputFooter,
	PromptInputSubmit,
	PromptInputTools,
} from "@/components/ai/prompt-input";
import { takeComposeText } from "@/lib/compose-pending";
import { plainBoxSend } from "@/lib/composer-keys";

/** The editor's own field classes: the stand-ins and the editor line up to the pixel. */
export const STAND_IN_FIELD =
	"composer-editor block max-h-40 min-h-11 w-full resize-none overflow-y-auto bg-transparent py-0.5 text-body leading-5 text-text-1 outline-none [field-sizing:content] placeholder:text-text-3";

let typed = "";
let focused = false;
/** The send pressed, and its address: the message goes only from the page it was typed on. */
let entered: { href: string; now: boolean } | null = null;

/**
 * What was typed into the stand-in: the composer that replaces it starts from it, and drops it
 * once mounted. A render React throws away only reads it, so the next one still finds it.
 */
export const standInText = () => typed;
export const dropStandInText = () => {
	typed = "";
};

/** The send pressed in the stand-in on this page, while its text has not changed since. */
export const standInEntered = () =>
	entered?.href === window.location.href ? entered : null;

/** The stand-in had focus when the composer replaced it, so the composer takes it. */
export const standInHadFocus = () => focused;

/**
 * The message box on a page's first frame (#1101 category 12): the composer's frame and
 * heights with a plain field, so the composer's code loads after the page's first content
 * and nothing moves when it arrives. `chipRow` keeps the room of the chips above the box.
 */
export function ComposerStandIn({
	placeholder,
	chipRow,
}: {
	placeholder: string;
	chipRow?: boolean;
}) {
	const [text, setText] = useState(typed);
	const [sending, setSending] = useState(false);
	const enter = (send: { now: boolean } | null) => {
		entered = send && { href: window.location.href, now: send.now };
		setSending(!!send);
	};
	// The composer reads the Enter as it renders, before this runs; no later page may.
	useLayoutEffect(
		() => () => {
			entered = null;
		},
		[],
	);
	const field = useRef<HTMLTextAreaElement>(null);
	// Letters typed before this box existed land here once, and the box takes focus to go on.
	useEffect(
		() =>
			takeComposeText((more) => {
				typed += more;
				setText(typed);
				enter(null);
				field.current?.focus();
			}),
		[],
	);
	return (
		<div className="flex flex-col gap-1" data-testid="composer-stand-in-frame">
			{chipRow && <div className="h-7" aria-hidden />}
			<div className="overflow-hidden rounded-pool bg-surface-2 focus-within:outline-2 focus-within:outline-focus focus-within:outline-solid">
				<PromptInput
					className="[&>[data-slot=input-group]]:bg-transparent"
					onSubmit={() => {}}
				>
					<PromptInputBody>
						<div className="w-full min-w-0 px-3 pt-2.5">
							<textarea
								ref={field}
								aria-label={placeholder}
								placeholder={placeholder}
								rows={1}
								value={text}
								onChange={(e) => {
									typed = e.target.value;
									setText(typed);
									enter(null);
								}}
								onKeyDown={(e) => {
									// The run's state is not known yet, so the composer decides whether "now" applies.
									const send = plainBoxSend(
										e.nativeEvent,
										e.currentTarget,
										"live",
									);
									if (!send) return;
									e.preventDefault();
									if (text.trim()) enter(send);
								}}
								onFocus={() => {
									focused = true;
								}}
								onBlur={() => {
									focused = false;
								}}
								className={STAND_IN_FIELD}
								data-testid="composer-stand-in-field"
							/>
						</div>
					</PromptInputBody>
					<PromptInputFooter className="-ml-1.5">
						<PromptInputTools className="min-w-0 flex-1" />
						<div className="ml-auto flex shrink-0 items-center gap-0.5">
							<PromptInputSubmit
								disabled
								status={sending ? "submitted" : undefined}
							/>
						</div>
					</PromptInputFooter>
				</PromptInput>
			</div>
		</div>
	);
}
