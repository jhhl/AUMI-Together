# MediaPipe face detection (vendored)

Used by the Face tracker (`src/trackers/blazeface.js`). Kept here so AUMI Together works offline.

- `vision_bundle.mjs`, `wasm/vision_wasm_internal.{js,wasm}`, `LICENSE`, `NOTICE`: from the npm package
  `@mediapipe/tasks-vision` 1.3.0 (Apache License 2.0, Google).
- `blaze_face_short_range.tflite`: the MediaPipe BlazeFace short-range model (float16, "latest"), from
  https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite
  (Apache License 2.0).

To update: `npm pack @mediapipe/tasks-vision`, copy the same files, and download the model again.
