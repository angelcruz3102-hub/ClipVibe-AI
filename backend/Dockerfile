# ============================================================
# ClipVibe AI — Backend (Railway / cualquier Docker)
# ============================================================
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DEBIAN_FRONTEND=noninteractive \
    DENO_INSTALL=/usr/local \
    PATH="/usr/local/bin:${PATH}"

# --- Dependencias del sistema ---
RUN apt-get update && apt-get install -y --no-install-recommends \
        ffmpeg \
        curl \
        unzip \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# --- Deno (para que yt-dlp resuelva YouTube sin errores) ---
RUN curl -fsSL https://deno.land/install.sh | sh -s -- -y \
    && ln -sf /root/.deno/bin/deno /usr/local/bin/deno \
    && deno --version

WORKDIR /app

# --- Python deps ---
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# --- Código ---
COPY main.py ./

# --- Directorios persistentes ---
RUN mkdir -p /app/data /app/outputs /app/outputs/live

EXPOSE 8000

# Railway inyecta $PORT; en Docker local usa 8000
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
