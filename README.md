# One scene, three renderers

![Streams of white, gold and dark shards wind around a mirroring core on an orange stage](./scene.webp)

[NullGraph](https://github.com/flarelink-in/NullGraph), Three.js on WebGPU and Three.js on WebGL draw the same picture from the
same shaders, one at a time, on your own graphics card. This is the code of the live test on
[flarelink.in](https://flarelink.in/?from=github#benchmark). We make NullGraph, so check us: everything that decides a number is
in `src/duel`.

```
npm install
npm run dev        # the test in your browser
npm run measure    # the same without hands, in headless Chrome, and a check that the pictures match
npm test
```

## The scene

Up to 150,000 shards wind around three rails. In the middle stands a core that mirrors them, around it stand 280 slabs, below is a
floor. The sun casts real shadows, the core gets six fresh pictures of its surroundings every frame, and what glows spreads over
five levels. That is 18 passes and 69 draws a frame, with 4 samples a pixel.

## What is the same for all three

- **The shaders.** Motion, materials and glow are one text of WGSL, `duelLook.ts`. NullGraph and Three.js WebGPU run it as it
  stands; for WebGL `glsl.ts` turns the same text into GLSL.
- **Meshes, seeds, sizes, passes, camera and number of pixels** (`workload.ts`, `controller.ts`).
- **The picture.** `npm run measure` compares them: Three.js WebGPU is on average 0.05 of 255 levels away from NullGraph on both
  our cards, WebGL 0.95, all of it at edges, where its samples lie elsewhere in a pixel.
- **The stage.** Only one renderer exists at a time, and they take turns at being first.

## The fastest way we know for each

| | NullGraph | Three.js WebGPU | Three.js WebGL |
|---|---|---|---|
| Moving the shards | compute stage | the same, as a compute node | one pass into two float textures |
| Shards out of view | skipped on the graphics card, for each of 8 views | the same | drawn: WebGL cannot skip them there |
| Counts of the draws | indirect | indirect | instanced, all of them |
| Recording the draws | once, as bundles | once, in a `BundleGroup` | WebGL has nothing like it. No matrices, culling or sorting per object |
| What the shaders read | one buffer a frame | one shared uniform group, uploaded once a frame | uniforms |

Three.js does not run on its default path here: nobody would get these numbers from a plain `Mesh` for every piece. If you know a
faster way for any of the three, please open an issue or a pull request.

## What the numbers are

- **Milliseconds**: how long the browser's main thread works on a frame, the middle one of the last 120. It is what the renderer
  takes away from your own code.
- **FPS**: the average of the same frames. It stops at your screen's limit.
- **The graphics card's time** is read only with `?timed` or `--timed`, because reading it costs every renderer work of its own.

## What we measured

`npm run measure -- --runs 3`, once for each card, on 23 December 2026. One laptop with two graphics cards, an AMD Radeon built
into the processor and a GTX 1650, Windows 11, on mains, headless Chrome 159, 1440x900 at 60 Hz. Lowest to highest run.

| Pieces | Card | NullGraph | Three.js WebGPU | Three.js WebGL |
|---|---|---|---|---|
| 60,000 | Radeon | 0.4 ms, 60 FPS | 1.7 to 2.4 ms, 60 FPS | 0.7 to 0.8 ms, 60 FPS |
| | GTX 1650 | 0.4 to 0.5 ms, 60 FPS | 1.9 to 2.5 ms, 60 FPS | 0.8 to 1.0 ms, 60 FPS |
| 150,000 | Radeon | 0.5 to 0.6 ms, 59 to 60 FPS | 2.0 to 2.2 ms, 57 to 58 FPS | 0.8 to 1.0 ms, 52 to 55 FPS |
| | GTX 1650 | 0.4 to 0.5 ms, 60 FPS | 1.7 to 2.7 ms, 60 FPS | 0.7 to 1.0 ms, 60 FPS |

- **The graphics card itself has the same work** with NullGraph and Three.js WebGPU: 9.2 and 9.4 ms a frame on the Radeon, 3.9 and
  3.6 ms on the GTX 1650 (60,000 pieces, `--timed`, one run). They draw the same thing in the same way. The difference is what
  the engine does around it, on the processor.
- So this does **not** say that a game becomes five times faster. It says how much of a frame is left for the game.
- Not measured: other machines, phones, Safari, Firefox, screens faster than 60 Hz, a laptop on battery.

## In the address

`?renderer=nullgraph|three-webgpu|three-webgl`, `?entities=5000..150000`, `?chamber=dark|light`, `?calm` (starts paused), `?timed`.

## Licence

[MIT](./LICENSE)
