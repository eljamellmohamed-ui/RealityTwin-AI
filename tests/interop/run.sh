#!/usr/bin/env bash
# Interop validation. Requires: python3 -m venv .venv && .venv/bin/pip install -r tests/interop/requirements.txt
set -euo pipefail
cd "$(dirname "$0")/../.."
PY=${PYTHON:-.venv/bin/python}
"$PY" tests/interop/test_interop.py
