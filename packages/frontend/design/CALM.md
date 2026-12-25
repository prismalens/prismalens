# Calm

Adds to [GUIDELINES.md](GUIDELINES.md). The app stays open all day, so nothing is louder than it needs to be. The tokens and shared parts hold these values; use them and a new screen follows.

- **Icons weigh less than words.** `tokens.css` draws a Lucide icon 1 px smaller each side than its box, so keep the usual `size-3.5` and `size-4`.
- **A fill means something.** An icon button has none at rest. A selected row is neutral: the accent is for links, focus and the one primary button.
- **Weight and brightness mean something.** A row's label is regular weight, and a label over a group is small, medium and `text-3`.
- **Read recedes, news does not.** On a read row only a failure or what needs attention keeps its colour: a healthy pull request goes grey and the project's tile loses its fill.
- **A brand's mark keeps its own colours**, whole and at full strength: hide it or show it, never tint, grey, fade or cut it.
- **A managing page is narrow.** Settings, a project and a schedule share one list of pages (`--pages-w`) and one text width (`--page-w`).
- **A standing box is outlined.** Facts that stay beside the content sit on the page's own colour inside one thin edge (`outlined`). Raised is for what waits on you, floating for what opens over the page.
