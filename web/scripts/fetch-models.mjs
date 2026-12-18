// Puts MediaPipe's runtime and models in public/mediapipe/, served from your own origin.
//   wasm/                      copied from node_modules/@mediapipe/tasks-vision/wasm
//   face_landmarker.task       face points, head pose and eye blendshapes (Apache 2.0)
//   efficientdet_lite2.tflite       object detector with a "cell phone" class, the default: int8, for the CPU
//   efficientdet_lite2_fp16.tflite  the same in float16, for the GPU (the int8 file does not run there)
//   efficientdet_lite0*.tflite      the same, smaller and faster: the fallback
//   hand_landmarker.task       hands held up in view (Apache 2.0)
import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'mediapipe');
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const MODELS = {
  'face_landmarker.task': 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  'efficientdet_lite2.tflite': 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/int8/1/efficientdet_lite2.tflite',
  'efficientdet_lite2_fp16.tflite': 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite',
  'efficientdet_lite0.tflite': 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite',
  'efficientdet_lite0_fp16.tflite': 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite',
  'hand_landmarker.task': 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
};

await mkdir(join(out, 'wasm'), { recursive: true });
for (const f of await readdir(wasmSrc)) await copyFile(join(wasmSrc, f), join(out, 'wasm', f));

let failed = false;
for (const [name, url] of Object.entries(MODELS)) {
  const dest = join(out, name);
  if (await stat(dest).then((s) => s.size > 0).catch(() => false)) continue;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await writeFile(dest, Buffer.from(await res.arrayBuffer()));
    console.log(`fetched ${name}`);
  } catch (e) {
    failed = true;
    console.error(`Could not fetch ${name} from ${url}: ${e.message}. Download it by hand into ${out}.`);
  }
}
console.log(`MediaPipe files in ${out}`);
if (failed) process.exitCode = 1;
