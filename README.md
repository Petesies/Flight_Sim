# Aerie

A low-fi 3D flight simulator that runs locally in your browser. It has:

- **Two aircraft**, each with a 6-degree-of-freedom flight model and a simulated cockpit with working instruments:
  - **Skylark T-1**, a forgiving high-wing piston trainer.
  - **Swift J-2**, a fast jet trainer with retractable gear.
- **An endless procedural world**: continents, mountain ranges, rivers, lakes, forests, towns and airports. The same seed always makes the same world, and a new seed makes a new one.
- **Time of day, clouds and wind**, a moving map, procedural engine and wind audio, and keyboard, mouse or gamepad control.

Graphics are deliberately flat-shaded and low-poly. On a laptop RTX 3050 Ti it holds 60 fps at 1080p.

![The Skylark climbing out of its home airport](docs/chase.png)

| Skylark cockpit | Swift cockpit with HUD |
|---|---|
| ![Skylark cockpit](docs/cockpit-skylark.png) | ![Swift cockpit](docs/cockpit-swift.png) |
| **Moving map** | **Dusk approach** |
| ![Map](docs/map.png) | ![Dusk](docs/dusk-approach.png) |

---

## Quick start

You need **Node.js 18 or newer** ([nodejs.org](https://nodejs.org), the LTS installer) and a current **Chrome, Edge or Firefox**. Nothing else is required: the sim has no build step, and its 3D engine (three.js) ships in the `vendor/` folder.

### Windows

1. Create the desktop shortcut once. Open PowerShell in this folder and run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File tools\install-shortcut.ps1
   ```
2. Double-click **Aerie Flight Sim** on your desktop. A small console window opens, and the sim opens in your browser.
3. To stop the sim, close the console window.

You can also start it without the shortcut:
- Right-click `Start-Aerie.ps1` and choose **Run with PowerShell**.
- Double-click `Start Aerie.bat`. This only works where batch files are allowed, so see Troubleshooting.
- Run `node server/serve.mjs --open` from any terminal.

### macOS and Linux

```sh
./start-aerie.sh          # or: node server/serve.mjs --open
```

### Manual start

Run `node server/serve.mjs`, then open **http://localhost:8080/**. If port 8080 is busy, the server tries 8081, 8082 and so on, and prints the address it chose. If you start Aerie while it is already running, it opens the running copy and does not start a second one.

> Opening `index.html` directly from disk will **not** work. Browsers block ES modules and web workers on `file://` pages, so always go through the local server.

---

## Your first flight (Skylark, runway start)

1. In the menu, choose **Skylark T-1**, **Runway**, **Morning**, then **Fly**.
2. You are lined up on runway 36 (facing north). The cockpit view shows the panel. The instruments are:
   - **Top row:** airspeed, attitude, altimeter.
   - **Bottom row:** turn coordinator, heading, vertical speed.
   - **Also on the panel:** RPM, flaps and trim.
3. **Shift+R** sets full power. Keep it straight with **Q / E** (rudder and nose-wheel steering).
4. At about **55 kt**, hold **S** (or **↓**) to raise the nose about 10° above the horizon, and keep it there until the wheels leave the runway (about 60–65 kt).

   Pull too hard and you scrape the tail. That costs you speed and climb, but it isn't a crash.
5. Once you're airborne, let go. The runway start sets take-off trim, so the Skylark climbs out on its own at about 65–70 kt. Use **]** (trim nose up) and **[** (trim nose down) to adjust the attitude it holds hands-off.
6. Turn with **A / D**. Bank about 20–30° and add a little back pressure.
7. Press **M** for the map. The magenta symbols are airports, with their runway headings.
8. **To land:**
   - Line up a few miles out and reduce power until you descend at about 500 ft/min.
   - Add flaps with **X** below 85 kt.
   - Hold about **65 kt** on the approach.
   - Over the runway threshold, pull power to idle with **Shift+F** and gently raise the nose to flare.
   - After touchdown, hold **Space** to brake.

   The HUD shows your touchdown rate: under 200 ft/min is a butter landing.

If it goes wrong, **Backspace** restarts and **Esc** returns to the menu. Choose **Final approach** to practise landings straight away, or **In the air** to go sightseeing.

### The Swift J-2

The Swift is a jet. Engine spool-up takes a few seconds, so plan power changes ahead. It stalls at about 105 kt clean and rotates at 135 kt.

- **G** raises and lowers the gear.
- Don't lower the gear above 220 kt.
- Don't extend flaps above 200 kt.

The cockpit has a head-up display (HUD) with a flight-path marker. Put the marker on the runway touchdown zone and hold about 140 kt on the approach.

---

## Controls

| Action | Keys | Notes |
|---|---|---|
| Pitch | **W / S** or **↑ / ↓** | **S** / **↓** pulls the nose up (yoke-style). Menu option: invert pitch. |
| Roll | **A / D** or **← / →** | |
| Rudder | **Q / E** | Also steers the nose wheel on the ground. |
| Throttle | **R / F** (hold) | **Shift+R** full power · **Shift+F** idle. |
| Flaps | **X** extend · **Z** retract | One notch per press. |
| Elevator trim | **]** nose up · **[** nose down | Hold to trim. |
| Gear | **G** | Swift only. |
| Wheel brakes | **Space** (hold) | |
| Parking brake | **B** | |
| Engine on/off | **I** | |
| Views | **1** Cockpit · **2** Chase · **3** Orbit · **4** Fly-by · **5** Tower | **C** cycles through them. |
| Look / orbit | Drag with the mouse | The wheel zooms. Double-click re-centres. |
| Mouse yoke | **U** | The mouse position relative to the screen centre becomes the stick. |
| Time of day | **N** later · **Shift+N** earlier | |
| HUD · Map · Help | **H** · **M** · **F1** (or **?**) | |
| Pause · Restart · Menu | **P** · **Backspace** · **Esc** | |

**Gamepad (standard layout, e.g. Xbox):**

| Control | Action |
|---|---|
| Left stick | Pitch and roll |
| Right stick X | Rudder |
| RT / LT | Throttle up / down |
| A | Brakes |
| B / X | Flaps down / up |
| Y | Gear |
| RB / LB | Trim nose up / down |
| View | Cycle views |
| Menu | Pause |

**Joysticks / HOTAS:**

| Control | Action |
|---|---|
| X / Y axes | Roll and pitch |
| Twist | Rudder |
| Throttle slider | Throttle |
| Trigger | Brakes |
| Buttons 2–4 | Flaps and gear |

---

## The menu

| Option | What it does |
|---|---|
| **Aircraft** | Skylark (learn here) or Swift (fast and less forgiving). |
| **Start** | On the runway, 6 km out on a 3° final approach, or in the air at cruise. |
| **World seed** | Any word or number. The die button picks a random seed. Your home airport is always at the centre of the world. |
| **Time of day** | Dawn to night. At night, runway, approach and town lights come on. |
| **Clouds, wind** | Wind brings turbulence, and the windsocks show which way it blows. |
| **View distance** | Near, medium or far. Use near if your frame rate drops. |
| **Invert pitch, volume** | Settings are saved in your browser. |

---

## Troubleshooting

**The `.bat` file flashes and closes, or says "The command prompt has been disabled by your administrator".**

Your Windows has a policy that blocks `cmd.exe`, which also breaks `npm run ...`. Use the desktop shortcut from `tools\install-shortcut.ps1` or `Start-Aerie.ps1` instead. Both run `node.exe` directly. For tests, run `node --test test/` instead of `npm test`.

**"node is not recognised" or "Node.js was not found".**

Install Node.js 18+ from nodejs.org, then open a new terminal window.

**A black screen, or the message "WebGL not available".**

- In Chrome or Edge, check `chrome://gpu`.
- Make sure hardware acceleration is on (Settings → System).
- On laptops with two GPUs, tell Windows to use the high-performance GPU for your browser: Settings → Display → Graphics.

**Low frame rate.**

- Set view distance to **Near**.
- Make sure the browser uses the NVIDIA GPU (see above).
- Plug in the laptop, since battery mode throttles the GPU.

The frame rate is shown at the bottom right of the screen.

**No sound.**

- Browsers only allow sound after a click. Sound starts when you press **Fly**.
- Check the volume slider in the menu.

**The page doesn't load.**

- Make sure the console window is still open.
- Open the address it shows (normally http://localhost:8080/).

---

## Development

All of these run with plain `node`. No build step is required.

| Command | What it does |
|---|---|
| `node --test test/` | Unit tests for the math, world generation, flight model, audio and cockpit. |
| `node tools/smoke.mjs --gpu` | Drives the real app in headless Chrome. Fails on any console error and saves screenshots to `smoke-output/`. Leave out `--gpu` to use SwiftShader. |
| `node tools/worldmap.mjs aerie 64 1024 map.png` | Renders a world seed (64 km across) to a PNG. |
| `node tools/probe.mjs` | Prints flight-model numbers: trim, climb, turn and glide. |
| `node tools/screenshots.mjs` | Regenerates the README screenshots in `docs/` (uses the GPU). |
| `node tools/make-icon.mjs` | Regenerates `assets/aerie.ico`. |

```
src/core/      headless simulation: math, RNG, noise, atmosphere, flight model, aircraft, world (no DOM)
src/render/    three.js: terrain quadtree and web workers, sky, water, clouds, airports and towns, aircraft models, cameras
src/cockpit/   cockpit interiors and instruments
src/audio/     procedural Web Audio engine, wind and event sounds
src/input/     keyboard, mouse and gamepad
src/ui/        menu, HUD, map and overlays
server/        zero-dependency static server (localhost only)
vendor/three/  three.js r187 (MIT)
```

The design notes live in the project vault (Obsidian): `ClaudeVault/Projects/flight_sim/`. That folder holds the architecture, the decision records (ADR-0001 to ADR-0006), the task board and the user guide.

Third-party code: three.js © 2010–2025 three.js authors, MIT licence (`vendor/three/LICENSE`).
