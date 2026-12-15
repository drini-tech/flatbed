# Flatbed

Turn phone photos of paper into flat, clean scans and PDFs, on your own machine.

Receipts, letters, forms and notes usually end up scanned by a phone app that uploads them to someone's cloud.
Flatbed does the same job locally: it finds the page in the photo, removes the perspective, works out the page's
real shape, evens out the light and writes a PDF. It runs in Node 22 or in a browser tab, with no dependencies and
no network access.

## Quick start

Needs Node 22 or newer. There is nothing to install.

```sh
npm test                                   # 67 tests, about 10 seconds
node bin/flatbed.js serve                  # web app at http://127.0.0.1:8080/
node bin/flatbed.js scan photo.png -o page.pdf
```

The web app takes JPEG, PNG and anything else the browser can decode. You can drag the page corners (or nudge them
with the keyboard), rotate, reorder and remove pages, choose colour, gray or black and white, and export one PDF.
The photos are processed inside the tab and are never uploaded.

### Command line

```sh
node bin/flatbed.js scan a.png b.png c.png -o letter.pdf --mode bw   # one PDF page per photo
node bin/flatbed.js scan receipt.png -o receipt.png --paper none     # keep the measured shape
node bin/flatbed.js scan a.png -o a.pdf --corners 120,80,980,60,1010,1400,90,1390
node bin/flatbed.js detect photo.png                                 # corners and confidence as JSON
node bin/flatbed.js gen --out samples --count 5 --set hard           # generated photos with their answers
node bin/flatbed.js bench --count 40                                 # the scores below
```

The command line reads PNG photos. Modes: `color` (default), `gray`, `bw` (1 bit per pixel in the PDF), `none`.
With `--paper auto` (default) a measured ratio within 1.5% of A4, Letter or Legal is snapped to it, and the PDF page
gets that paper size. Otherwise the page size assumes 200 dpi (`--dpi`).

## How it works

1. **Find the page** (`src/detect.js`). On a 640 px copy, Otsu's threshold splits bright from dark. Each bright
   region is scored by size, by how convex it is, and by how well the largest quadrilateral inside its convex hull
   covers it. Regions touching three borders are background. On a 1600 px copy, the strongest dark-to-bright step
   across each side is found with sub-pixel precision along the whole side. Robust line fits through those points
   meet at the corners.
2. **Work out the page's shape** (`src/aspect.js`). Averaging the side lengths gets tilted pages wrong, because
   the far edge looks shorter. With a pinhole camera centred on the photo, the four corners give both the focal
   length and the true width/height ratio (Zhang and He, 2007). For near head-on photos, where the focal length
   cannot be recovered, a typical phone focal length is used, and the ratio barely depends on it.
3. **Straighten** (`src/warp.js`). A four-point homography and a bilinear warp, at about the photo's own
   resolution.
4. **Clean up** (`src/enhance.js`). Each colour channel is divided by an estimate of the bare paper (a high
   percentile per block, smoothed). That evens the light and removes colour casts in one step. Black and white
   uses Sauvola's local threshold on the result.
5. **Write the PDF** (`src/pdf.js`). One Flate-compressed image per page, at 1 bit per pixel for black and white.
   The same input always gives the same bytes.

The modules in `src/` run unchanged in Node and in the browser worker (`web/worker.js`). Only `src/node/` (PNG
codec, server) is Node-specific.

## Measured on generated photos

There is no public set of phone photos with exact page corners, so Flatbed makes its own (`src/synth.js`). It draws
a page with text-like strokes, headings, tables and pictures, then photographs it with a pinhole camera on a
textured background. Each photo gets uneven light, sometimes a shadow, a colour cast, defocus blur and sensor
noise. Because the camera is known, every photo comes with its exact page corners, page ratio and ink mask.

- **easy**: backgrounds darker than the paper (wood, cloth, slate, carpet), tilts up to 28 degrees.
- **hard**: light desks, light wood, other papers lying around, bright cloth, strong shadows, tilts up to 38
  degrees, more blur and noise.

`node bin/flatbed.js bench --count 40 --seed 1` (1500x2000 photos, 40 per set). A photo passes when every corner
is within 0.5% of the diagonal (12.5 px):

| set  | page found | passed | corner error median / p95 | ratio error median / p95 | ink F1 median / min | detect | scan |
|------|-----------:|-------:|--------------------------:|-------------------------:|--------------------:|-------:|-----:|
| easy | 40 | 40/40 | 0.14 / 0.21 px | 0.01% / 0.04% | 1.000 / 0.983 | 170 ms | 148 ms |
| hard | 28 | 4/40 | 535 px / no page | 0.10% / 2.40% | 0.980 / 0.809 | 144 ms | 104 ms |

The ratio error is measured from the detected corners, on photos that passed. Ink F1 compares the black-and-white
scan with the page's ink mask: the scan is made from the true corners so that cleanup is scored on its own, and
ink within one pixel counts as a match. Times are from one desktop PC.

## Known limits

- The page has to be brighter than what it lies on. On light desks, or with other papers in view, detection
  fails (the hard set above). Corners hidden under fingers or outside the photo are not handled either.
- Pages must be flat. Curled receipts and open books come out bent.
- A picture or a large dark block on the page is taken for shaded paper. It gets washed out in colour mode and
  outlined in black and white.
- The page ratio assumes the photo was not cropped (principal point at the centre) and has square pixels. A-series
  pages are reported as A4, since the ratio cannot tell A4 from A5.
- The command line reads PNG only, and interlaced PNGs are refused. There is no text layer (OCR) in the PDF.
- The confidence score is not yet a reliable warning: some wrong detections on the hard set score above 0.5.

## Layout

```
bin/flatbed.js       command line
src/                 detection, geometry, page ratio, warp, cleanup, PDF, generated photos, scoring
src/node/            PNG codec and the web server (Node only)
web/                 the browser app and its worker
test/                node:test suites
```

## License

MIT
