// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Puts the keyboard on the page itself when the control that had it is gone. */
export function focusMain() {
	const main = document.querySelector("main");
	if (!main || document.activeElement === main) return;
	main.tabIndex = -1;
	main.focus({ preventScroll: true });
	const restore = () => main.removeAttribute("tabindex");
	if (document.activeElement === main)
		main.addEventListener("blur", restore, { once: true });
	else restore();
}
