# Plugins

Arkta's first kind of plugin is a **theme**: one JSON file with colours and no code. Add one in
Settings › Plugins › Add a theme from a file. Its colours go with both styles (Arkta and
Material 3 Expressive); shapes and sizes stay the style's own.

```json
{
  "arkta": 1,
  "kind": "theme",
  "id": "moss",
  "name": "Moss",
  "version": "1.0",
  "author": "You",
  "description": "Soft greens.",
  "light": {
    "background": "#e3eae0",
    "surface": "#f8fbf6",
    "text": "#1a221a",
    "accent": "#3c7a3c"
  },
  "dark": {
    "background": "#101410",
    "surface": "#181e18",
    "text": "#e8f0e8",
    "accent": "#8fce8f"
  }
}
```

| Field | What it is |
| --- | --- |
| `arkta` | The format's version: `1`. |
| `kind` | `theme`. Any other kind is refused for now. |
| `id` | `a-z`, `0-9` and dashes, 40 at most. Adding a file with an id you have replaces that theme. |
| `name` | Up to 40 characters. |
| `version`, `author`, `description` | Optional, shown in Settings. |
| `light`, `dark` | One or both. With only one, that side shows whatever Light or dark is set to. |

Colours are `#rrggbb`:

| Colour | Where | Left out |
| --- | --- | --- |
| `background` | Around the chat: server rail, lists | required |
| `surface` | The chat and pages | required |
| `text` | Text; dimmer text is mixed from it | required |
| `accent` | Buttons, links, selection | required |
| `raised` | Cards, menus, other people's bubbles | white, or a shade above `surface` in dark |
| `own` | Your own XMPP bubbles | from `accent` |
| `danger`, `warn`, `ok` | Errors, warnings, online | Arkta's |

A theme is refused when its text would be too hard to read (contrast below 3:1 against
`background`, `surface` or `raised`). Files can be 64 KB at most.

## How it works

`backend/src/plugins.rs` reads the chosen file, checks it and keeps only what it understood in
Arkta's data folder (`plugins/<id>.json`). `app/src/app/themes.ts` works out all of the app's colours
from it. The themes that come with Arkta are in `backend/assets/themes/`, in the same format.

Plugins that run code don't exist yet. The plan is to run them closed off from the app, with no
access to accounts, messages, files or the network except what the plugin lists and you allow.
