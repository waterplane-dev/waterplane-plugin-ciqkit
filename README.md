# Garmin simulator

This puts a picture tile on a repo's card on waterplane's Home screen that shows what the Garmin Connect IQ simulator is displaying on the desktop, so you can watch a running test from the couch. Under the picture it says what is running and for how long, what is queued, and whether the simulator is paused. Tap the picture to enlarge it. It needs ciqkit installed on the desktop. Looking never opens, moves or starts the simulator.

## Where to find it
- **Repo card on Home** — the "Garmin simulator" tile, on the cards of the repos you switch it on for: in this plugin's card in Settings › Plugins, or in the repo's ⋯ › set up this repo › Simulators. Off for every repo until you do; once on, it says so when the simulator is not running. The refresh button updates it; the phone's own "update every 2 s" switch keeps it live while the tile is on screen. In the enlarged picture there are three buttons: **Pause 15 min**, **Pause until I resume** and **Resume**, for when you want the computer to yourself.
- **Settings, Plugins, Garmin simulator** — the status line says whether ciqkit was found.

## Settings
- **ciqkit program** — the ciqkit command. If waterplane runs as a service its search path is short, so if the tile says "ciqkit not found", put the full path here.
- **Watch model** — optional; empty uses ciqkit's own default.

On a Mac, the program that runs waterplane needs Screen Recording permission for the picture.

## For developers

- `waterplane-plugin.json` declares `apiVersion` 2.13 (the `api.tile` capability: the core draws the tile, refresh, the 2 s switch and the enlarged view; this plugin ships no UI), two settings and three global actions.
- `ciqkit.mjs` is the pure logic: running ciqkit (`execFile`, no shell, 8 s timeout, bounded output), parsing, and turning `sim peek` plus `sim status --json` into at most 6 lines and a note.
- `host.mjs` runs both commands in parallel on each `read()`. The only file kept is `<dataDir>/frame.png`, overwritten each time; nothing goes to a repo or outbox.
- The hold buttons run `ciqkit hold 15m`, `ciqkit hold --indefinite` and `ciqkit resume`. They are a person's taps only: handled in `api.on("action")`, never `api.handle`, a route or a hook, and no `answers` are declared, so an agent cannot call them.
- ciqkit does not know about this plugin.

Install: add this directory to `~/.config/waterplane/plugin-paths.json`, then `npm run restart` in usmc. Test: `npm test`.
