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

A browser-based 3D Airbus A320 flight and crash sandbox built with Three.js and WebGPU (with automatic WebGL fallback). It features an A320 with procedural livery, HDRI-based sky, procedural terrain and airport, flight dynamics, touch/keyboard controls, detachable parts, rigid-body debris, fire, smoke and crash reporting.

## Controls

- **Mouse / touch joystick (bottom left):** pitch and roll
- **Throttle slider (top right):** engine thrust
- **Gear / Brake buttons:** landing gear and wheel brakes (`G`, `Space`)
- **Keyboard:** `W/A/S/D` or arrows (pitch/roll), `Q/E` rudder, `Shift`/`Ctrl` or `Z/X` throttle, `G` gear, `B`/`Space` brake, `V` view, `M` sound, `R` restart, `1` air start, `2` runway start

## Build & run

```bash
cd tools && node build.mjs   # bundle src/main.js -> game.js
cd .. && python3 -m http.server 3000
```

Then open `http://localhost:3000`.

Assets (`assets/`, ~54 MB of sky HDRI/JPEG, grass textures and fonts) plus the bundled `game.js` total ~55 MB.

Rendering was verified in headed Chromium via SwiftShader/llvmpipe (CPU software rendering); on a real device WebGPU/WebGL uses the system GPU.
