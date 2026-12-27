// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useState } from "react";
import { createPortal } from "react-dom";
import { AttentionToasts } from "@/components/attention/AttentionToasts";
import {
	Toast,
	ToastAction,
	ToastClose,
	ToastDescription,
	ToastProvider,
	ToastTitle,
	ToastViewport,
} from "@/components/ui/toast";
import { ToastActionPart } from "@/components/ui/toast-action";
import { TOAST_SLOT_ID } from "@/components/ui/toaster";
import { useToast } from "@/hooks/use-toast";

/** The toast provider, its toasts and its viewport, portalled into the Toaster's corner. */
export function ToastLayer() {
	const { toasts } = useToast();
	const [slot] = useState(() => document.getElementById(TOAST_SLOT_ID));
	return (
		<ToastActionPart value={ToastAction}>
			<ToastProvider>
				{toasts.map(
					({ id, title, description, action, duration, ...props }) => (
						// 4 s, or 8 s when it carries an action; Radix pauses it on hover and focus.
						<Toast
							key={id}
							duration={duration ?? (action ? 8000 : 4000)}
							{...props}
						>
							<div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
								{title && <ToastTitle>{title}</ToastTitle>}
								{description && (
									<ToastDescription>{description}</ToastDescription>
								)}
							</div>
							{action}
							<ToastClose />
						</Toast>
					),
				)}
				<AttentionToasts />
				{slot &&
					createPortal(
						<ToastViewport className="pointer-events-auto static z-auto max-h-none p-0" />,
						slot,
					)}
			</ToastProvider>
		</ToastActionPart>
	);
}
