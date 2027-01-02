# planecrashsandbox

<!-- omgithub:readme:start -->
## 🚀 Build, play, and remix with OMGithub

**Remixed using [OMGithub.com](https://go.ondev.store/).**

[![OMGithub](https://img.shields.io/badge/OMGithub-Open%20project-orange?style=for-the-badge)](https://go.ondev.store/afton65/planecrashsandbox)
[![GitHub](https://img.shields.io/badge/GitHub-Source-181717?logo=github&style=for-the-badge)](https://github.com/afton65/planecrashsandbox)

- 🎮 [Open the project](https://go.ondev.store/afton65/planecrashsandbox).
- ✨ [Remix this project](https://go.ondev.store/afton65/planecrashsandbox?remix=1).
- 💻 [Explore the source](https://github.com/afton65/planecrashsandbox).
- 🛠️ [Check build runs](https://github.com/afton65/planecrashsandbox/actions).
- 🐛 [Report an issue](https://github.com/afton65/planecrashsandbox/issues).
- 👤 [Explore the creator's projects](https://go.ondev.store/afton65).
- 🌍 [Create with OMGithub](https://go.ondev.store/).
- 🧬 [Explore the remix source](https://github.com/afton65/planecrashsandbox).
<!-- omgithub:readme:end -->

# A320 Flight & Crash Lab

A browser-based 3D Airbus A320 flight and crash sandbox built with Three.js (WebGL2). It features an A320 with procedural livery, HDRI-based sky, realistic PBR lighting with real-time sun shadows, procedural terrain and airport, flight dynamics, touch/keyboard controls, FLEX-style smooth flight-control augmentation, rigid-body debris and fire. Damaged structural airframe parts shatter into random geometry-preserving shards, and trees can be struck and felled by both the aircraft and flying debris (with foliage/smoke effects). Warnings and the control hint are compact and centered at the top of the screen. There is no blocking crash window: the aircraft orbits the wreck site when destroyed and the always-available **РЕСТАРТ** button in the top-right corner restarts the current mode.

## Controls

- **Joystick (bottom left):** drag **down** to pull back and climb, drag **up** to push the nose down and descend; left/right rolls the aircraft (yoke/airliner convention)
- **Throttle slider (top right):** engine thrust
- **Gear / Brake buttons:** landing gear and wheel brakes (`G`, `Space`)
- **РЕСТАРТ (top right, always visible):** restart the current mode; **В ВОЗДУХЕ / НА ВПП** buttons (bottom right) start a fresh flight in the air or on the runway
- **Keyboard:** `W/↑` descend, `S/↓` climb, `A/D` or `←/→` roll, `Q/E` rudder, `Shift`/`Ctrl` or `Z/X` throttle, `G` gear, `B`/`Space` brake, `V` view, `M` sound, `R` restart, `1` air start, `2` runway start

## Lighting

PBR image-based lighting from a PMREM sky environment, a warm key sun aligned with the bright spot of the HDRI sky, sky/ground hemisphere fill and bounce rim light, real-time PCF shadow maps (aircraft, airport buildings and debris cast shadows on the terrain; on the full-quality path trees and shards cast shadows too), ACES filmic tone mapping and matching atmospheric fog. On software WebGL renderers (llvmpipe/SwiftShader) the app automatically switches to a lighter quality profile (no MSAA, smaller shadow maps, tree/shard shadow casting off) to stay interactive.

## Build & run

```bash
cd tools && node build.mjs   # bundle src/main.js -> game.js
cd .. && python3 -m http.server 3000
```

Then open `http://localhost:3000`.

Assets (`assets/`, ~54 MB of sky HDRI/JPEG, grass textures and fonts) plus the bundled `game.js` total ~55 MB.

Rendering was verified in headed Chromium using ANGLE (Mesa Vulkan on **llvmpipe**) — that is CPU software rendering, not hardware GPU acceleration. On a real device the same WebGL2 scene runs on the system GPU at the full-quality profile.
