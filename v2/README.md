# OpenCode V2 entrypoints

The V1 root entrypoints remain unchanged. OpenCode V2 loads this directory as a
package:

- backend: add this `v2/` directory to `opencode.jsonc` `plugins`
- TUI: add this `v2/` directory to `cli.json` `plugins`

The backend uses the public Promise plugin `session.context`,
`tool.execute.after`, and `skill.transform` seams. The TUI uses the public app
slot, global keymap layer, slash/palette commands, dialogs, and toasts. V2 does
not expose the V1 prompt-replacement API, so hashtag autocomplete remains a V1
capability; V2 expansion itself occurs immediately before provider dispatch.
