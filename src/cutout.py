"""Remove the background of a photo and crop to the subject.

Usage:
  python cutout.py <input> <output.png> <model>
  python cutout.py --download-only <model>

Runs as a short-lived process so the model's RAM is released as soon as the
job finishes (friendly to small / shared servers).

Exit codes: 0 = ok, 3 = no subject found, anything else = failure.
"""

import sys

MAX_SIDE = 1024  # stickers are 512px; smaller input = less RAM and faster
ALPHA_THRESHOLD = 128  # alpha above this counts as subject (ignores faint specks)
MIN_SUBJECT_RATIO = 0.01  # subject pixels must cover at least 1% of the image
MARGIN_RATIO = 0.03  # small transparent border around the subject


def _low_memory_opts():
    """ONNX Runtime options tuned for a small shared VPS: 1 thread, no arena."""
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    opts.enable_cpu_mem_arena = False  # give RAM back instead of caching it
    # Basic optimizations: same speed here, ~90 MB lower peak RAM than the default.
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    return opts


def main() -> int:
    from rembg import new_session, remove

    if len(sys.argv) == 3 and sys.argv[1] == "--download-only":
        new_session(sys.argv[2])
        return 0

    if len(sys.argv) != 4:
        print(__doc__, file=sys.stderr)
        return 2

    from PIL import Image, ImageOps

    input_path, output_path, model = sys.argv[1:]

    img = Image.open(input_path)
    img = ImageOps.exif_transpose(img)  # respect phone rotation
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    img = img.convert("RGB")

    out = remove(img, session=new_session(model, sess_opts=_low_memory_opts()))

    mask = out.getchannel("A").point(lambda a: 255 if a > ALPHA_THRESHOLD else 0)
    subject_pixels = mask.histogram()[255]
    bbox = mask.getbbox()
    if not bbox or subject_pixels < MIN_SUBJECT_RATIO * out.width * out.height:
        return 3
    left, top, right, bottom = bbox

    margin = int(max(right - left, bottom - top) * MARGIN_RATIO)
    out = out.crop(
        (
            max(0, left - margin),
            max(0, top - margin),
            min(out.width, right + margin),
            min(out.height, bottom + margin),
        )
    )
    out.save(output_path, "PNG")
    return 0


if __name__ == "__main__":
    sys.exit(main())
