"""Writes what OpenCV's own YuNet and SFace make of the fixture photos, so the
TypeScript port can be checked against it (`src/parity.test.ts`).

    uv run --with opencv-python-headless==4.12.0.88 --with "numpy<3" \
        packages/vision/scripts/reference.py /path/to/models

`/path/to/models` holds yunet.onnx and sface.onnx (see `src/models.ts`).
"""

import json
import pathlib
import sys

import cv2
import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "fixtures"
# Matches DETECT_LONG_SIDE in src/yunet.ts, so both see the same pixels.
DETECT_LONG_SIDE = 1600


def main() -> None:
    models = pathlib.Path(sys.argv[1])
    recognizer = cv2.FaceRecognizerSF.create(str(models / "sface.onnx"), "")
    out = {}
    for path in sorted(FIXTURES.glob("*.jpg")):
        image = cv2.imread(str(path))
        height, width = image.shape[:2]
        scale = min(1.0, DETECT_LONG_SIDE / max(width, height))
        detector = cv2.FaceDetectorYN.create(str(models / "yunet.onnx"), "", (width, height), 0.6, 0.3, 5000)
        detector.setInputSize((width, height))
        _, faces = detector.detect(image)
        faces = [] if faces is None else faces
        entries = []
        for face in faces:
            aligned = recognizer.alignCrop(image, face)
            feature = recognizer.feature(aligned).ravel()
            feature = feature / np.linalg.norm(feature)
            entries.append(
                {
                    "box": [float(v) for v in face[0:4]],
                    "landmarks": [float(v) for v in face[4:14]],
                    "score": float(face[14]),
                    "embedding": [float(v) for v in feature],
                }
            )
        out[path.name] = {"width": width, "height": height, "scale": scale, "faces": entries}
        print(f"{path.name}: {len(entries)} faces")
    (FIXTURES / "opencv-reference.json").write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
