#!/usr/bin/env python3
"""MediaPipe face tracking for Snipply reframe (followFace).

Usage: faceTrack.py VIDEO START END
Samples frames at ~4 Hz between START and END seconds, runs MediaPipe face
detection, prints ONE line of JSON to stdout:

  {"ok": true,  "fps": 30.0, "faces": [{"t":1.25,"x":0.41,"y":0.22,"w":0.18,"h":0.24}, ...]}
  {"ok": false, "reason": "no faces found"}

Normalized coordinates (0-1): x,y = top-left of face box, w,h = size.

Exit codes: 0 for EVERY runtime path (success + all degradation — the Node
side branches on `ok`); 2 only for a usage error (programming bug).

Model resolution order:
  1. $SNIPPLY_FACE_MODEL           (explicit path)
  2. /usr/share/snipply/*.tflite   (baked into the Docker image)
  3. ~/.cache/snipply/ download    (raw blaze_face_short_range.tflite)

Note: mediapipe >= 1.x removed the legacy mp.solutions API and the official
.task bundle URLs 404 — the raw short-range tflite loads directly through
FaceDetector.create_from_options (verified against mediapipe 1.2.3).
"""
import json
import os
import sys

MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/face_detector/"
    "blaze_face_short_range/float16/1/blaze_face_short_range.tflite"
)
MODEL_FILENAME = "blaze_face_short_range.tflite"
MIN_MODEL_BYTES = 100000  # real model is ~230KB; refuse junk/partial files


def emit(payload, code=0):
    print(json.dumps(payload))
    sys.exit(code)


def find_model():
    """explicit env -> baked-in path -> ~/.cache download (best-effort)."""
    candidates = [
        os.environ.get("SNIPPLY_FACE_MODEL", ""),
        os.path.join("/usr/share/snipply", MODEL_FILENAME),
    ]
    for p in candidates:
        try:
            if p and os.path.isfile(p) and os.path.getsize(p) >= MIN_MODEL_BYTES:
                return p
        except OSError:
            pass

    cache_dir = os.path.join(os.path.expanduser("~"), ".cache", "snipply")
    cached = os.path.join(cache_dir, MODEL_FILENAME)
    try:
        if os.path.isfile(cached) and os.path.getsize(cached) >= MIN_MODEL_BYTES:
            return cached
    except OSError:
        pass

    # Runtime download fallback (first run on a fresh host without the bake)
    try:
        import urllib.request
        os.makedirs(cache_dir, exist_ok=True)
        tmp = cached + ".part"
        with urllib.request.urlopen(MODEL_URL, timeout=30) as resp, open(tmp, "wb") as fh:
            fh.write(resp.read())
        if os.path.getsize(tmp) >= MIN_MODEL_BYTES:
            os.replace(tmp, cached)
            return cached
        os.remove(tmp)
    except Exception:
        pass
    return None


def load_detector():
    """Return ((mp, detector), None) or (None, reason). Never raises."""
    try:
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions
        from mediapipe.tasks.python.vision import (
            FaceDetector,
            FaceDetectorOptions,
            RunningMode,
        )
    except Exception as e:  # mediapipe not installed / broken wheel
        return None, "mediapipe unavailable (%s)" % str(e)[:140]

    model_path = find_model()
    if not model_path:
        return None, "face model unavailable (not baked, download failed)"

    try:
        options = FaceDetectorOptions(
            base_options=BaseOptions(model_asset_path=model_path),
            running_mode=RunningMode.VIDEO,
        )
        detector = FaceDetector.create_from_options(options)
    except Exception as e:
        return None, "detector init failed (%s)" % str(e)[:160]
    return (mp, detector), None


def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "--check":
        loaded, err = load_detector()
        if loaded is None:
            emit({"ok": False, "reason": err})
        emit({"ok": True, "mediapipe": True})
    if len(sys.argv) < 4:
        emit({"ok": False, "reason": "usage: faceTrack.py VIDEO START END"}, code=2)
    video, start, end = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
    if end <= start:
        emit({"ok": False, "reason": "empty time range"})

    try:
        import cv2
        import numpy as np
    except Exception as e:
        emit({"ok": False, "reason": "opencv/numpy unavailable (%s)" % str(e)[:120]})

    loaded, err = load_detector()
    if loaded is None:
        emit({"ok": False, "reason": err})
    mp, detector = loaded

    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        emit({"ok": False, "reason": "could not open video"})

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    if fps <= 1 or fps > 240:
        fps = 30.0
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)

    stride = max(1, int(round(fps / 4.0)))  # ~4 Hz
    first = max(0, int(start * fps))
    last = min(total - 1, int(end * fps)) if total > 0 else int(end * fps)
    cap.set(cv2.CAP_PROP_POS_FRAMES, first)

    faces = []
    errors = 0
    idx = first
    try:
        while idx <= last:
            ok, frame = cap.read()
            if not ok:
                break
            if (idx - first) % stride == 0:
                t = idx / fps
                ts = max(1, int(round(t * 1000)))  # VIDEO mode wants >0, increasing
                dets = []
                try:
                    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                    image = mp.Image(
                        image_format=mp.ImageFormat.SRGB,
                        data=np.ascontiguousarray(rgb, dtype=np.uint8),
                    )
                    result = detector.detect_for_video(image, ts)
                    dets = list(getattr(result, "detections", None) or [])
                except Exception:
                    errors += 1
                    dets = []

                best = None
                best_area = 0.0
                h_img, w_img = frame.shape[:2]
                for d in dets:
                    b = d.bounding_box  # pixel coords (origin_x/origin_y)
                    x = b.origin_x / w_img
                    y = b.origin_y / h_img
                    w = b.width / w_img
                    h = b.height / h_img
                    area = max(0.0, w) * max(0.0, h)
                    if area > best_area:
                        best_area = area
                        best = (x, y, w, h)
                if best and best_area > 0.0004:  # ignore specks (<2% x 2%)
                    faces.append({
                        "t": round(t, 3),
                        "x": round(max(0.0, min(0.999, best[0])), 4),
                        "y": round(max(0.0, min(0.999, best[1])), 4),
                        "w": round(min(1.0, best[2]), 4),
                        "h": round(min(1.0, best[3]), 4),
                    })
            idx += 1
    finally:
        cap.release()
        try:
            detector.close()
        except Exception:
            pass

    if errors and not faces:
        emit({"ok": False, "reason": "detection failed on all sampled frames"})
    if not faces:
        emit({"ok": False, "reason": "no faces found"})
    emit({"ok": True, "fps": fps, "faces": faces})


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001 — never crash the Node pipeline
        print(json.dumps({"ok": False, "reason": "error: %s" % str(e)[:200]}))
        sys.exit(0)
