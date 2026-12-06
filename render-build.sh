#!/usr/bin/env bash
# Exit immediately if a command exits with a non-zero status
set -o errexit

echo "===> Upgrading pip..."
pip install --upgrade pip

echo "===> Installing CPU-only PyTorch (optimized for cloud deployment)..."
pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu

echo "===> Installing application requirements..."
pip install --no-cache-dir -r requirements.txt

echo "===> Ensuring headless OpenCV for Linux cloud runtime (no libGL dependency)..."
pip uninstall -y opencv-python opencv-contrib-python || true
pip install --no-cache-dir --force-reinstall --no-deps opencv-python-headless>=4.8.0

echo "===> Build completed successfully!"
