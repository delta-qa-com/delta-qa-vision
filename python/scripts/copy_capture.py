"""Copies the capture script of the repository (../capture/) into the package.

The one script every Vision SDK carries: the Python SDK has no page rule of its own. The copy is never
edited nor committed (.gitignore); tests/test_contracts.py refuses one that is missing or behind.
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = ROOT.parent / "capture" / "delta-qa-capture.js"
TARGET = ROOT / "src" / "delta_qa_vision" / "delta-qa-capture.js"

if not SOURCE.exists():
    sys.exit(f"{SOURCE} is missing: the capture script lives in capture/ of this repository")
script = SOURCE.read_text(encoding="utf-8")
if "DeltaQaCapture" not in script:
    sys.exit(f"{SOURCE} is not the capture script: it declares no DeltaQaCapture")
TARGET.write_text(script, encoding="utf-8")
