import type { BlueprintFile } from '../lib/types';

export const PROXMOX_BACKEND_FILES: BlueprintFile[] = [
  {
    path: 'backend/main.py',
    category: 'backend',
    language: 'python',
    summary: 'Server FastAPI completo con WebSocket vocale/testuale, Auth Bearer, Webhook Alexa Skill, MCP, HA, MQTT e Plugin Hot-Reload.',
    content: `from __future__ import annotations

import asyncio
import json
import os
import secrets
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import Depends, FastAPI, File, Header, HTTPException, Response, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from backend.coding.workspace import ConfinedWorkspace
from backend.integrations.home_assistant import HomeAssistantClient
from backend.integrations.mqtt_bus import JarvisMqttBus
from backend.integrations.web_search import WebSearchService
from backend.llm_router import FreeTierLLMRouter
from backend.mcp_client import McpHubClient
from backend.memory.vector_store import JarvisVectorMemory
from backend.plugins.engine import DynamicPluginEngine

API_TOKEN = os.getenv("JARVIS_API_TOKEN", "")
WHISPER_STT_URL = os.getenv("WHISPER_STT_URL", "http://whisper-stt:8000/v1/audio/transcriptions")
ALEXA_SKILL_ID = os.getenv("ALEXA_SKILL_ID", "")

router_llm = FreeTierLLMRouter()
ha_client = HomeAssistantClient()
web_search = WebSearchService()
mqtt_bus = JarvisMqttBus()
mcp_hub = McpHubClient()
memory_store = JarvisVectorMemory(os.getenv("JARVIS_DB_PATH", "/app/data/jarvis_memory.db"))
plugin_engine = DynamicPluginEngine(os.getenv("JARVIS_PLUGINS_DIR", "/app/plugins"))
coding_ws = ConfinedWorkspace(os.getenv("JARVIS_WORKSPACE_DIR", "/app/workspace"))


def verify_bearer(authorization: str | None = Header(default=None)) -> None:
    if not API_TOKEN:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Token Bearer mancante")
    token = authorization.removeprefix("Bearer ").strip()
    if not secrets.compare_digest(token, API_TOKEN):
        raise HTTPException(status_code=403, detail="Token API non valido")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    memory_store.init_schema()
    plugin_engine.load_all_approved()
    await mqtt_bus.start()
    yield
    await mqtt_bus.stop()
    await mcp_hub.close_all()


app = FastAPI(title="J.A.R.V.I.S. Proxmox Core", version="2.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[f"https://{os.getenv('JARVIS_DOMAIN', 'jarvis.local')}", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    session_id: str = "default"
    routing_mode: str = "auto"
    speak_on_alexa: str | None = None


class TtsRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1200)
    voice: str = "Charon"


class PluginProposal(BaseModel):
    filename: str
    code: str


async def execute_jarvis_turn(prompt: str, routing_mode: str = "auto") -> dict[str, Any]:
    recalled = memory_store.search(prompt, top_k=4)
    memory_context = "\\n".join(f"- [{m['category']}] {m['content']}" for m in recalled)
    active_tools = plugin_engine.list_tool_schemas() + mcp_hub.list_tools()

    system_prompt = (
        "Sei J.A.R.V.I.S., assistente personale su VM Proxmox. Rispondi in italiano naturale e diretto.\\n"
        "REGOLA TASSATIVA SENSORI: NON inventare mai sensori, luci, temperature o dispositivi. "
        "Riporta esclusivamente valori letti realmente da Home Assistant, MCP o sistema operativo; "
        "se un sensore non esiste o non è raggiungibile, dillo chiaramente.\\n"
        f"Memoria rilevante:\\n{memory_context or 'Nessun ricordo specifico.'}\\n"
        f"Tool dinamici/MCP disponibili: {json.dumps([t['name'] for t in active_tools])}"
    )

    task_override = None if routing_mode == "auto" else routing_mode
    result = await router_llm.complete(prompt=prompt, system_prompt=system_prompt, task_override=task_override)
    memory_store.add("conversation", f"Utente: {prompt} -> Jarvis: {result['text'][:240]}", ["dialogo"])
    await mqtt_bus.publish(
        "jarvis/events/response",
        {
            "provider": result["provider"],
            "model": result["model"],
            "task_profile": result.get("task_profile", "fast_dialogue"),
            "latency_ms": result["latency_ms"],
        },
    )
    return result


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "providers": router_llm.get_quota_snapshot(),
        "loaded_plugins": list(plugin_engine.active_tools.keys()),
        "mqtt_connected": mqtt_bus.connected,
    }


@app.post("/api/chat", dependencies=[Depends(verify_bearer)])
async def api_chat(req: ChatRequest) -> dict[str, Any]:
    res = await execute_jarvis_turn(req.message, routing_mode=req.routing_mode)
    if req.speak_on_alexa:
        await ha_client.send_alexa_tts(req.speak_on_alexa, res["text"])
    return res


@app.post("/api/tts", dependencies=[Depends(verify_bearer)])
async def api_tts(req: TtsRequest) -> Response:
    wav_bytes = await asyncio.to_thread(router_llm.synthesize_neural_wav, req.text, req.voice)
    return Response(content=wav_bytes, media_type="audio/wav", headers={"Cache-Control": "no-store"})


@app.post("/api/audio/transcribe", dependencies=[Depends(verify_bearer)])
async def transcribe_audio(file: UploadFile = File(...)) -> dict[str, str]:
    audio_bytes = await file.read()
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(
            WHISPER_STT_URL,
            files={"file": (file.filename or "voice.webm", audio_bytes, file.content_type or "audio/webm")},
            data={"language": "it"},
        )
        resp.raise_for_status()
        payload = resp.json()
    return {"text": payload.get("text", "").strip()}


@app.post("/api/ha/service", dependencies=[Depends(verify_bearer)])
async def call_ha_service(body: dict[str, Any]) -> dict[str, Any]:
    domain = str(body["domain"])
    service = str(body["service"])
    entity_id = str(body["entity_id"])
    extra = body.get("data", {})
    out = await ha_client.call_service(domain, service, entity_id, extra)
    await mqtt_bus.publish("jarvis/ha/command", {"domain": domain, "service": service, "entity_id": entity_id})
    return {"ok": True, "result": out}


@app.post("/api/search", dependencies=[Depends(verify_bearer)])
async def api_search(body: dict[str, str]) -> dict[str, Any]:
    results = await web_search.search_and_extract(body.get("query", ""), max_results=4)
    return {"results": results}


@app.post("/api/plugins/stage", dependencies=[Depends(verify_bearer)])
async def stage_plugin(proposal: PluginProposal) -> dict[str, Any]:
    return plugin_engine.stage_plugin(proposal.filename, proposal.code)


@app.post("/api/plugins/{plugin_id}/approve", dependencies=[Depends(verify_bearer)])
async def approve_plugin(plugin_id: str) -> dict[str, Any]:
    return plugin_engine.approve_and_hot_reload(plugin_id)


@app.post("/alexa/webhook")
async def alexa_webhook(payload: dict[str, Any]) -> dict[str, Any]:
    app_id = payload.get("session", {}).get("application", {}).get("applicationId", "")
    if ALEXA_SKILL_ID and app_id and app_id != ALEXA_SKILL_ID:
        raise HTTPException(status_code=403, detail="Skill ID non autorizzata")

    req = payload.get("request", {})
    req_type = req.get("type")

    if req_type == "LaunchRequest":
        speech = "Jarvis è pronto sul nodo Proxmox. Come posso aiutarti?"
        return _alexa_envelope(speech, end_session=False)

    if req_type == "IntentRequest":
        slots = req.get("intent", {}).get("slots", {})
        query = (slots.get("query") or {}).get("value") or ""
        if not query:
            return _alexa_envelope("Non ho colto il comando. Puoi ripetere?", end_session=False)
        res = await execute_jarvis_turn(query)
        return _alexa_envelope(res["text"], end_session=False)

    return _alexa_envelope("A presto.", end_session=True)


def _alexa_envelope(text: str, end_session: bool = False) -> dict[str, Any]:
    clean = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return {
        "version": "1.0",
        "response": {
            "outputSpeech": {"type": "SSML", "ssml": f"<speak>{clean}</speak>"},
            "card": {"type": "Simple", "title": "J.A.R.V.I.S.", "content": text},
            "shouldEndSession": end_session,
        },
    }


@app.websocket("/ws/jarvis")
async def ws_jarvis(websocket: WebSocket) -> None:
    token = websocket.query_params.get("token", "")
    if API_TOKEN and not secrets.compare_digest(token, API_TOKEN):
        await websocket.close(code=4401)
        return
    await websocket.accept()
    try:
        while True:
            raw = await websocket.receive_text()
            data = json.loads(raw)
            msg = str(data.get("message", "")).strip()
            if not msg:
                continue
            res = await execute_jarvis_turn(msg)
            await websocket.send_json({"type": "assistant_reply", **res, "quotas": router_llm.get_quota_snapshot()})
    except WebSocketDisconnect:
        return
`,
  },
  {
    path: 'backend/llm_router.py',
    category: 'backend',
    language: 'python',
    summary: 'Router LLM dinamico per compito (Flash Lite per dialogo rapido, Hydrogen per ricerca/coding, Groq 8B/70B & OpenRouter fallback) + TTS neurale 24 kHz.',
    content: `from __future__ import annotations

import os
import re
import time
from dataclasses import dataclass, field
from typing import Any, Literal

import httpx
from google import genai
from google.genai import types

TaskProfile = Literal["fast_dialogue", "search_tools", "deep_coding"]


@dataclass
class ProviderSlot:
    id: str
    name: str
    model: str
    priority: int
    best_for: tuple[TaskProfile, ...]
    rpm_limit: int
    rpd_limit: int
    rpm_used: int = 0
    rpd_used: int = 0
    window_start: float = field(default_factory=time.time)
    cooldown_until: float = 0.0

    def is_available(self, now: float) -> bool:
        if now < self.cooldown_until:
            return False
        if now - self.window_start >= 60.0:
            self.rpm_used = 0
            self.window_start = now
        return self.rpm_used < self.rpm_limit and self.rpd_used < self.rpd_limit


class FreeTierLLMRouter:
    """Router task-aware compatibile con FreeLLMAPI: usa modelli rapidi per dialogo e potenti solo per codice/ricerca."""

    def __init__(self) -> None:
        self.gemini_key = os.getenv("GEMINI_API_KEY", "")
        self.groq_key = os.getenv("GROQ_API_KEY", "")
        self.openrouter_key = os.getenv("OPENROUTER_API_KEY", "")
        self.gemini_client = genai.Client(api_key=self.gemini_key) if self.gemini_key else None

        self.slots: list[ProviderSlot] = [
            ProviderSlot(
                "gemini-lite-free",
                "Google Gemini Flash Lite",
                "gemini-3.1-flash-lite",
                1,
                ("fast_dialogue",),
                rpm_limit=30,
                rpd_limit=1500,
            ),
            ProviderSlot(
                "gemini-free",
                "Google Gemini Flash",
                "gemini-4-hydrogen",
                2,
                ("search_tools", "deep_coding"),
                rpm_limit=15,
                rpd_limit=1500,
            ),
            ProviderSlot(
                "groq-fast",
                "Groq Instant 8B",
                "llama-3.1-8b-instant",
                3,
                ("fast_dialogue",),
                rpm_limit=30,
                rpd_limit=14400,
            ),
            ProviderSlot(
                "groq-free",
                "Groq Versatile 70B",
                "llama-3.3-70b-versatile",
                4,
                ("search_tools", "deep_coding"),
                rpm_limit=30,
                rpd_limit=1000,
            ),
            ProviderSlot(
                "openrouter-free",
                "OpenRouter (:free)",
                "meta-llama/llama-3.3-70b-instruct:free",
                5,
                ("fast_dialogue", "search_tools", "deep_coding"),
                rpm_limit=20,
                rpd_limit=200,
            ),
        ]

    @staticmethod
    def classify_task(prompt: str) -> TaskProfile:
        lower = prompt.lower()
        if re.search(r"\\b(plugin|codice|python|script|dockerfile|architettur|debug|sql|fastapi|ottimizza)\\b", lower) or len(lower) > 340:
            return "deep_coding"
        if re.search(r"\\b(cerca|notizi|ultim|meteo|prezzo|web|mcp|cluster|proxmox|zfs|confronta)\\b", lower):
            return "search_tools"
        return "fast_dialogue"

    def get_quota_snapshot(self) -> list[dict[str, Any]]:
        now = time.time()
        return [
            {
                "id": s.id,
                "name": s.name,
                "model": s.model,
                "best_for": list(s.best_for),
                "rpm_used": s.rpm_used,
                "rpm_limit": s.rpm_limit,
                "rpd_used": s.rpd_used,
                "rpd_limit": s.rpd_limit,
                "available": s.is_available(now),
            }
            for s in sorted(self.slots, key=lambda item: item.priority)
        ]

    async def complete(self, prompt: str, system_prompt: str, task_override: TaskProfile | None = None) -> dict[str, Any]:
        task: TaskProfile = task_override or self.classify_task(prompt)
        ordered = sorted(self.slots, key=lambda s: (0 if task in s.best_for else 1, s.priority))
        errors: list[str] = []

        for slot in ordered:
            if not slot.is_available(time.time()):
                continue
            started = time.perf_counter()
            try:
                if slot.id.startswith("gemini") and self.gemini_client:
                    text = self._call_gemini(slot.model, prompt, system_prompt)
                elif slot.id.startswith("groq") and self.groq_key:
                    text = await self._call_openai_compat(
                        "https://api.groq.com/openai/v1/chat/completions", self.groq_key, slot.model, prompt, system_prompt
                    )
                elif slot.id == "openrouter-free" and self.openrouter_key:
                    text = await self._call_openai_compat(
                        "https://openrouter.ai/api/v1/chat/completions", self.openrouter_key, slot.model, prompt, system_prompt
                    )
                else:
                    continue

                slot.rpm_used += 1
                slot.rpd_used += 1
                latency_ms = int((time.perf_counter() - started) * 1000)
                return {
                    "text": text,
                    "provider": slot.name,
                    "model": slot.model,
                    "task_profile": task,
                    "latency_ms": latency_ms,
                }
            except Exception as exc:
                if "429" in str(exc) or "RESOURCE_EXHAUSTED" in str(exc):
                    slot.cooldown_until = time.time() + 60.0
                errors.append(f"{slot.id}: {exc}")

        raise RuntimeError(f"Nessun provider free-tier disponibile: {'; '.join(errors)}")

    def synthesize_neural_wav(self, text: str, voice_name: str = "Charon") -> bytes:
        """Genera audio WAV 24kHz naturale (non metallico) con gemini-3.8-flash-lite-tts."""
        if not self.gemini_client:
            raise RuntimeError("GEMINI_API_KEY mancante per la sintesi vocale neurale")
        resp = self.gemini_client.models.generate_content(
            model="gemini-3.8-flash-lite-tts",
            contents=text[:1200],
            config=types.GenerateContentConfig(
                response_modalities=["AUDIO"],
                speech_config=types.SpeechConfig(
                    voice_config=types.VoiceConfig(
                        prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice_name)
                    )
                ),
            ),
        )
        part = resp.candidates[0].content.parts[0]
        return bytes(part.inline_data.data)

    def _call_gemini(self, model: str, prompt: str, system_prompt: str) -> str:
        assert self.gemini_client is not None
        resp = self.gemini_client.models.generate_content(
            model=model,
            contents=prompt,
            config=types.GenerateContentConfig(system_instruction=system_prompt),
        )
        return (resp.text or "").strip()

    async def _call_openai_compat(
        self, url: str, api_key: str, model: str, prompt: str, system_prompt: str
    ) -> str:
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": prompt},
            ],
        }
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            return str(resp.json()["choices"][0]["message"]["content"]).strip()
`,
  },
  {
    path: 'backend/mcp_client.py',
    category: 'backend',
    language: 'python',
    summary: 'Client conforme al Model Context Protocol (MCP) con supporto nativo a trasporti stdio e SSE.',
    content: `from __future__ import annotations

from contextlib import AsyncExitStack
from dataclasses import dataclass
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.sse import sse_client
from mcp.client.stdio import stdio_client


@dataclass
class ConnectedMcpServer:
    server_id: str
    transport: str
    session: ClientSession
    tools: list[dict[str, Any]]


class McpHubClient:
    """Gestisce connessioni multiple a server MCP locali (stdio) e remoti (SSE)."""

    def __init__(self) -> None:
        self._stack = AsyncExitStack()
        self._servers: dict[str, ConnectedMcpServer] = {}

    async def connect_stdio(self, server_id: str, command: str, args: list[str], env: dict[str, str] | None = None) -> list[dict[str, Any]]:
        params = StdioServerParameters(command=command, args=args, env=env)
        read_stream, write_stream = await self._stack.enter_async_context(stdio_client(params))
        session = await self._stack.enter_async_context(ClientSession(read_stream, write_stream))
        await session.initialize()
        tools = await self._discover_tools(server_id, session)
        self._servers[server_id] = ConnectedMcpServer(server_id, "stdio", session, tools)
        return tools

    async def connect_sse(self, server_id: str, sse_url: str, headers: dict[str, str] | None = None) -> list[dict[str, Any]]:
        read_stream, write_stream = await self._stack.enter_async_context(sse_client(sse_url, headers=headers or {}))
        session = await self._stack.enter_async_context(ClientSession(read_stream, write_stream))
        await session.initialize()
        tools = await self._discover_tools(server_id, session)
        self._servers[server_id] = ConnectedMcpServer(server_id, "sse", session, tools)
        return tools

    async def _discover_tools(self, server_id: str, session: ClientSession) -> list[dict[str, Any]]:
        listed = await session.list_tools()
        return [
            {
                "server_id": server_id,
                "name": t.name,
                "description": t.description or "",
                "input_schema": t.inputSchema,
            }
            for t in listed.tools
        ]

    def list_tools(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for srv in self._servers.values():
            out.extend(srv.tools)
        return out

    async def call_tool(self, server_id: str, tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        srv = self._servers.get(server_id)
        if not srv:
            raise KeyError(f"Server MCP '{server_id}' non connesso")
        res = await srv.session.call_tool(tool_name, arguments=arguments)
        text_parts = [getattr(c, "text", str(c)) for c in res.content]
        return {"is_error": bool(res.isError), "output": "\\n".join(text_parts)}

    async def close_all(self) -> None:
        await self._stack.aclose()
        self._servers.clear()
`,
  },
  {
    path: 'backend/integrations/home_assistant.py',
    category: 'backend',
    language: 'python',
    summary: 'Connettore Home Assistant REST + Alexa Media Player TTS (notify.alexa_media_...) per controllo domotico e output Echo.',
    content: `from __future__ import annotations

import os
from typing import Any

import httpx


class HomeAssistantClient:
    """Interfaccia REST per stato sensori, controllo entità e TTS su dispositivi Amazon Echo."""

    def __init__(self) -> None:
        self.base_url = os.getenv("HOME_ASSISTANT_URL", "http://homeassistant.local:8123").rstrip("/")
        self.token = os.getenv("HOME_ASSISTANT_TOKEN", "")
        self.default_alexa = os.getenv("DEFAULT_ALEXA_ENTITY", "notify.alexa_media_echo_salotto")

    @property
    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
        }

    async def get_states(self, domain_filter: str | None = None) -> list[dict[str, Any]]:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(f"{self.base_url}/api/states", headers=self._headers)
            resp.raise_for_status()
            states: list[dict[str, Any]] = resp.json()
        if domain_filter:
            return [s for s in states if str(s.get("entity_id", "")).startswith(f"{domain_filter}.")]
        return states

    async def call_service(
        self, domain: str, service: str, entity_id: str, extra_data: dict[str, Any] | None = None
    ) -> list[dict[str, Any]]:
        payload: dict[str, Any] = {"entity_id": entity_id}
        if extra_data:
            payload.update(extra_data)
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{self.base_url}/api/services/{domain}/{service}",
                headers=self._headers,
                json=payload,
            )
            resp.raise_for_status()
            return resp.json()

    async def send_alexa_tts(
        self, target_service: str | None, message: str, mode: str = "tts"
    ) -> dict[str, Any]:
        """Invia un messaggio vocale ai dispositivi Echo via integrazione HACS alexa_media_player."""
        service_full = (target_service or self.default_alexa).strip()
        service_name = service_full.removeprefix("notify.")
        payload = {
            "message": message,
            "data": {"type": mode},  # "tts" oppure "announce"
        }
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{self.base_url}/api/services/notify/{service_name}",
                headers=self._headers,
                json=payload,
            )
            resp.raise_for_status()
            return {"sent_to": service_name, "mode": mode, "chars": len(message)}
`,
  },
  {
    path: 'backend/integrations/web_search.py',
    category: 'backend',
    language: 'python',
    summary: 'Ricerca web ultra-rapida (< 1.2s): race parallela SearXNG/DuckDuckGo snippet-first con cache TTL 180s (niente latenza Tavily o scraping sequenziale).',
    content: `from __future__ import annotations

import asyncio
import os
import time
from typing import Any

import httpx
from duckduckgo_search import DDGS


class WebSearchService:
    """Ricerca web a bassa latenza: snippet-first parallelo + cache TTL 180s."""

    CACHE_TTL_SEC = 180.0

    def __init__(self) -> None:
        self.searxng_url = os.getenv("SEARXNG_URL", "http://searxng:8080").rstrip("/")
        self._cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}

    async def search_and_extract(self, query: str, max_results: int = 4) -> list[dict[str, Any]]:
        key = query.strip().lower()
        cached = self._cache.get(key)
        if cached and cached[0] > time.time():
            return cached[1]

        # Esegue SearXNG locale e DuckDuckGo in parallelo con timeout aggressivo (2.2s)
        searx_task = asyncio.create_task(self._query_searxng(query, max_results))
        ddg_task = asyncio.create_task(asyncio.to_thread(self._query_ddg, query, max_results))

        candidates: list[dict[str, str]] = []
        done, pending = await asyncio.wait({searx_task, ddg_task}, timeout=2.2, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            try:
                rows = task.result()
                if rows:
                    candidates = rows
                    break
            except Exception:
                pass

        if not candidates and pending:
            done2, _ = await asyncio.wait(pending, timeout=2.0)
            for task in done2:
                try:
                    rows = task.result()
                    if rows:
                        candidates = rows
                        break
                except Exception:
                    pass

        for task in pending:
            if not task.done():
                task.cancel()

        # Snippet-first: evita lo scraping HTML sequenziale (risparmia 4-10 secondi a query)
        results = [
            {"title": item["title"], "url": item["url"], "excerpt": item.get("snippet", "")[:500]}
            for item in candidates[:max_results]
        ]
        if results:
            self._cache[key] = (time.time() + self.CACHE_TTL_SEC, results)
        return results

    async def _query_searxng(self, query: str, limit: int) -> list[dict[str, str]]:
        try:
            async with httpx.AsyncClient(timeout=2.0) as client:
                resp = await client.get(
                    f"{self.searxng_url}/search",
                    params={"q": query, "format": "json", "language": "it-IT"},
                )
                resp.raise_for_status()
                data = resp.json()
            return [
                {"title": r.get("title", ""), "url": r.get("url", ""), "snippet": r.get("content", "")}
                for r in data.get("results", [])[:limit]
                if r.get("url")
            ]
        except Exception:
            return []

    def _query_ddg(self, query: str, limit: int) -> list[dict[str, str]]:
        try:
            with DDGS(timeout=2) as ddgs:
                rows = list(ddgs.text(query, region="it-it", max_results=limit))
            return [
                {"title": r.get("title", ""), "url": r.get("href", ""), "snippet": r.get("body", "")}
                for r in rows
                if r.get("href")
            ]
        except Exception:
            return []
`,
  },
  {
    path: 'backend/voice/wake_barge_in.py',
    category: 'backend',
    language: 'python',
    summary: 'Motore locale openWakeWord ("Hey Jarvis") + Silero VAD per ascolto full-duplex e barge-in (interruzione istantanea mentre Jarvis parla).',
    content: `from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Callable, Coroutine, Any


@dataclass
class BargeInState:
    is_speaking: bool = False
    playback_started_at: float = 0.0
    grace_period_sec: float = 0.35
    loud_frames: int = 0
    min_loud_frames: int = 3
    vad_threshold: float = 0.55


class WakeWordBargeInController:
    """Coordina rilevamento wake word 'hey_jarvis' e interruzione istantanea (barge-in) via VAD."""

    def __init__(self, on_barge_in: Callable[[], Coroutine[Any, Any, None]]) -> None:
        self.state = BargeInState()
        self.on_barge_in = on_barge_in

    def mark_speaking(self, active: bool) -> None:
        self.state.is_speaking = active
        self.state.loud_frames = 0
        if active:
            self.state.playback_started_at = time.monotonic()

    async def process_vad_probability(self, speech_prob: float) -> bool:
        """Riceve la probabilità vocale da Silero VAD (frame 32ms) e interrompe il TTS se l'utente parla."""
        if not self.state.is_speaking:
            return False
        if (time.monotonic() - self.state.playback_started_at) < self.state.grace_period_sec:
            return False

        if speech_prob >= self.state.vad_threshold:
            self.state.loud_frames += 1
        else:
            self.state.loud_frames = 0

        if self.state.loud_frames >= self.state.min_loud_frames:
            self.state.is_speaking = False
            self.state.loud_frames = 0
            await self.on_barge_in()
            return True
        return False
`,
  },
  {
    path: 'backend/integrations/mqtt_bus.py',
    category: 'backend',
    language: 'python',
    summary: 'Bus eventi asincrono aiomqtt per coordinare nodi Proxmox, sensori IoT, Home Assistant e dispositivi satellite.',
    content: `from __future__ import annotations

import asyncio
import json
import os
from typing import Any, Callable, Coroutine

import aiomqtt


class JarvisMqttBus:
    """Broker pub/sub asincrono sui topic jarvis/# per orchestrazione multi-nodo."""

    def __init__(self) -> None:
        self.host = os.getenv("MQTT_HOST", "mosquitto")
        self.port = int(os.getenv("MQTT_PORT", "1883"))
        self.username = os.getenv("MQTT_USERNAME") or None
        self.password = os.getenv("MQTT_PASSWORD") or None
        self._client: aiomqtt.Client | None = None
        self._task: asyncio.Task[None] | None = None
        self.connected = False
        self._handlers: list[Callable[[str, dict[str, Any]], Coroutine[Any, Any, None]]] = []

    def on_message(self, handler: Callable[[str, dict[str, Any]], Coroutine[Any, Any, None]]) -> None:
        self._handlers.append(handler)

    async def start(self) -> None:
        self._task = asyncio.create_task(self._run_loop())

    async def _run_loop(self) -> None:
        while True:
            try:
                async with aiomqtt.Client(
                    hostname=self.host,
                    port=self.port,
                    username=self.username,
                    password=self.password,
                    identifier="jarvis-proxmox-core",
                ) as client:
                    self._client = client
                    self.connected = True
                    await client.subscribe("jarvis/nodes/+/telemetry")
                    await client.subscribe("jarvis/commands/#")
                    async for message in client.messages:
                        topic = str(message.topic)
                        raw = message.payload.decode("utf-8", errors="ignore")
                        try:
                            parsed = json.loads(raw)
                        except json.JSONDecodeError:
                            parsed = {"raw": raw}
                        for cb in self._handlers:
                            await cb(topic, parsed)
            except asyncio.CancelledError:
                self.connected = False
                raise
            except Exception:
                self.connected = False
                self._client = None
                await asyncio.sleep(5)

    async def publish(self, topic: str, payload: dict[str, Any], qos: int = 1) -> None:
        if not self._client or not self.connected:
            return
        await self._client.publish(topic, json.dumps(payload, ensure_ascii=False), qos=qos)

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self.connected = False
`,
  },
  {
    path: 'backend/memory/vector_store.py',
    category: 'backend',
    language: 'python',
    summary: 'Memoria a lungo termine su SQLite + sqlite-vec con migrazione automatica da data/JARVIS-MEMORIA.md.',
    content: `from __future__ import annotations

import hashlib
import json
import math
import sqlite3
import struct
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import sqlite_vec


class JarvisVectorMemory:
    """Persistenza semantica locale leggera su SQLite + sqlite-vec."""

    DIM = 64

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.enable_load_extension(True)
        sqlite_vec.load(conn)
        conn.enable_load_extension(False)
        return conn

    def init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS memories (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    category TEXT NOT NULL,
                    content TEXT NOT NULL,
                    tags_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                f"""
                CREATE VIRTUAL TABLE IF NOT EXISTS memories_vec USING vec0(
                    memory_id INTEGER PRIMARY KEY,
                    embedding float[{self.DIM}]
                )
                """
            )

    def _embed_local(self, text: str) -> bytes:
        vec = [0.0] * self.DIM
        for token in text.lower().split():
            digest = hashlib.sha256(token.encode("utf-8")).digest()
            idx = digest[0] % self.DIM
            sign = 1.0 if digest[1] % 2 == 0 else -1.0
            vec[idx] += sign
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        normalized = [v / norm for v in vec]
        return struct.pack(f"{self.DIM}f", *normalized)

    def add(self, category: str, content: str, tags: list[str]) -> int:
        now = datetime.now(timezone.utc).isoformat()
        blob = self._embed_local(f"{category} {content} {' '.join(tags)}")
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO memories (category, content, tags_json, created_at) VALUES (?, ?, ?, ?)",
                (category, content, json.dumps(tags, ensure_ascii=False), now),
            )
            row_id = int(cur.lastrowid)
            conn.execute(
                "INSERT INTO memories_vec (memory_id, embedding) VALUES (?, ?)",
                (row_id, blob),
            )
        return row_id

    def search(self, query: str, top_k: int = 5) -> list[dict[str, Any]]:
        q_blob = self._embed_local(query)
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT m.id, m.category, m.content, m.tags_json, m.created_at, v.distance
                FROM memories_vec v
                JOIN memories m ON m.id = v.memory_id
                WHERE v.embedding MATCH ? AND k = ?
                ORDER BY v.distance ASC
                """,
                (q_blob, top_k),
            ).fetchall()
        return [
            {
                "id": r[0],
                "category": r[1],
                "content": r[2],
                "tags": json.loads(r[3]),
                "created_at": r[4],
                "distance": round(float(r[5]), 4),
            }
            for r in rows
        ]

    def migrate_legacy_markdown(self, markdown_path: str) -> int:
        """Importa le memorie legacy dal file data/JARVIS-MEMORIA.md di jarvis-tiktok."""
        path = Path(markdown_path)
        if not path.exists():
            return 0
        imported = 0
        for line in path.read_text(encoding="utf-8").splitlines():
            clean = line.strip()
            if clean.startswith(("-", "*")) and len(clean) > 6:
                self.add("fact", clean.lstrip("-* ").strip(), ["jarvis-tiktok-migration"])
                imported += 1
        return imported
`,
  },
  {
    path: 'backend/plugins/engine.py',
    category: 'backend',
    language: 'python',
    summary: 'Motore Dynamic Tools con validazione AST sandbox, approvazione Human-in-the-Loop e hot-reload via importlib.',
    content: `from __future__ import annotations

import ast
import importlib.util
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

FORBIDDEN_IMPORTS = {"subprocess", "ctypes", "pty", "shutil", "socket", "multiprocessing"}
FORBIDDEN_CALLS = {"eval", "exec", "__import__", "compile", "system", "popen"}


@dataclass
class StagedPlugin:
    plugin_id: str
    filename: str
    code: str
    approved: bool = False


class DynamicPluginEngine:
    """Consente a Jarvis di proporre nuovi tool Python, validarli via AST e ricaricarli a caldo."""

    def __init__(self, plugins_dir: str) -> None:
        self.plugins_dir = Path(plugins_dir).resolve()
        self.plugins_dir.mkdir(parents=True, exist_ok=True)
        self.staged: dict[str, StagedPlugin] = {}
        self.active_tools: dict[str, Callable[..., Any]] = {}
        self.tool_metadata: dict[str, dict[str, str]] = {}

    def validate_ast(self, code: str) -> tuple[bool, list[str]]:
        errors: list[str] = []
        try:
            tree = ast.parse(code)
        except SyntaxError as exc:
            return False, [f"Errore di sintassi Python alla riga {exc.lineno}: {exc.msg}"]

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root = alias.name.split(".")[0]
                    if root in FORBIDDEN_IMPORTS:
                        errors.append(f"Import non consentito nella sandbox: {root}")
            elif isinstance(node, ast.ImportFrom) and node.module:
                root = node.module.split(".")[0]
                if root in FORBIDDEN_IMPORTS:
                    errors.append(f"ImportFrom non consentito nella sandbox: {root}")
            elif isinstance(node, ast.Call):
                name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
                if name in FORBIDDEN_CALLS:
                    errors.append(f"Chiamata bloccata per sicurezza: {name}()")

        return len(errors) == 0, errors

    def stage_plugin(self, filename: str, code: str) -> dict[str, Any]:
        safe_name = Path(filename).name
        if not safe_name.endswith(".py"):
            raise ValueError("Il plugin deve avere estensione .py")
        ok, errors = self.validate_ast(code)
        if not ok:
            raise ValueError("; ".join(errors))

        plugin_id = str(uuid.uuid4())[:8]
        self.staged[plugin_id] = StagedPlugin(plugin_id=plugin_id, filename=safe_name, code=code)
        return {
            "plugin_id": plugin_id,
            "filename": safe_name,
            "status": "pending_human_approval",
            "message": "Validazione AST superata. In attesa di conferma esplicita dell'utente.",
        }

    def approve_and_hot_reload(self, plugin_id: str) -> dict[str, Any]:
        staged = self.staged.get(plugin_id)
        if not staged:
            raise KeyError("Plugin in attesa non trovato")
        target_path = (self.plugins_dir / staged.filename).resolve()
        if not str(target_path).startswith(str(self.plugins_dir)):
            raise ValueError("Percorso plugin fuori dalla directory consentita")

        target_path.write_text(staged.code, encoding="utf-8")
        staged.approved = True
        loaded = self._load_module_file(target_path)
        return {"plugin_id": plugin_id, "status": "active", "loaded_tools": loaded}

    def load_all_approved(self) -> list[str]:
        loaded: list[str] = []
        for py_file in sorted(self.plugins_dir.glob("*.py")):
            loaded.extend(self._load_module_file(py_file))
        return loaded

    def _load_module_file(self, py_file: Path) -> list[str]:
        mod_name = f"jarvis_plugin_{py_file.stem}"
        if mod_name in sys.modules:
            del sys.modules[mod_name]
        spec = importlib.util.spec_from_file_location(mod_name, py_file)
        if not spec or not spec.loader:
            return []
        module = importlib.util.module_from_spec(spec)
        sys.modules[mod_name] = module
        spec.loader.exec_module(module)

        found: list[str] = []
        for attr_name in dir(module):
            fn = getattr(module, attr_name)
            if callable(fn) and getattr(fn, "_is_jarvis_tool", False):
                t_name = getattr(fn, "_tool_name", attr_name)
                t_desc = getattr(fn, "_tool_description", fn.__doc__ or "")
                self.active_tools[t_name] = fn
                self.tool_metadata[t_name] = {"name": t_name, "description": t_desc.strip()}
                found.append(t_name)
        return found

    def list_tool_schemas(self) -> list[dict[str, str]]:
        return list(self.tool_metadata.values())
`,
  },
  {
    path: 'backend/coding/workspace.py',
    category: 'backend',
    language: 'python',
    summary: 'Coding Assistant con confinamento rigoroso del filesystem (anti path-traversal) per creare, leggere e modificare script.',
    content: `from __future__ import annotations

import os
from pathlib import Path


class ConfinedWorkspace:
    """Accesso sicuro e confinato al workspace di sviluppo di J.A.R.V.I.S."""

    def __init__(self, root_dir: str) -> None:
        self.root = Path(root_dir).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _safe_resolve(self, relative_path: str) -> Path:
        candidate = (self.root / relative_path).resolve()
        root_prefix = str(self.root) + os.sep
        if str(candidate) != str(self.root) and not str(candidate).startswith(root_prefix):
            raise PermissionError("Path traversal bloccato: percorso esterno al workspace")
        return candidate

    def list_files(self) -> list[str]:
        return sorted(
            str(p.relative_to(self.root))
            for p in self.root.rglob("*")
            if p.is_file() and ".git" not in p.parts
        )

    def read_file(self, relative_path: str) -> str:
        target = self._safe_resolve(relative_path)
        return target.read_text(encoding="utf-8")

    def write_file(self, relative_path: str, content: str) -> dict[str, int | str]:
        target = self._safe_resolve(relative_path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        return {"path": relative_path, "bytes": len(content.encode("utf-8"))}
`,
  },
  {
    path: 'alexa_skill/interaction_model.json',
    category: 'alexa_docs',
    language: 'json',
    summary: 'Modello di interazione Alexa Custom Skill (it-IT) per inoltrare richieste vocali da Echo al server Proxmox.',
    content: `{
  "interactionModel": {
    "languageModel": {
      "invocationName": "jarvis",
      "intents": [
        {
          "name": "JarvisQueryIntent",
          "slots": [
            {
              "name": "query",
              "type": "AMAZON.SearchQuery"
            }
          ],
          "samples": [
            "di {query}",
            "chiedi {query}",
            "dimmi {query}",
            "esegui {query}",
            "controlla {query}",
            "{query}"
          ]
        },
        { "name": "AMAZON.CancelIntent", "samples": [] },
        { "name": "AMAZON.HelpIntent", "samples": [] },
        { "name": "AMAZON.StopIntent", "samples": [] },
        { "name": "AMAZON.FallbackIntent", "samples": [] }
      ],
      "types": []
    }
  }
}
`,
  },
  {
    path: 'docs/PROXMOX_SETUP_GUIDE.md',
    category: 'alexa_docs',
    language: 'markdown',
    summary: 'Guida operativa passo-passo: VM Proxmox, Tailscale HTTPS, Home Assistant, Alexa Media Player, Skill Alexa e limiti Amazon.',
    content: `# Guida di Avvio Produzione — J.A.R.V.I.S. Proxmox Core

## 1. Preparazione VM su Proxmox VE
1. Crea una VM Ubuntu Server 24.04 LTS (minimo 4 vCPU, 6 GB RAM, 32 GB SSD; se usi Faster-Whisper GPU passthrough assegna 4 GB VRAM).
2. Installa Docker Engine + Docker Compose v2 e Tailscale:
   \`\`\`bash
   curl -fsSL https://get.docker.com | sh
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up --ssh
   \`\`\`
3. Abilita **Tailscale HTTPS** dalla dashboard Tailscale (DNS -> Enable HTTPS) per ottenere un certificato TLS valido riconosciuto automaticamente da iOS Safari e Android Chrome (necessario affinché \`navigator.mediaDevices.getUserMedia\` abiliti il microfono PWA).

## 2. Configurazione MQTT & Avvio Stack
1. Genera la password del broker Eclipse Mosquitto:
   \`\`\`bash
   mkdir -p mosquitto/config
   docker run --rm -v "$PWD/mosquitto/config:/mosquitto/config" eclipse-mosquitto:2.0 \\
     mosquitto_passwd -b -c /mosquitto/config/passwd jarvis "LA_TUA_PASSWORD_MQTT"
   \`\`\`
2. Compila \`.env\` da \`.env.example\` impostando \`JARVIS_API_TOKEN\`, \`GEMINI_API_KEY\`, \`HOME_ASSISTANT_URL\` e \`HOME_ASSISTANT_TOKEN\`.
3. Avvia tutti i servizi:
   \`\`\`bash
   docker compose up -d --build
   \`\`\`

## 3. Collegamento Home Assistant + Output TTS su Amazon Echo
1. In Home Assistant apri **Profilo -> Token di accesso a lunga durata** e genera il token per \`.env\`.
2. Installa da **HACS** l'integrazione \`Alexa Media Player\` e autenticati con il tuo account Amazon.
3. Verifica in **Strumenti per sviluppatori -> Azioni** i servizi generati, ad esempio \`notify.alexa_media_echo_salotto\`.
4. Imposta \`DEFAULT_ALEXA_ENTITY\` in \`.env\` e verifica l'integrazione MQTT di Home Assistant puntandola al broker Mosquitto della VM Proxmox (\`1883\`).

## 4. Input Vocale da Echo -> Jarvis (Custom Alexa Skill)
1. Accedi alla **Alexa Developer Console** -> *Create Skill* -> Nome: \`Jarvis\` -> Lingua: \`Italian (IT)\` -> Modello: \`Custom\` -> Hosting: \`Provision your own\`.
2. Nella scheda **Interaction Model -> JSON Editor**, incolla \`alexa_skill/interaction_model.json\` e clicca **Build Model**.
3. Nella scheda **Endpoint**, seleziona **HTTPS** e inserisci l'URL pubblico del webhook (esposto via Tailscale Funnel oppure Cloudflare Tunnel verso Caddy):
   \`https://<tuo-dominio>/alexa/webhook\`
4. Copia lo **Skill ID** in \`ALEXA_SKILL_ID\` dentro \`.env\`. Da ora puoi dire:
   > *"Alexa, chiedi a Jarvis di accendere le luci del soggiorno e controllare la temperatura."*

## 5. Limiti Hardware Amazon Echo (Nota Architetturale)
- **Nessun accesso al flusso audio grezzo (raw PCM):** Amazon non permette a terze parti di intercettare lo stream microfonico continuo dai dispositivi Echo; il dispositivo invia il testo già trascritto da Alexa ASR solo al momento dell'invocazione della Skill.
- **Wake-word bloccata:** I dispositivi Echo supportano esclusivamente le wake-word preinstallate da Amazon (*Alexa, Echo, Ziggy, Computer*). Non è possibile sostituire la wake-word con *"Jarvis"* a livello firmware.
- **Alternativa wake-word nativa:** Per attivazione hands-free con wake-word personalizzata *"Jarvis"* e streaming audio locale, usa la **PWA su tablet/smartphone** oppure un satellite **ESP32-S3 / Raspberry Pi** con OpenWakeWord connesso al broker MQTT \`jarvis/nodes/+/audio\`.
`,
  },
];
