// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Command } from "cmdk";

/**
 * The kit's listbox (#1335, KIT1-2): cmdk underneath, so the highlight is virtual focus
 * (`aria-activedescendant`) and the list keys, IME and filtering are cmdk's. Outside `kit/` and
 * `ui/`, nothing imports cmdk (L10); a list of choices is a kit Picker or this.
 */
export const Listbox = Object.assign(Command, {
	Search: Command.Input,
	Items: Command.List,
	Group: Command.Group,
	Option: Command.Item,
	Empty: Command.Empty,
});
