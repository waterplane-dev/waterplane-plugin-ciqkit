# Garmin simulator

This puts a picture tile on a repo's card on waterplane's Home screen that shows what the Garmin Connect IQ simulator is displaying on the desktop, so you can watch a running test from the couch. Under the picture it says what is running and for how long, which of your sessions submitted it, what is queued, and whether the simulator is paused. The picture is the whole watch, bezel and buttons, as the simulator draws it. Tap it to enlarge it. It needs ciqkit installed on the desktop. Looking never opens, moves or starts the simulator.

## Where to find it
- **Repo card on Home** — the "Garmin simulator" tile, on the cards of the repos you switch it on for: in this plugin's card in Settings › Plugins, or in the repo's ⋯ › set up this repo › Simulators. Off for every repo until you do; once on, it says so when the simulator is not running, and when it crashed in the last 15 minutes, how long ago (ciqkit's `crashed_at`). The refresh button updates it; the phone's own "update every 2 s" switch keeps it live while the tile is on screen. When a session's job is running on the simulator, the tile says "Used by" and that session's tab name; tap the name to open it.
- **The enlarged picture** — five buttons. **Pause 15 min**, **Pause until I resume** and **Resume**, for when you want the computer to yourself. **Close the simulator** closes the simulator app: the first tap asks "Close the Garmin simulator? A running job is refused unless you tap Force close." and names the session using it, the second closes it. While a job runs or waits it is refused, and the answer names the job; while paused it closes and keeps the queue. **Force close** asks "Cancel every queued job and close the simulator?", then cancels every queued and running job and closes it. Each answers in words: closed, nothing was running, or why not.
- **Settings, Plugins, Garmin simulator** — the same five buttons, and a status line that says whether ciqkit was found.

## Settings
- **ciqkit program** — the ciqkit command. If waterplane runs as a service its search path is short, so if the tile says "ciqkit not found", put the full path here.
- **Watch model** — optional; empty uses ciqkit's own default.

On a Mac, the picture needs Screen Recording. With ciqkit.app installed (`ciqkit mac-app install`, then allow it in System Settings › Privacy & Security › Screen Recording) ciqkit holds that grant under its own name: when no ciqkit broker is running, the tile's look starts one through the app (ciqkit 1c85337), which leaves again after its idle time. Without the app, the program that runs waterplane needs the grant itself.

## For developers

- `waterplane-plugin.json` declares `apiVersion` 2.13 (the `api.tile` capability: the core draws the tile, refresh, the 2 s switch and the enlarged view; this plugin ships no UI), two settings and five global actions.
- `ciqkit.mjs` is the pure logic: running ciqkit (`execFile`, no shell, 8 s timeout, bounded output), parsing, turning `sim peek` plus `sim status --json` into at most 6 lines, a note and `users`, and turning `sim quit`'s answer into words (`quitAnswer`).
- `host.mjs` runs both reads in parallel on each `read()`. The only file kept is `<dataDir>/frame.png`, overwritten each time; nothing goes to a repo or outbox.
- The picture: `sim peek --watch` (ciqkit b3d4e37), the watch head rather than the display alone. A ciqkit from before it refuses the flag (usage, exit 2); then the plain display peek, and that ciqkit path is not asked for `--watch` again until the setting changes.
- Users (plugin API 2.15): `read()` answers `users`, the running job's `client_pid` (the process that submitted it, as the kernel saw it on ciqkit's socket), from `sim status --json`'s running job, else peek's `running_job`. Both are read anyway, so it costs no call. waterplane walks the pid up to a session and shows that session's name; the plugin never learns which. `client_pid` is null on the TCP transport (Windows) and absent in a ciqkit before 945c27f; then nobody is named.
- The hold buttons run `ciqkit hold 15m`, `ciqkit hold --indefinite` and `ciqkit resume`. The close buttons run `ciqkit sim quit` and `ciqkit sim quit --force` with an 80 s timeout (quit waits for the running step to end, up to 30 s, then closes; the core gives an action 90 s). `sim quit` never starts a broker or the simulator; exit 0 = closed or none was running, 75 = refused (`in_use`, the answer names the running job), 1 = failed, 2 = a ciqkit without `sim quit`.
- All five buttons are a person's taps only: handled in `api.on("action")`, never `api.handle`, a route or a hook, and no `answers` are declared, so an agent cannot call them. The two closes carry a `confirm` sentence (plugin API 2.15), so a 2.15 host asks for two taps.
- The manifest keeps `apiVersion` 2.13 on purpose: a host refuses a plugin that declares a newer minor than its own, and everything newer here is optional. A 2.13 or 2.14 host ignores `users` and `confirm` (no session is named, and the close buttons run on one tap); a 2.15 host draws both.
- ciqkit does not know about this plugin; the plugin depends only on ciqkit's command line.

Install: add this directory to `~/.config/waterplane/plugin-paths.json`, then `npm run restart` in usmc. Test: `npm test`.
