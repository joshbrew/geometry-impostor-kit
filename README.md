# Geometry Impostor Kit

Bake triangle geometry into multi-view sprite sheets with albedo, coverage, object-space normals, and optional depth, emissive, and metallic/roughness maps. The library has no runtime dependencies.

`npm i geometry-impostor-kit` or clone the repo and run it locally.

[![npm version](https://img.shields.io/npm/v/geometry-impostor-kit.svg)](https://www.npmjs.com/package/geometry-impostor-kit)
![license](https://img.shields.io/npm/l/geometry-impostor-kit)
[![npm downloads](https://img.shields.io/npm/dt/geometry-impostor-kit.svg)](https://www.npmjs.com/package/geometry-impostor-kit)

#### Try it now, make exportable sprite sheets and run benchmarks:
#### [Demo](https://geometry-impostor-kit.netlify.app/)

<img width="1968" height="1672" alt="image" src="https://github.com/user-attachments/assets/f861155d-4f66-4c28-a4e0-7d2122c5cbc4" />


## API reference

```js
import {bakeGeometryImpostor, exportImpostorAtlas} from 'geometry-impostor-kit';

const atlas = bakeGeometryImpostor({positions, indices}, {
  tileSize: 64,
  viewCount: 8,
  orientation: {firstView: [0, 0, 1], up: [0, 1, 0]},
});
const {albedo, normals, manifest} = await exportImpostorAtlas(atlas, {columns: 4});
```

The baker accepts flat arrays of `positions`, optional `indices`, optional `normals`, and optional `colors` with three or four components per vertex in the 0–1 range. Geometry is baked around the origin. Omit normals to compute them from the triangles. Use `includeAlbedo: false` for a normal-and-coverage atlas when instance tint supplies color. The bake runs on the CPU in Node.js or a browser. PNG and ZIP export use the browser's canvas and return blobs.

### Orientation presets

Pass `viewCount` for the original numeric presets, or `preset` for any of the following. Isometric angles assume model Y is up.

| Preset | Captures |
| --- | --- |
| `1` or `'single'` | One view along the first-view direction |
| `6` or `'cube'` | All six axis-aligned cube faces |
| `4` or `'isometric'` | Four upper diagonal views at 45° headings offset from the axes and 35.264° elevation |
| `'dimetric4'` | Four upper 2:1 game tile views at 45° headings and 30° elevation |
| `'isometric8'` | All eight cube corners, above and below at ±35.264° |
| `'isometric26'` | Six cube faces, twelve cube edges, and all eight isometric corners. Edge diagonals use ±45° and corners use ±35.264° elevation. |
| `8` | Horizontal turntable |
| `26`, `62`, `114`, `182`, `255` | Full surrounding orientation presets |

### Sheet size and paging

```js
import {planGeometryImpostorSheets, createGeometryImpostorBake, exportImpostorArchive} from 'geometry-impostor-kit';

const options = {viewCount: 255, tileSize: 1024, layout: 'compact'};
const plan = planGeometryImpostorSheets(options);
console.log(plan.maxSingleSheetTileSize, plan.maxTileSize, plan.pages.length); // 256, 4096, 16

const bake = createGeometryImpostorBake({positions, indices}, options);
const firstPage = bake.bakePage(0); // RGBA buffers for the first page
const zip = await exportImpostorArchive(bake); // All pages, generated on demand
```

The planner enforces `maxSheetSize` (default 16,384 pixels per side) and `maxSheetPixels` (default 16,777,216 pixels per image). These are configurable limits for image size and memory usage. `maxSingleSheetTileSize` gives the largest sprite size that fits every view on one sheet with the chosen layout. `maxTileSize` gives the largest individual sprite allowed. Compact pages contain complete rectangles with zero unused slots. Angular pages preserve the original orientation grid and may contain empty slots near the poles.

`bakeGeometryImpostor` returns all baked `pages`. When there is one page, its RGBA buffers remain available directly on the returned atlas. `createGeometryImpostorBake` prepares the geometry and generates individual pages through `bakePage(index)`, useful for large exports. Set layout and limits when creating an on-demand bake. `exportImpostorAtlas` returns a blob per enabled map for a single page or an array of blobs per enabled map for multiple pages. `exportImpostorPage` exports a single page. In the version 2 manifest, `width` and `height` describe the logical grid, `pages` lists the actual image dimensions and filenames, and every view has a page index and page-local top-left rectangle.

### Browser builds

Use `dist/geometry-impostor-kit.esm.js` with a module import, or load `dist/geometry-impostor-kit.js` with a classic script tag. Both have the same API.

```html
<script src="./geometry-impostor-kit.js"></script>
<script>
  const {bakeGeometryImpostor, exportImpostorAtlas} = GeometryImpostorKit;
</script>
```

### Bake textured geometry

```js
const textured = bakeGeometryImpostor({positions, indices, uvs, albedoTexture}, {
  tileSize: 96,
  viewCount: 62,
  includeDepth: true,
  includeEmissive: true,
  includeMaterials: true,
});
const {albedo, normals, depth, emissive, materials, manifest} =
  await exportImpostorAtlas(textured, {columns: 31});
```

To supply textures directly, add `uvs` and any of `albedoTexture`, `emissiveTexture`, or `materialTexture` to a geometry part. Each texture takes `{width, height, pixels, uvs?, wrapU?, wrapV?}`. Supply RGBA8 bytes in row order with `v = 0` at the first row. Wrap modes are `0` for clamp, `1` for repeat (default), and `2` for mirror. `baseColor` and `emissive` multiply their texture colors. `roughness` and `metallic` multiply G and B in `materialTexture`. `alphaCutoff` tests the combined albedo alpha before a triangle writes to the depth buffer. Pass `{parts: [...]}` to bake several materials or meshes into the same sheet.

The three additional outputs are opt-in in code. `exportImpostorAtlas` returns `null` for each disabled map. `exportImpostorArchive` writes the enabled PNGs and `manifest.json` into a ZIP.

Use `selectGeometryImpostorView(x, y, z, atlas)` for CPU view selection. Its `direction`, `right`, and `up` vectors are plain `{x, y, z}` objects. It returns the page index and page-local column and row. Cube and isometric presets use nearest-direction selection. For shaders, `IMPOSTOR_VIEW_GLSL` covers the default 26 views, and `IMPOSTOR_PROFILE_GLSL` covers the original turntable and surrounding profiles with custom bases.

### Optional Babylon adapter

Apps using Babylon can install `@babylonjs/core` and use the same adapter as the viewer.

```js
import {readBabylonImpostorGeometry, uploadGeometryImpostor} from 'geometry-impostor-kit/babylon';

const geometry = await readBabylonImpostorGeometry(meshes);
const gpuAtlas = uploadGeometryImpostor(scene, bakeGeometryImpostor(geometry));
gpuAtlas.bind(material);
```

`readBabylonImpostorGeometry` copies loaded meshes and their transforms into `{parts}` in a common coordinate space. It samples base color, emissive, and glTF-style metallic/roughness textures. Alpha-masked materials produce cutouts. Alpha-blended materials use a cutoff approximation, and normals come from the mesh geometry. `uploadGeometryImpostor(scene, atlas, pageIndex)` binds the requested page's baked buffers as linear textures. The page index defaults to zero. `createThinInstanceImpostorLod`, also available from `geometry-impostor-kit/lod`, partitions thin instances with independent mesh-to-sprite and sprite-to-mesh thresholds in projected pixels.

## Run the viewer

Run `npm ci` and `npm run build` from the kit root with Node.js 22 or newer. Tinybuild writes both library bundles and `dist/index.html`. Open that HTML file to run the viewer offline. Its Babylon renderer and model loaders are bundled into the page. The root `index.html` is the source template. `npm pack` rebuilds and includes all three outputs.

## Use it in the app

1. Pick an example or use **Load model** to select a GLB, glTF, OBJ, STL, or geometry JSON file. For glTF with external buffers and images, or OBJ with an MTL and textures, select the companion files together. You can also drop the files onto the preview.
2. Choose a single sprite, six cube faces, an isometric preset, eight turntable views or a surrounding preset. The 255-view preset uses 23 headings at about 15.65° and 11 elevation bands at 15°, plus both poles. Set **Pixels per sprite** up to the displayed single-sprite limit. Use **Set first view** to choose the angle for a single sprite or the starting orientation for a turntable. The isometric presets use orthographic camera projection.
3. Drag to orbit both previews and scroll to zoom. Click a tile in any sheet to jump to that baked view. With a sheet focused, use the left and right arrow keys to step through views. Use **Snap to baked view** to align the mesh and sprite angles, and move **Light angle** to check the baked normals.
4. Start with **Textured crate · GLB** and orbit between baked angles. Toggle **Depth parallax** to see the sprite shift the crate's recessed panels and raised rails based on their baked depth. The light control also shows how the crate's emissive markings stay lit. The demo generates all five maps by default, and each optional output has a checkbox.

### Example assets

**Download example** saves the selected textured model from the viewer. The crate is one GLB with embedded textures. The OBJ example downloads as a ZIP with its material and image. Extract those files and select all three to re-import the panel.

- [Luna crate GLB](example/assets/luna-crate.glb)
- Survey panel [OBJ](example/assets/survey-panel.obj), [MTL](example/assets/survey-panel.mtl), and [albedo PNG](example/assets/crate-albedo.png)

## WebGPU benchmark

Open the **WebGPU benchmark** tab to compare the numbered, six-color cube in a 3,000-object square field. The scene orbits automatically and each object spins about two axes. Switch between thin-instance geometry, GPU-lit billboards and Babylon's albedo-only native `SpriteRenderer`, choose any orientation preset and resolution, and use **Inspect nearby** to examine the labels up close. Pause the orbit and spin to compare the same pose. **Generator model** selects the current geometry from the sprite generator, while **Use generator settings** imports its preset and pixel size. Geometry uses backface culling by default. Enable **Double-sided mesh** for surfaces meant to be visible from either side.

**Compare current settings** renders all three modes at the specified benchmark count, which defaults to 250,000. **Run full benchmark** tests 16, 64, and 256 pixels per sprite across every preset, plus 114 views at 512 pixels and 255 views at 384 pixels for the multi-sheet cases. **Sweep both sprite modes** is enabled by default. Clear it to test native sprites only at the current setting. Geometry and GPU billboards each submit one draw of static thin instances. Each instance has a precomputed starting pose, and both modes use one shared two-axis rotation matrix per frame. The native renderer selects frames and updates its batched instance stream on the CPU, including its standard depth and color passes. It packs the generated tiles into a hardware-sized runtime sprite sheet when possible. The camera follows the same orbit for each measured case.

**Benchmark results** includes a side-by-side comparison for a selected preset and tile resolution, a resolution/orientation matrix with selectable timing and memory metrics, and a separate low/high-resolution multi-sheet table with page dimensions. The matrix initially shows resolutions measured across most presets. Enable **All measured sizes** to include the additional selected and high-resolution cases. Select a measured cell to inspect the full resource and timing breakdown. The recorded 79-case cube sweep and three-case asteroid comparison are included as reference measurements from an Intel xe-lpg adapter at 250,000 objects and 1280 × 720. Switch **Results** to inspect a recorded run or export your current run.

The GPU billboard renderer uses generated albedo and normal tiles in texture arrays. A compact octahedral direction lookup selects the closest object-relative view without scanning the atlas or computing spherical angles on the GPU. Every sprite plane faces the camera screen, with an in-plane rotation derived from the baked up axis. Geometry and GPU sprite normals receive the same directional lighting. The native Babylon shader samples the albedo sheet. The reported export sheet count describes the selected generator layout. Native runtime sheet count is also available in the results details.

The metrics include measured CPU update, render, frame and queue submission times, GPU mean and sampled p95 timestamps, frame cadence, draw calls, submitted triangles, and bytes passed to WebGPU buffer writes. GPU timing uses whole-frame timestamps when supported, with main render-pass timestamps as a fallback. GPU timing is marked unavailable when the browser returns no valid timestamps. Active GPU vertex, index, instance and indirect buffer capacities come from the actual `GPUBuffer.size`. Sampled texture bytes use the allocated texture format, dimensions, mip levels and layers. Resident draw resources include the other prebuilt modes, with shared resources deduplicated. The breakdown also includes engine uniform buffers, CPU retained typed-array backing stores, browser-reported JS heap when available, and render targets with known formats. These are logical resource allocations. Physical video-memory residency and implementation-dependent depth formats are controlled by the driver. Each case warms up, then samples for at least 1.6 seconds. Results can be exported as CSV. The benchmark texture budget is 512 MiB per atlas pair. WebGPU support and GPU performance depend on the browser and adapter.

## Export the PNG sheets

1. Choose a layout in **Sprite sheets**. **Compact grid** picks complete rectangles with no empty slots. For example, 26 views fit into a 13 × 2 grid and 255 views fit into a 17 × 15 grid. **Angle grid** groups views by elevation and compass direction. The demo tests a browser canvas edge up to 32,768 pixels, displays the maximum full-sheet resolution for that layout, and splits oversized sheets automatically. Adjust **Max sheet edge** and **Pixel budget** to control each page. The default area budget is 16,777,216 pixels. Large bakes use reduced-resolution previews while exporting the selected full resolution.
2. Use the page selector to browse split sheets. **PNG** downloads the current page for that map. **Metadata JSON** provides page filenames, tile rectangles, each view's basis, the bake origin, and dimensions. **Export ZIP** includes every page of every enabled map and its metadata.
3. Select a view and sample the same tile in each sheet. Use alpha as coverage. Read normals, depth, and metallic/roughness as linear data. Apply the instance's normal matrix to the decoded object-space normal before lighting. PNG rectangles use top-left coordinates. Follow the metadata's row order if your renderer uses bottom-left UVs.

For a covered depth texel in a tile, compute `x = (2*u - 1)*extent` and `y = (1 - 2*v)*extent` from top-left tile coordinates normalized to 0–1. Decode `z = (2*r - 1)*radius` from the red channel. The surface point in source coordinates is `origin + right*x + up*y + direction*z` using the basis for that view. Each texel records the first surface visible from the baked direction, so depth parallax works best between nearby views.

## Recorded benchmark results

### Test system

| Specification | Configuration |
| --- | --- |
| CPU | Intel Core Ultra 7 155H (22 logical processors) |
| GPU | Integrated Intel Arc graphics (WebGPU adapter `Intel xe-lpg`) |
| System memory | 15.5 GiB usable |
| OS | Windows, build 26300 |
| Renderer | Chrome WebGPU, Babylon.js 8.44.1 |
| Workload | 250,000 objects, rotating on two axes, orbiting camera |
| Render resolution | 1280 × 720 |
| Measurements | Whole-frame GPU timestamps, CPU frame timing, and measured resource allocations |

The recorded cube sweep includes 79 cases across 12 orientation presets, with 39 cases for each sprite renderer and one geometry baseline. The asteroid run includes all three renderers. The browser's frame cadence reached approximately 120 FPS during the tests. Each case warms up before measurement. CPU and GPU timings report mean milliseconds per frame and describe work that can overlap.

### Geometry versus generated impostors

Both sprite modes use 26 generated views at 48 × 48 pixels per sprite. The faceted rock contains 180 source triangles and the numbered cube contains 12. GPU billboards use generated albedo and normal maps. Babylon's native sprites use albedo and submit a depth pass and a color pass.

| Model | Rendering mode | Submitted triangles/frame | GPU ms | GPU p95 ms | CPU ms | FPS |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Cube | Thin-instance geometry | 3,000,000 | 4.22 | 5.34 | 0.58 | 120.00 |
| Cube | GPU-lit billboards | 500,000 | **1.45** | 1.50 | **0.35** | 119.99 |
| Cube | Babylon native sprites | 1,000,000 | 3.05 | 3.56 | 35.14 | 27.85 |
| Asteroid | Thin-instance geometry | 45,000,000 | 68.55 | 73.06 | 0.83 | 14.63 |
| Asteroid | GPU-lit billboards | 500,000 | **1.43** | 1.51 | **0.56** | **120.00** |
| Asteroid | Babylon native sprites | 1,000,000 | 2.71 | 3.78 | 25.50 | 38.50 |

GPU-lit billboards reduced measured GPU time by approximately **66% for the cube and 98% for the asteroid**, or 2.9× and 48.0× respectively. The asteroid scene rendered at 8.2× its original frame rate within the browser's frame cadence.

### Sprite resolution and multi-sheet performance

Selected cases from the 250,000-object cube sweep. The sheet count refers to the compact export layout. GPU billboards upload the views as texture arrays, and native sprites repacked these cases into one runtime atlas. Texture memory includes the actual allocated sampled textures used by each mode.

| Views | Pixels/sprite | Export sheets | GPU-lit GPU ms | GPU-lit CPU ms | GPU-lit textures (MiB) | Native GPU ms | Native CPU ms | Native textures (MiB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 26 | 16 | 1 | 1.47 | 0.40 | 0.11 | 3.29 | 28.94 | 0.03 |
| 26 | 64 | 1 | 1.42 | 0.37 | 0.88 | 3.14 | 27.81 | 0.41 |
| 26 | 256 | 1 | 1.49 | 0.34 | 13.06 | 3.29 | 27.55 | 6.50 |
| 114 | 256 | 1 | 1.50 | 0.37 | 57.07 | 2.37 | 29.86 | 28.50 |
| 255 | 16 | 1 | 1.49 | 0.37 | 0.57 | 3.45 | 28.53 | 0.25 |
| 255 | 64 | 1 | 1.46 | 0.32 | 8.04 | 3.22 | 29.61 | 3.98 |
| 255 | 256 | 1 | 1.53 | 0.32 | 127.57 | 2.69 | 30.35 | 63.75 |
| 114 | 512 | 2 | 1.51 | 0.34 | 228.07 | 3.22 | 37.55 | 121.00 |
| 255 | 384 | 3 | 1.61 | 0.39 | 286.95 | 3.24 | 35.36 | 143.44 |

Across all 39 GPU-lit cube cases, mean GPU time ranged from 1.42 to 1.61 ms and frame rate remained around 120 FPS. The larger tiles and denser view sets primarily increased texture memory while preserving the measured rendering speed in this scene.

### Buffer allocations and per-frame uploads

| Rendering mode | Cube GPU buffers (MiB) | Asteroid GPU buffers (MiB) | WebGPU buffer writes/frame |
| --- | ---: | ---: | ---: |
| Thin-instance geometry | 15.26 | 15.28 | 224 bytes |
| GPU-lit billboards | 15.26 | 15.26 | 256 bytes |
| Babylon native sprites | 15.26 | 15.26 | 15.26 MiB |

The thin-instance modes retain static instance transforms on the GPU and animate them with shared uniforms. The native sprite renderer streams its updated instance data each frame, so its CPU work scales with the object count. Buffer and texture figures describe active logical allocations, excluding driver-managed residency and framebuffer memory.

The [full recorded dataset](example/assets/benchmark-recordings.json) contains all 82 measured cases, including CPU update and submission times, GPU percentiles, draw calls, byte counts, and atlas dimensions. Open [the bundled demo](dist/index.html), select **WebGPU benchmark**, and use the results tables to browse the complete orientation and resolution sweep or export it as CSV.
