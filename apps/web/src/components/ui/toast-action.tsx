// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ComponentProps, createContext, useContext } from "react";
import type { ToastAction as Drawn } from "@/components/ui/toast";

type Props = ComponentProps<typeof Drawn>;

/** The toast layer hands the drawn button down, so raising a toast never loads the toast code. */
export const ToastActionPart = createContext<typeof Drawn | null>(null);

/** A button on a toast. It draws only inside the layer, which is the only place a toast shows. */
export function ToastAction(props: Props) {
	const Part = useContext(ToastActionPart);
	return Part ? <Part {...props} /> : null;
}
