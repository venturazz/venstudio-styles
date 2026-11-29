#!/usr/bin/env node
/**
 * silhouette.mjs — the measuring stick for a rendered frame.
 *
 * Three questions that thumbnails answer badly, and these answer in numbers:
 *   measureSilhouette  how much of the frame does a set of meshes actually occupy, and is any of
 *                      it cut off by the edge? (pixel-true: the meshes are painted one flat colour
 *                      and the framebuffer is read back, so geometry, culling and the camera's
 *                      projection all count)
 *   projectBox         where is an object's bounding box on screen, without a pixel pass? Cheap
 *                      enough to run in a camera-tuning loop.
 *   meanLuma           is the frame exposed correctly? 0-255; under ~55 means the grade has gone
 *                      to mud and the colour pass needs fixing, not the camera.
 *
 * The page owns time; these functions take a `draw()` callback so they never need to know how the
 * scene is animated. Wire them into the page (window.K.silhouette) and read them from
 * still-harness.mjs probe.
 */
/** A flat, unlit material used to paint meshes into a mask. Cache it, it never changes. */
export function maskMaterial(THREE, color = 0xff00ff) {
  return new THREE.MeshBasicMaterial({ color, fog: false, toneMapped: false });
}

/**
 * Pixel-true coverage of `meshes` in the current frame.
 *
 * @param {object}   o
 * @param {object}   o.renderer      WebGLRenderer, already sized to the output
 * @param {Array}    o.meshes        everything that should count as "the subject"
 * @param {object}   o.mask          from maskMaterial(); its colour is what gets counted
 * @param {Function} o.draw          renders one frame (no overlays, no HUD)
 * @param {object}   [o.canvas]      2D canvas to read back through; created on first use
 * @param {number}   [o.tolerance]   how far a channel may drift from the mask colour (default 45)
 * @returns {{pixels:number, coverW:number, coverH:number, areaPct:number, box:number[]|null,
 *            clipped:boolean, visible:boolean}}
 */
export function measureSilhouette({ renderer, meshes, mask, draw, canvas, tolerance = 45 }) {
  const saved = meshes.map(m => m.material);
  for (const m of meshes) m.material = mask;
  try {
    draw();
  } finally {
    for (let i = 0; i < meshes.length; i++) meshes[i].material = saved[i];
  }

  const gl = renderer.domElement;
  const W = gl.width, H = gl.height;
  canvas ??= typeof document !== "undefined" ? Object.assign(document.createElement("canvas"), { width: W, height: H }) : null;
  if (!canvas) throw new Error("no 2D canvas available for readback: pass one in");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(gl, 0, 0);

  const data = ctx.getImageData(0, 0, W, H).data;
  const mr = (mask.color.r * 255) | 0, mg = (mask.color.g * 255) | 0, mb = (mask.color.b * 255) | 0;
  let left = W, right = -1, top = H, bottom = -1, pixels = 0;

  for (let y = 0; y < H; y++) {
    const row = y * W * 4;
    for (let x = 0; x < W; x++) {
      const i = row + x * 4;
      // Saturated flat colour survives tone mapping and the sRGB pass; a tolerance band keeps the
      // count stable across GPUs instead of depending on one exact byte.
      if (Math.abs(data[i] - mr) <= tolerance && Math.abs(data[i + 1] - mg) <= tolerance && Math.abs(data[i + 2] - mb) <= tolerance) {
        pixels++;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }

  if (pixels === 0) return { pixels: 0, coverW: 0, coverH: 0, areaPct: 0, box: null, clipped: false, visible: false };
  return {
    pixels,
    coverW: +((right - left + 1) / W).toFixed(3),
    coverH: +((bottom - top + 1) / H).toFixed(3),
    areaPct: +((100 * pixels) / (W * H)).toFixed(2),
    box: [left, top, right, bottom],
    clipped: left <= 1 || top <= 1 || right >= W - 2 || bottom >= H - 2,
    visible: true,
  };
}

/**
 * Screen-space box of an object's bounding box, in pixels, without reading the framebuffer.
 * Projects the eight corners of the world-space box, so it is the box's own extent — larger than
 * the visible silhouette, which is what you want for "will it leave the frame".
 */
export function projectBox({ THREE, object, camera, width, height, paddingPx = 2 }) {
  object.updateMatrixWorld(true);
  // three only fills geometry.boundingBox when something asks; a freshly built mesh has null there.
  if (object.geometry && !object.geometry.boundingBox) object.geometry.computeBoundingBox();
  const box = object.geometry?.boundingBox ?? object.userData?.box;
  if (!box) throw new Error("object has no bounding box: not a Mesh, and userData.box is unset");
  const min = box.min, max = box.max;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const v = new THREE.Vector3();
  for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
    const p = object.localToWorld(v.set(x, y, z)).project(camera);
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const left = (minX * 0.5 + 0.5) * width, right = (maxX * 0.5 + 0.5) * width;
  const top = (0.5 - maxY * 0.5) * height, bottom = (0.5 - minY * 0.5) * height;
  return {
    box: [left, top, right, bottom].map(Math.round),
    coverW: +((right - left) / width).toFixed(3),
    coverH: +((bottom - top) / height).toFixed(3),
    clipped: left < -paddingPx || top < -paddingPx || right > width + paddingPx || bottom > height + paddingPx,
  };
}

/** Mean luminance of the last rendered frame, 0-255. Under ~55 is mud; over ~200 is blown out. */
export function meanLuma({ renderer, canvas }) {
  const gl = renderer.domElement;
  const W = gl.width, H = gl.height;
  canvas ??= Object.assign(document.createElement("canvas"), { width: W, height: H });
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(gl, 0, 0);
  const d = ctx.getImageData(0, 0, W, H).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  return +(sum / (W * H)).toFixed(1);
}