# tools/

Pack validation, video checks, and the harness that lets a render be measured instead of eyeballed.

| file | what it answers |
|---|---|
| `validate.mjs` | is a pack's `style.json` well formed? |
| `check-video.mjs` | is the MP4 the right size, rate, duration and frame count? (container, not content) |
| `still-harness.mjs` | give me frame *t*, or the whole clip, from a self-contained WebGL page |
| `silhouette.mjs` | how much of the frame does the subject cover, and is it cut off? |
| `examples/verify-flight.mjs` | worked example: nine assertions about a landing, printed as numbers |

`check-video.mjs` and `still-harness.mjs` answer different halves of the same question. One reads the
container after the fact; the other is inside the page while it renders, so it can report *why* a
frame is wrong — the subject is 3 px from the edge, the wheel is 4 units above the ground, the mean
luminance dropped to 40 because the storm grade was too dark.

## The page contract

Anything served by `still-harness.mjs` must expose, at least:

```js
window.K.load()            // -> value with .duration (seconds); may also return anything you want logged
window.K.frame(t, opts)    // -> data:image/jpeg;base64,...   side-effect free, t in seconds
```

and optionally, for measurement:

```js
window.K.silhouette(t)     // -> { coverW, coverH, areaPct, box, clipped, visible }
window.K.screenBox(t)      // -> { box, coverW, coverH, clipped }
```

`frame(t)` must be a pure function of `t`. No `Date.now()`, no `Math.random()`, no accumulation from
the previous call. That single property is what makes everything else possible: a frame can be
re-rendered after a change, two runs can be compared, and a number measured at `t = 33.4` means the
same thing tomorrow. A page that integrates state over time cannot be checked this way, and no amount
of self-critique will fix that.

## Usage

```sh
# one page, one folder of frames
node tools/still-harness.mjs stills 4 8 12 16 --web path/to/web --out /tmp/preview

# a question, answered by the live page
node tools/still-harness.mjs probe 33.4 'window.K.silhouette(33.4)' --web path/to/web

# the clip, frames piped straight into ffmpeg (no intermediate JPEGs)
node tools/still-harness.mjs final --fps 30 --seconds 40 --web path/to/web --out out
```

`--three <dir>` mounts a three.js checkout at `/three/` for pages that import it by URL. `--chrome`
or `$CHROME_PATH` picks the browser; otherwise the usual install paths and `~/.config/still-harness.json`
(`{"chrome": "/path/to/chrome"}`) are tried.

## Requirements

Node 20+, `ffmpeg` on `PATH`, a Chrome or Chromium binary, and `puppeteer-core`
(`npm i -D puppeteer-core` — it is intentionally not vendored here). Software rendering (SwiftShader)
is fine and is what the harness forces: expect roughly 1 s per 1080p frame, so a 40 s clip is about
12 minutes, not 40 seconds.

## Two habits these tools encode

1. **Measure the claim, not the vibe.** "The wheels touched down" is not a review comment, it is
   `min height over 40 s == 0.000`. If a claim cannot be written as a number, it cannot be checked,
   and it will drift the moment someone changes a constant.
2. **One change, one still.** Change a constant, render the one timestamp that shows it, measure,
   keep or revert. A full re-render to discover that a camera moved 40 px is how an afternoon
   disappears.

See `docs/how-hermes-works.md` for why this loop, and not self-critique, is what makes the output
hold up.