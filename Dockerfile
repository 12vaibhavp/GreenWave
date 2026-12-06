FROM python:3.11-slim

# Set environment variables
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000 \
    HOST=0.0.0.0

# Install system dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy dependency definition
COPY requirements.txt .

# Install dependencies (CPU PyTorch + headless OpenCV to keep image lightweight)
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu && \
    pip install --no-cache-dir -r requirements.txt && \
    pip uninstall -y opencv-python opencv-contrib-python || true && \
    pip install --no-cache-dir --force-reinstall --no-deps opencv-python-headless>=4.8.0

# Copy application files
COPY . .

# Ensure writable data/sumo dirs for non-root cloud containers (e.g. Hugging Face Spaces)
RUN mkdir -p /app/data/results /app/sumo/routes && \
    chmod -R 777 /app/data /app/sumo/routes /app/sumo/network

# Expose default port
EXPOSE 8000

# Start Uvicorn server respecting cloud platform PORT (e.g., 8000 or 7860)
CMD ["sh", "-c", "uvicorn backend.app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
