// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ArgsDef, type CommandDef, defineCommand as citty } from "citty";

/** citty's defineCommand for a command that names its feature, which `pnpm registry feature` reads from source. */
export const defineCommand = <const T extends ArgsDef = ArgsDef>(
	def: CommandDef<T> & { feature?: string | readonly string[] },
): CommandDef<T> => citty(def);
