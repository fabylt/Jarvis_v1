import type { BlueprintFile } from '../lib/types';

export const PROXMOX_INFRA_FILES: BlueprintFile[] = [
  {
    path: 'docker-compose.yml',
    category: 'infrastructure',
    language: 'yaml',
    summary: 'Stack completo Proxmox: FastAPI Core, Caddy HTTPS (microfono mobile), Mosquitto MQTT, SearXNG e Faster-Whisper STT.',
    content: `services:
  jarvis-core:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: jarvis-core
    restart: unless-stopped
    env_file:
      - .env
    volumes:
      - ./data:/app/data
      - ./plugins:/app/plugins
      - ./workspace:/app/workspace
    depends_on:
      mosquitto:
        condition: service_healthy
      searxng:
        condition: service_started
    networks:
      - jarvis-net
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8000/health"]
      interval: 30s
      timeout: 5s
      retries: 3

  caddy:
    image: caddy:2.8-alpine
    container_name: jarvis-caddy
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./pwa-dist:/srv/pwa:ro
      - caddy_data:/data
      - caddy_config:/config
    depends_on:
      - jarvis-core
    networks:
      - jarvis-net

  mosquitto:
    image: eclipse-mosquitto:2.0
    container_name: jarvis-mqtt
    restart: unless-stopped
    ports:
      - "1883:1883"
      - "9001:9001"
    volumes:
      - ./mosquitto/config:/mosquitto/config:ro
      - mosquitto_data:/mosquitto/data
      - mosquitto_log:/mosquitto/log
    healthcheck:
      test: ["CMD-SHELL", "mosquitto_sub -t '$$SYS/#' -C 1 -i healthcheck -W 3 || exit 1"]
      interval: 20s
      timeout: 5s
      retries: 5
    networks:
      - jarvis-net

  searxng:
    image: searxng/searxng:latest
    container_name: jarvis-searxng
    restart: unless-stopped
    environment:
      - SEARXNG_BASE_URL=http://searxng:8080/
    volumes:
      - ./searxng:/etc/searxng:rw
    networks:
      - jarvis-net

  whisper-stt:
    image: fedirz/faster-whisper-server:latest-cpu
    container_name: jarvis-whisper
    restart: unless-stopped
    environment:
      - WHISPER__MODEL=Systran/faster-whisper-small
      - WHISPER__INFERENCE_DEVICE=cpu
      - WHISPER__COMPUTE_TYPE=int8
    volumes:
      - whisper_cache:/root/.cache/huggingface
    networks:
      - jarvis-net

networks:
  jarvis-net:
    driver: bridge

volumes:
  caddy_data:
  caddy_config:
  mosquitto_data:
  mosquitto_log:
  whisper_cache:
`,
  },
  {
    path: 'Dockerfile',
    category: 'infrastructure',
    language: 'dockerfile',
    summary: 'Immagine Python 3.12 slim ottimizzata per FastAPI, sqlite-vec, MCP SDK e ricaricamento dinamico plugin.',
    content: `FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \\
    PYTHONUNBUFFERED=1 \\
    PIP_NO_CACHE_DIR=1

RUN apt-get update && apt-get install -y --no-install-recommends \\
    curl \\
    build-essential \\
    libsqlite3-dev \\
    ffmpeg \\
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt

COPY backend/ ./backend/
RUN mkdir -p /app/data /app/plugins /app/workspace

RUN useradd -m -u 1000 jarvis && chown -R jarvis:jarvis /app
USER jarvis

EXPOSE 8000

CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000", "--ws-ping-interval", "20", "--ws-ping-timeout", "20"]
`,
  },
  {
    path: 'Caddyfile',
    category: 'infrastructure',
    language: 'caddyfile',
    summary: 'Reverse proxy HTTPS obbligatorio per Web Audio API su iOS/Android con supporto WebSocket e Tailscale TLS.',
    content: `{
  # Per Tailscale MagicDNS sostituire con il dominio reale (es. jarvis.tailXXXX.ts.net)
  # Per rete locale pura senza dominio pubblico: usare "tls internal" e installare la Root CA di Caddy su smartphone.
}

{$JARVIS_DOMAIN:jarvis.local} {
  tls {$CADDY_TLS_MODE:internal}

  encode gzip zstd

  header {
    Strict-Transport-Security "max-age=31536000; includeSubDomains"
    Permissions-Policy "microphone=(self)"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "strict-origin-when-cross-origin"
  }

  # API REST, WebSocket audio/chat e Webhook Alexa
  handle /api/* {
    reverse_proxy jarvis-core:8000
  }

  handle /ws/* {
    reverse_proxy jarvis-core:8000
  }

  handle /alexa/* {
    reverse_proxy jarvis-core:8000
  }

  # Frontend PWA statico (build Vite copiato in ./pwa-dist)
  handle {
    root * /srv/pwa
    try_files {path} /index.html
    file_server
  }
}
`,
  },
  {
    path: 'mosquitto/config/mosquitto.conf',
    category: 'infrastructure',
    language: 'ini',
    summary: 'Configurazione Eclipse Mosquitto MQTT con persistenza, autenticazione file password e listener WebSocket.',
    content: `persistence true
persistence_location /mosquitto/data/
log_dest file /mosquitto/log/mosquitto.log
log_dest stdout

# Listener MQTT standard per nodi Proxmox, ESP32, Home Assistant e backend Jarvis
listener 1883 0.0.0.0
protocol mqtt

# Listener WebSocket per telemetry bridge interno
listener 9001 0.0.0.0
protocol websockets

# In produzione creare /mosquitto/config/passwd tramite:
# docker exec -it jarvis-mqtt mosquitto_passwd -c /mosquitto/config/passwd jarvis
allow_anonymous false
password_file /mosquitto/config/passwd
`,
  },
  {
    path: 'requirements.txt',
    category: 'infrastructure',
    language: 'text',
    summary: 'Dipendenze Python pinnate per FastAPI, Gemini SDK, MCP, aiomqtt, sqlite-vec e scraping pulito.',
    content: `fastapi==0.115.6
uvicorn[standard]==0.34.0
pydantic==2.10.4
pydantic-settings==2.7.0
httpx==0.28.1
google-genai==1.5.0
openai==1.59.3
aiomqtt==2.3.0
mcp==1.2.1
sqlite-vec==0.1.6
trafilatura==2.0.0
duckduckgo-search==7.2.1
python-multipart==0.0.20
cryptography==44.0.0
`,
  },
  {
    path: '.env.example',
    category: 'infrastructure',
    language: 'bash',
    summary: 'Variabili ambiente complete per Proxmox Core, FreeLLMAPI/Router, Home Assistant, MQTT, Alexa e sicurezza.',
    content: `# === SICUREZZA & DOMINIO ===
JARVIS_DOMAIN=jarvis.tailnet-xxxx.ts.net
CADDY_TLS_MODE=internal
JARVIS_API_TOKEN=genera_un_token_hex_64_caratteri_con_openssl_rand_hex_32

# === LLM ROUTER & FREE TIER POOL ===
GEMINI_API_KEY=your_google_ai_studio_free_key
GROQ_API_KEY=your_groq_free_tier_key
OPENROUTER_API_KEY=your_openrouter_free_key
CEREBRAS_API_KEY=your_cerebras_free_key
FREELLMAPI_BASE_URL=http://freellmapi:8088/v1

# === HOME ASSISTANT & ALEXA ===
HOME_ASSISTANT_URL=http://192.168.1.50:8123
HOME_ASSISTANT_TOKEN=your_ha_long_lived_access_token
DEFAULT_ALEXA_ENTITY=notify.alexa_media_echo_salotto
ALEXA_SKILL_ID=amzn1.ask.skill.xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx

# === MQTT BROKER (PROXMOX NODE BUS) ===
MQTT_HOST=mosquitto
MQTT_PORT=1883
MQTT_USERNAME=jarvis
MQTT_PASSWORD=cambia_questa_password_mqtt

# === RICERCA WEB & STT LOCALE ===
SEARXNG_URL=http://searxng:8080
WHISPER_STT_URL=http://whisper-stt:8000/v1/audio/transcriptions

# === PERCORSI PERSISTENTI ===
JARVIS_DB_PATH=/app/data/jarvis_memory.db
JARVIS_PLUGINS_DIR=/app/plugins
JARVIS_WORKSPACE_DIR=/app/workspace
`,
  },
];
