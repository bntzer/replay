"""Makes the YuNet face detector accept any picture size, as OpenCV's own
loader does, and writes it beside the original:

    uv run --with onnx --with "numpy<3" packages/vision/scripts/yunet_dynamic.py /path/to/models

The published model is fixed at 640x640, which would shrink every photo to
that before looking for faces and lose the small ones in group shots. Its
graph only reshapes along the batch and anchor axes, so freeing the height and
width is enough. The result's checksum is `MODELS.yunet.sha256` in src/models.ts.

YuNet: https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet (MIT)
"""

import hashlib
import pathlib
import sys

import onnx

SOURCE = "face_detection_yunet_2023mar.onnx"
SOURCE_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
OUTPUT = "yunet-2023mar-dynamic.onnx"


def main() -> None:
    models = pathlib.Path(sys.argv[1])
    source = models / SOURCE
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != SOURCE_SHA256:
        sys.exit(f"{source.name} has sha256 {digest}, expected {SOURCE_SHA256}")

    model = onnx.load(str(source))
    dims = model.graph.input[0].type.tensor_type.shape.dim
    dims[2].ClearField("dim_value")
    dims[2].dim_param = "height"
    dims[3].ClearField("dim_value")
    dims[3].dim_param = "width"
    # Weights listed as inputs stop onnxruntime from folding them as constants.
    weights = {tensor.name for tensor in model.graph.initializer}
    inputs = [value for value in model.graph.input if value.name not in weights]
    del model.graph.input[:]
    model.graph.input.extend(inputs)
    for output in model.graph.output:
        for i, dim in enumerate(output.type.tensor_type.shape.dim):
            dim.ClearField("dim_value")
            dim.dim_param = f"{output.name}_{i}"
    del model.graph.value_info[:]
    onnx.checker.check_model(model)
    onnx.save(model, str(models / OUTPUT))
    print(OUTPUT, hashlib.sha256((models / OUTPUT).read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
