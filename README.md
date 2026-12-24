# OpenBW

An open-source implementation of the StarCraft: Brood War engine, with a browser-playable sandbox. This fork includes desktop and mobile controls, optional computer opponents, replay recording, and peer-to-peer multiplayer.

This is not StarCraft: Remastered. Game graphics, sounds, and data are not included. You need the original game archives to run a local game.

## Run Locally

Run all commands below from the repository root unless stated otherwise.

### Requirements

- Git.
- [WASI SDK 33](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-33), extracted for your operating system.
- Python 3 for the local HTTP server, or another static web server.
- A browser with WebAssembly support.
- The three game archives listed below for playing and headless tests.

The base browser build does not require SDL, CMake, BWAPI, npm, or a StarCraft installation at compile time. Node.js is only needed for the optional headless checks.

### 1. Get The Source

```sh
git clone https://github.com/Pepper-Ng/openbw.git
cd openbw
```

### 2. Add Game Data

Copy these files from your StarCraft: Brood War installation into the following locations. The names are case-sensitive on Linux and some web servers.

```text
web/data/STARDAT.MPQ
web/data/BROODAT.MPQ
web/data/patch_rt.mpq
```

Create the data directory if necessary. These copyrighted archives are ignored by Git and must not be committed or deployed with the site.

Local builds require the files above and report an error if they are missing. The browser caches loaded archives in IndexedDB. Stamped production builds also have the external-download fallback configured in [web/openbw.js](web/openbw.js); the static site itself does not contain game data.

### 3. Build WebAssembly

#### Windows / PowerShell

Set `WASI_SDK` to your extracted SDK directory, then run:

```powershell
$env:WASI_SDK = 'C:\tools\wasi-sdk-33.0-x86_64-windows'
& .\web\build-wasm.ps1
```

Alternatively, pass `-WasiSdk <directory>` to the script. Its default lookup is `%LOCALAPPDATA%\OpenBW\tools\wasi-sdk-33.0-x86_64-windows`.

#### Linux / macOS

Set `WASI_SDK` to the SDK directory for your platform:

```sh
export WASI_SDK=/absolute/path/to/wasi-sdk
bash web/build-wasm.sh
```

Both scripts produce `web/openbw.wasm`. The generated module is ignored by Git. Each build writes a temporary module and renames it when complete, so the web server cannot serve a partially written build.

### 4. Serve And Play

```sh
python -m http.server 8000 --bind 127.0.0.1 --directory web
```

Use `python3` if that is your Python 3 command. Open [http://127.0.0.1:8000/](http://127.0.0.1:8000/). Do not open the HTML directly using `file://`.

For the first run, select **Weave** and leave every opponent set to **None**, then select **Start Game**. This only needs the base module built above. Other listed maps are fetched from external sources; you can also load a local `.scm` or `.scx` file.

Weave is bundled under CC BY 4.0; see [map attribution](web/maps/ATTRIBUTION.md).

## Controls

### Desktop

- Click a friendly unit to select it; drag to box-select. Shift-click adds to the selection.
- In either HUD, click a unit in the selection panel to select it alone. Shift-click removes one unit. Ctrl-click keeps matching units; Ctrl+Shift-click removes them. Compact uses the space between the minimap and commands before scrolling the group.
- Right-click ground, resources, or another unit for a contextual order.
- Use command-card buttons or their configured shortcuts for other actions. A matching letter is highlighted in the name; other keys use a small badge.
- Hold Shift to queue movement and supported commands, including tank transformations.
- Esc cancels placement, targeting, or a submenu first. Otherwise, it cancels the last queued production item, or the item in progress if it is the only one.
- Ctrl + a number assigns a control group. Press the number twice to center the group. **Settings > Controls** lists occupied groups, their unit counts and combined health.
- Press backquote to select the next idle worker. Use Ctrl+F2 through Ctrl+F4 to store camera positions and F2 through F4 to recall them. Middle-drag pans the map. Configure edge speed and captured pointer sensitivity under **Options > Controls**.
- Pan with the minimap, screen edge, arrow keys, or scroll input. Ctrl + scroll zooms the view. Settings contains pointer-lock options and a fullscreen toggle with matching enter/exit icons.

### Mobile

Touch screens use a dedicated HUD. The menu background and battlefield fill the browser viewport. Controls adjust to the visible area when you rotate the device or the browser bars change size. Tap the gear at the top right of the main menu to open Options.

Choose **Options > HUD > Landscape notch** to adjust the **In-game HUD**. **Screen edge** is the default. **Clear notch** moves the HUD away from the cutout. Command buttons stay clear of the reported cutout in both modes. Safari and installed web apps also offer an independent **Menus** setting, which defaults to **Clear notch**.

In Chrome on iOS, the page requests edge-to-edge rendering from the start. The background fills the browser viewport, but menu controls stay inside the visible, tappable area and clear of the notch. Starting a game or resuming a save from the menu keeps the same page and the width Chrome granted it. Returning to the menu loads a clean page with the same layout rules.

Rotating the phone or changing the HUD setting does not reload the game or change its viewport request. Chrome may provide less width after a rotation. If one side is clipped after a direct landscape flip, rotate through portrait before returning to landscape.

In landscape, the mission list and launch panel sit side by side. Options fills the landscape screen and groups settings into two columns when space allows. Use the category buttons on the left to switch tabs. Reset tab, Cancel and Apply stay at the top as you scroll. In portrait, switch game modes from the bottom bar. On portrait phones, use the back arrow in Options to edit other categories before applying changes.

- Tap a friendly unit to select it. With a unit selected, tap ground, resources, or enemies for a contextual order.
- **Options > HUD > UI size** adjusts the top-left toolbar as well as gameplay buttons. At 100% the toolbar buttons look 33 pixels wide but keep a 44-pixel tap area.
- **Options > Controls > Contextual actions** sets tap priorities for workers, Medics, boarding and following. Choose Assisted, Balanced or Explicit, then change individual actions. A hold uses the alternative. An explicit command takes priority over these rules.
- **Options > Actions > Customize command layouts** edits each unit's adaptive contextual card. Pick a slot, then choose the command. Choosing a command twice swaps its positions. More contains the remaining orders. The options export includes these layouts.
- Quick Actions includes **Army** (visible combat units, up to 12), **Builder** (nearest idle worker to the view center), **Follow** and **Deselect**. Drag the map to stop following. Tap outside the panel to close it without giving an order.
- Tap a selection tile to isolate it, double-tap to keep matching units or hold to remove it. Tap a single selected tile to center the camera. Hold a numbered slot in Controls to assign a group. Tap twice to center. Pinned groups show health and unit count.
- Queue and Inspect are mutually exclusive. Tap the active indicator to exit. The **Selection & building help** section offers a targeting radius, army priority, construction grid, magnifier and selection restoration after Builder. In solo play, you can select an idle worker on losing selection or repeat placement with a different idle worker. Confirm each placement separately.
- **Options > HUD** sets the visible group count, production overview, briefing playback and optional solo camera jumps to attacks when idle. Controls lists recent attack locations.
- Hold, then drag to box-select. Use two fingers to pan and pinch to zoom.
- **Options > Controls > Touch gestures & device > Long press** sets the hold time for alternate orders, box selection, command details, unit tiles and control groups. Choose 150–500 ms in 50 ms steps. The default is 350 ms. Double-tap timing is independent.
- **Options > Actions** sets separate landscape and portrait button sizes. Small, Balanced and Large work with command scale and HUD size. Targets shrink to fit the available space down to 44 CSS pixels. **Command hand > Left** swaps commands and the minimap.
- **Options > Controls** sets the SCV tap priority for damaged friendly mechanical units. Repair first is the default. Hold to board a damaged bunker or transport when possible. With Enter if possible, hold to repair instead. Select mode selects your own damaged unit; hold for repair. Explicit Repair remains available. Choose Attack, Repair, Gather or Move for the worker shortcut. Other actions stay in More.
- Press and hold a command for details without issuing it. Tap the selection heading twice to center the camera. Use the ellipsis for queue mode, inspection, groups, messages or a temporary HUD collapse. Vibration and screen wake lock are opt-in and depend on browser support.
- **Options > HUD** controls subtitles and instructional tips. Tap a subtitle to read the full message log. Objectives start collapsed on the right. Choose Expanded or Menu only, or replace the right tab with a toolbar icon.
- **Options > Actions > Portrait construction** puts the combined building palette beside the minimap by default. Choose **Wide** for a full-width palette above it. Overflow pages keep Cancel accessible. **Building labels** can override the normal command labels.
- **One-tap shortcut** pins queue mode, details, control groups, the mission log or HUD visibility next to Settings. You can keep the quick menu too.
- Adaptive + Contextual essentials keeps workers and scouts in four reserved cells, and combat/caster commands in six where abilities need them. Stop remains in place while idle; common abilities retain their cells when unavailable or toggled.
- Unarmed support units show Move instead of Attack when selected without armed units. Medics expose native targeted Heal; mixed Marine/Medic groups retain both Attack and Heal. Caster defaults come from fixed unit profiles rather than research order; empty transports keep a disabled Unload button.
- **More** shows secondary commands such as explicit movement, worker repair/gathering and less common abilities. Back returns to the primary card. Native hotkeys remain available on either page.
- **Settings > Controls** contains queue mode, command details, zoom, and control groups. Hold a group button to assign it; tap to recall it.
- On touch screens, Controls uses labelled order toggles and compact group/zoom rows. **Gesture guide** opens the instructions separately; Back returns to Controls.
- With Touch controls, tap or drag to preview a building location, then select Confirm. Cancel abandons placement.
- **Options > Controls > Touch building placement** defaults to **Pan map**. Tap to position the preview, drag to pan beneath it, or tap again to reposition it. Choose **Move outline** to drag the preview directly.
- Two-finger pan/zoom works during placement in either mode, without cancelling. Camera-drag mode keeps the preview screen-anchored while panning or zooming, with normal snapping to the build grid.

On iPhone, a normal Safari tab may not support fullscreen. Use Safari's **Add to Home Screen** option and launch the app from its icon for a standalone window.

### Interface Options

Open **Options** beside the title, or **Settings > Options** during play. The start screen has separate Campaign, Sandbox and Multiplayer tabs. Sandbox remembers the last successful setup in this browser. **Reset setup** selects Weave with no opponents.

The game menu opens separate views for Objectives, Save game, Controls and Game settings. Fullscreen keeps the system pointer free by default. For continuous edge scrolling, enable **Game settings > Lock mouse to window** and click the map. Opening the menu releases capture. With mouse lock enabled, the browser returns the pointer to the map position where capture started.

- Select Automatic, Touch, or Mouse & Keyboard input independently of the visible action buttons.
- Choose contextual essentials or full actions. Contextual SCV orders remain available in either mode.
- Use an adaptive layout or a three-column grid. Grids scroll beyond nine commands.
- Choose a combined building strip or separate Basic and Advanced grids.
- Hide locked units/buildings or show them disabled.
- Adjust UI size from 75% to 150%, with Small, Medium and Large presets. Resources scale gently with this setting and the screen width.
- Campaign speech and briefings start about 15% smaller than the original interface and scale with UI size, including text, portraits and spacing. Readability minimums and viewport bounds limit the smallest/largest sizes; long text scrolls inside its block.
- **Options > HUD > Briefing portraits** applies to both Compact and Classic. Automatic plays idle and talking clips according to the mission script unless the device requests reduced motion. You can force animation or select static icons. If the decoder or a clip is unavailable, the speaker icon remains visible.
- Set minimap size independently from 50% to 200%. Its on-screen size stays independent of world zoom.
- Choose **Objectives location**: expanded/collapsed on screen, or **Settings menu only**. The live objectives appear in exactly one location; mission timers and counters stay on screen. Menu objectives use their own readable page without the standalone overlay decoration.
- When hidden objectives change, a brief **Objectives updated** button opens them. An unread marker remains until viewed. Initial objectives and save-recovery history do not generate notifications.
- Pin Pause on screen or keep it in the game menu. Multiplayer cannot be paused.
- Pin Sound and Fullscreen beside Settings or keep them in the game menu.
- Set master, gameplay and mission volume under **Audio**. Mute preserves the volume settings. Choose **Actions > Button style > High contrast** for stronger button outlines.
- **Reset tab** resets the current category. Select **Apply** to save the changes or **Cancel** to discard them.

**Options > Actions** offers Compact presets and separate command sizing, labels and desktop panel position. **HUD** includes unit health, group tiles, idle workers, text size, color cues, notification settings, diagnostics and optional frame and resolution limits. Lowering the battlefield height increases minimum zoom. **Transfer preferences** exports settings and shortcuts as JSON. Apply an imported preview to keep it.

### Campaign progress and recovery

After a mission, switch between **Summary** and **Statistics** to compare player results. The action buttons stay visible on both tabs. Use the arrows below the table to see more players when space is limited.

Open **Saved games** for previews, resume, backup and deletion. Filter to the selected mission. **Mission intel** shows the recorded objective after the first briefing and the last win and best time after victory. These records stay in this browser, separate from saves and progress codes. Tap a voiced transcript line to replay it. **Skip watched** applies only after a briefing finishes and preserves restart confirmation.

- Progress codes store numbered victories independently for each edition. Old six-character codes still work. Applying a code never removes victories. Codes do not contain saved games.
- Briefings show a translucent dialog over a frozen battlefield. Play, pause, resume, advance to the next line or review the transcript.
- Objectives are read-only. A check means the corresponding mission condition is currently met. Counts reflect the original rules: Wasteland counts living, completed Marines, including your starting force. Losses can lower the count. Survival goals and goals without a verified link to a condition stay plain text. Loading a save recalculates these indicators from the restored game.
- **Continue** restores the selected mission's autosave. The two preceding autosaves remain available under **Saved Games** as new checkpoints rotate in. A fresh start asks before replacing an existing autosave. Use a manual save to keep a checkpoint indefinitely.
- Use F5 to quick save and Shift+F5 to quick load. F9 still opens objectives. Named manual slots and the per-mission quick save are separate from autosaves. Successful autosaves pulse the Settings disk twice unless disabled. Failures still show a message.
- Use **Import and storage** to restore an exported JSON file to a manual slot. Importing does not unlock missions. Loading verifies game data, mission compatibility and replay results.

### Sandbox setups

Use **Maps & saved setups** to preview terrain on demand, filter maps or save named configurations. Previewing may load the game archives. Solo practice can set starting resources or reveal the map. These options do not apply to multiplayer. For a listed map use **Game settings > Restart sandbox** to launch the saved setup again.

Options preview immediately. **Apply** saves them in this browser; **Cancel** restores the previous settings. Opening Interface Options pauses a running single-player game and restores its previous pause state on close.

Automatic menu defaults follow the screen's pointer profile, not the most recent mouse or touch event. Switching devices therefore does not change explicitly configured menus.

### Classic Touch (landscape only)

On a touchscreen, choose **Options > HUD > Landscape HUD > Classic Touch** and select **Apply**. Compact is the default. Turning the device upright restores Compact; rotating back restores the chosen landscape HUD. The desktop HUD preference is independent.

- Classic Touch uses the full 3×3 command card and separate Basic and Advanced building grids. All available commands fit on one page for up to nine actions. Very short screens use two rows when three 44-pixel rows cannot fit. Overflow pages keep Cancel accessible. Compact retains your custom layouts and More menu.
- **Classic icons** places the command icons directly in the console frame. The current order uses a bright, pale icon instead of a permanent outline. High contrast and accessible colors retain stronger cues. Hold an icon for its name, requirements and cost. Choose **Actions labels** to use your usual label settings.
- **In-game HUD** controls the minimap and top controls in landscape. Enlarging the map uses space from the center bar. Choose **Clear notch** to move the map inward on the cutout side. The setting only reserves space when the browser reports an inset.
- Single units show their wireframe beside their stats. Groups use up to two rows of six. The portrait yields space when necessary. Swipe across the group on especially narrow screens to reach remaining tiles. Selection and production controls stay above the home indicator.
- Select one unit to see applicable armor, shield and weapon upgrades. The number on an icon is the upgrade level. Adjacent numbers show current armor or weapon damage; `8×2` means two hits of eight damage before defenses. Tap the unit heading for full labels, kills and available ammunition, including on Compact. Double-tap to center the camera.
- Choose **Low** to keep the center bar at a fixed height. Unit icons shrink to fit both rows. **Balanced** and **Large** allow the bar to grow for larger tiles.
- Show the frame always or only with a selection, and choose hidden, static or animated portraits. The portrait window yields space to controls on very narrow screens. The race frame and optional animations use the same game files as the desktop console.
- Tap or drag the minimap to pan. With an order active, tap the minimap to target it. Use **Options > Actions** for button size, command hand and labels. Hold a command for details. **Hide HUD** temporarily restores the full battlefield.

### Classic Desktop Console

Select **Options > HUD > Desktop HUD > Classic console** for an optional desktop interface. Compact remains the default. Desktop Classic requires a mouse/trackpad viewport of at least 960 x 640. Smaller windows use Compact without losing the saved preference.

- Original Terran, Zerg and Protoss console frames load from the game archives already opened by the engine. Artwork is never bundled with the web files. If a frame is missing, Options reports that the classic layout is using built-in styling.
- A single selection shows vitals under the wireframe and combat stats under the unit name. Hover over an equipment icon for its value and upgrade level. Active production takes priority over equipment.
- The minimap sits at bottom-left, unit wireframes/status in the middle, and a 3x3 command card at bottom-right. Panel contents use the original dialog coordinates. Widescreen layouts extend only the center panel, preserving frame corners and side-panel proportions.
- Commands use the original icon-only cells; hover details show action names, keyboard hints, costs and unavailable-action reasons.
- With Classic active, use **Options > HUD > Unit portraits** to choose static icons (default), **Animated from game files**, or the pixel-art radio preview. Compact has no portrait window.
- **Animated from game files** plays the idle and response clips from your loaded archives. It uses the 60 × 56 SMK2 portrait format at 10 fps. Rebuilt engines use the selected unit's acknowledgement playback to drive the talking state. Older engines fall back to selection and order events. Missing portraits fall back to static icons.

Build the optional portrait decoder separately with `& .\web\build-wasm.ps1 -Portraits` on Windows or `PORTRAITS=1 bash web/build-wasm.sh` on Linux/macOS. The Docker build includes the decoder. The browser loads `web/portraits.wasm` on demand. No video conversion or additional game downloads are required. Set `OPENBW_PORTRAITS=1` to include archive playback in the browser tests.
- The battlefield extends into the console's lower center opening, right up to its visible frame edge. The taller side panels overlap it. Rendering and mouse input follow the original artwork's outline; panel surfaces block map clicks, while the opening remains playable.
- Move the mouse to the outer game-window edge to scroll, including across the console. The terrain/console boundary does not trigger scrolling. Menus and minimap dragging suspend edge scrolling.
- Click or drag the minimap to pan; right-click it for contextual orders. Armed targeted orders and Shift queueing use the normal native command path.
- Basic and Advanced construction menus remain separate. Cards with more than nine commands use Prev/Next pages; Cancel stays accessible and keyboard shortcuts remain available across pages.
- UI size scales the console. Minimap size is independent but capped to fit its frame. Mode changes preserve camera center where map bounds allow, retain selection and do not modify the simulation.

### Keyboard Customization

On desktop, open **Options > Hotkeys** before a game or during play. On mobile, use the smaller **Keyboard shortcuts…** entry under **Options > Controls** or **Settings > Controls**; the Hotkeys tab does not occupy the mobile navigation. It remains available for external keyboards.

Search by unit, producer, ability or action. Select a binding and press a key or chord; use **Unbind** or **Reset** for an individual action.

On wider screens, the command, key and Unbind/Reset tools share one compact row. The key button's tooltip identifies default/custom bindings; custom bindings also have a highlighted outline.

- Classic uses the engine's original shortcuts. Grid assigns QWE / ASD / ZXC, then additional unused letters, in command-card order.
- Custom bindings override either base profile. For example, assign **A** to **Train Terran Marine** instead of M.
- Bindings use physical key positions, including function, arrow, punctuation and numpad keys. Ctrl, Alt, Shift and Meta can be part of a chord; modifier keys alone remain available for selection and queuing.
- Shift queues ordinary commands unless an explicit Shift shortcut matches. Control groups, camera movement, Cancel and interface actions are also reassignable.
- Conflicting shortcuts in the same context must be resolved before Apply. Different production buildings can reuse a key. New runtime conflicts produce a visible message instead of executing an ambiguous command.
- Escape cancels key capture; **Use Escape** assigns Escape. Escape always closes Options even when the game's Cancel binding changes.
- Browser and operating-system shortcuts cannot all be captured. Common reserved combinations are rejected.
- Button hints and Controls help reflect the current bindings. Matching single-letter keys highlight the character in the name; other keys use a badge. Escape is displayed as **Esc**, numpad digits as **#7**, for example. The implicit Esc shortcut on Cancel/Back is omitted. Modifier chords retain their full hint.
- Hiding an action button does not disable its keyboard command, and unbinding a key does not disable its button.
- Disabled actions explain why they cannot run, through the normal error toast and command details. Research/prerequisite requirements, busy buildings, empty transports and unready/invalid building previews have explicit reasons.

Apply persists keyboard settings with the interface preferences. Cancel discards the edits. Existing alternate-Escape preferences migrate to the **Alternate Cancel / Back** binding.

Per-unit custom button sets are not yet exposed.

## Optional Computer Opponents

The base build does not include bots. Selecting one requires its separate module:

| Opponent | Browser Module |
| --- | --- |
| ZZZKBot | `web/openbw-bot.wasm` |
| McRave | `web/openbw-mcrave.wasm` |

The bot scripts fetch their own BWAPI and bot sources and require Bash, CMake, Python 3, Git, and WASI SDK. With `WASI_SDK` set, run:

```sh
bash web/bot/vendor.sh
bash web/bot/build-web.sh
BOT=mcrave bash web/bot/build-web.sh
```

These are optional, heavier builds. They are separate from the Windows PowerShell base-build script. See [the bot integration notes](web/bot/README.md) for architecture and porting details; some older status notes there describe earlier versions of the integration.

Bot behavior remains experimental. In particular, McRave has known problematic code paths in this port.

## Multiplayer And Replays

Once connected, lobby members can exchange short messages. The lobby shows peer round-trip times when the browser reports them. Use the per-player loading bars to see who is waiting for data.

**Host a game** and **Join with a code** use WebRTC data channels with copy-and-paste connection setup. Both players need matching application builds and map data. This does not start a dedicated game server. Restrictive NAT or firewall configurations can prevent a connection because this setup has no TURN relay.

Games record a Brood War `.rep`; the game-over screen offers **Save replay**. An optional WebSocket bridge is a separate path; its build entry point is [web/build-bridge.sh](web/build-bridge.sh).

## Development Checks

Set `OPENBW_BUNKER=1` with the prepared `terran03` mission to test SCV repair, entry and selection using a damaged bunker.

Set `OPENBW_ENGINE=firefox` or `OPENBW_ENGINE=webkit` to run compatible browser tests with that engine instead of Chromium. For two-client WebRTC coverage, run the signalling server with `WEB_ROOT` pointing at the local web directory, `HOST=127.0.0.1` and a free `PORT`. Set `OPENBW_URL` to this server and `OPENBW_MULTIPLAYER=1` for the test run.

For browser regressions, serve the local build as described above. Use Python with Playwright and Chromium installed. The tests create isolated browser contexts and do not use your saved games. Set `OPENBW_URL` for another local port, `OPENBW_CHANNEL=msedge` for installed Edge, or `OPENBW_CAMPAIGN=1` to test saving and restoring a prepared `terran01` mission.

Set `OPENBW_TOUCH_LONG=1` with Chromium or Edge to run the real-time Weave construction, training and group-control test. The campaign suite compares rendered attack buttons across objective states and screen rotations.

```sh
python web/test_browser.py -v
```

After rebuilding the browser module, use Node.js 20 or newer to run the headless command regressions:

```sh
node web/run-wasm-node.mjs --test-commands
node web/run-wasm-node.mjs --test-interface
node web/run-wasm-node.mjs --test-hotkeys
node web/run-wasm-node.mjs --test-gameplay-ui
node web/run-wasm-node.mjs --test-classic-hud
```

The runner loads the local MPQs and bundled Weave map. It checks queued input, control groups, Esc cancellation, refunds, and tank-mode transitions against the real WebAssembly engine.

The interface and hotkey checks also run without game archives. After changing native shortcut tables, regenerate their pre-game catalog with `node web/generate-hotkey-catalog.mjs`. The hotkey checks verify that the committed catalog matches the native sources.

To render a headless framebuffer image instead:

```sh
node web/run-wasm-node.mjs web/frame.ppm
```

The PPM output is ignored by Git. Node may print an experimental WASI warning.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Missing local game data | Check all three MPQ paths and filename casing above. |
| Computer-opponent module is missing | Set all opponents to None, or build the selected bot module. |
| HTML returned instead of WebAssembly | Check the server URL and that the requested `.wasm` file exists. |
| Changes do not appear | Rebuild after C++ edits, then reload with the browser cache disabled or a fresh URL query string. |
| A phone shows an empty edge or a misplaced tap after rotation | Open `?viewport-test=menu` without loading a mission. **Open game test** moves the targets to the visible edges without a reload. **Return to menu test** loads a new page with inset controls. Check the green left edge and yellow right edge, then tap **Left** and **Right**. **Fit** shows the request, not the width granted. **Tap** shows the last press the page received. For the same readout during a mission, use `?campaign=1&viewport-debug=1`. Open the normal URL to turn it off. |
| A listed map fails to load | Try bundled Weave or a local map file; other maps need external network access. |
| Game stalls or stops updating | Inspect the browser console. Include the error, browser, map, selected unit, and preceding action in a bug report. |

This is an experimental engine and sandbox, not a fully certified replacement for the original game. A working base-game smoke test does not establish that every ability, bot, map, or multiplayer configuration works.

## Deployment

Portainer builds the browser module from the [Dockerfile](Dockerfile) using the WASI SDK, then serves the static site with Nginx. No GitHub Actions workflow or container registry is required. Optional computer-opponent modules are not included in this standard build; build them separately using the steps above. No game archives are included.

Deploy [compose.yml](compose.yml) as a Git-backed Portainer stack from the `master` branch and enable Git auto-updates (for example, a five-minute interval). Portainer checks out the changed source and rebuilds the service locally. The Compose file publishes port `18082`; configure your reverse proxy to forward to the Docker host on that port. No domain name is required by the repository.

## Source Layout

| File | Purpose |
| --- | --- |
| [bwgame.h](bwgame.h) | Simulation, orders, and game rules. |
| [web/sandbox.h](web/sandbox.h) | Playable sandbox UI and command serialization. |
| [web/wasm_main.cpp](web/wasm_main.cpp) | Browser-facing engine exports. |
| [web/wasm_backend.cpp](web/wasm_backend.cpp) | Software framebuffer and input backend. |
| [web/openbw.js](web/openbw.js) | Asset loading, browser input, rendering, and startup. |
| [web/net.js](web/net.js) | Peer communication and lockstep scheduling. |
| [web/build-native.sh](web/build-native.sh) | Optional native sandbox build using Clang and SDL2. |

This fork is based on [heiner/openbw](https://github.com/heiner/openbw). For the separate native BWAPI integration, see [OpenBW/bwapi](https://github.com/OpenBW/bwapi); it is not required for the base browser build described above.
