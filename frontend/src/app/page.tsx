"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

/* ============================================================
 * ClipVibe AI — Frontend v1.6.1 (Web + APK Android)
 * - Compatible con exportación estática (Next.js output: "export")
 * - Autenticación por token firmado HMAC (/api/login)
 * - URLs firmadas con expiración para clips, SRT y directos
 * ============================================================ */

const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL || "https://clipvibe-ai.onrender.com"
).replace(/\/$/, "");

function resolveUrl(path: string): string {
  if (!path) return "";
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

const TOKEN_KEY = "clipvibe_session_token";

function getStoredToken(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function setStoredToken(token: string) {
  if (typeof window === "undefined") return;
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

class AuthError extends Error {
  constructor() {
    super("auth-required");
  }
}

async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  const token = getStoredToken();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!headers.has("Content-Type") && init.body && typeof init.body === "string") {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(resolveUrl(path), { ...init, headers, cache: "no-store" });
  if (res.status === 401) {
    setStoredToken("");
    throw new AuthError();
  }
  return res;
}

async function apiJson<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, init);
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const j = await res.json();
      detail = j.detail || JSON.stringify(j);
    } catch {
      /* ignore */
    }
    throw new Error(`HTTP ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

/* ============================================================
 * Cola limitada de análisis viral en cliente (máx. 2 simultáneos)
 * ============================================================ */
const analysisQueue: { active: number; max: number; waiting: Array<() => void> } = {
  active: 0,
  max: 2,
  waiting: [],
};

async function runWithQueue<T>(task: () => Promise<T>): Promise<T> {
  if (analysisQueue.active >= analysisQueue.max) {
    await new Promise<void>((resolve) => analysisQueue.waiting.push(resolve));
  }
  analysisQueue.active += 1;
  try {
    return await task();
  } finally {
    analysisQueue.active -= 1;
    const next = analysisQueue.waiting.shift();
    if (next) next();
  }
}

/* ============================================================
 * Tipos
 * ============================================================ */
type AuthStatus = {
  auth_required: boolean;
  signed_urls?: boolean;
  signed_url_ttl_minutes?: number;
};

type AIStatus = {
  gemini?: boolean;
  groq?: boolean;
  local?: boolean;
  whisper_model?: string;
  whisper_device?: string;
  ffmpeg?: boolean;
  "yt-dlp"?: boolean;
  signed_urls?: boolean;
};

type Subtitle = { start: number; end: number; word: string };

type Clip = {
  filename: string;
  title: string;
  hook: string;
  reason: string;
  category: string;
  start: number;
  end: number;
  duration: number;
  srt_filename: string;
  download_url?: string;
  srt_url?: string;
  subtitles: Subtitle[];
};

type LiveSegment = {
  filename: string;
  title?: string;
  text?: string;
  size: number;
  duration: number;
  url?: string;
  download_url?: string;
  created_at: string;
};

type Job = {
  id: string;
  type: "clip" | "live";
  status: string;
  queue_position?: number;
  progress: number;
  message: string;
  error?: string | null;
  url?: string;
  category?: string;
  clips?: Clip[];
  engine?: string;
  language?: string;
  source_duration?: number;
  source_deleted?: boolean;
  created_at?: string;
  updated_at?: string;
  segment_seconds?: number;
  segments?: LiveSegment[];
};

type PlatformAnalysis = {
  score: number;
  hook: string;
  reason: string;
  hashtags: string[];
};

type Analysis = {
  engine: string;
  overall_score: number;
  hook_strength: number;
  retention: number;
  pacing: {
    words_per_second: number;
    label: string;
    score: number;
    avg_pause: number;
    max_pause: number;
    variation: number;
  };
  platforms: {
    tiktok: PlatformAnalysis;
    instagram: PlatformAnalysis;
    youtube: PlatformAnalysis;
    facebook: PlatformAnalysis;
  };
  duration: number;
  words: number;
  language: string | null;
  error?: string;
};

type AnalysisState =
  | { status: "loading" }
  | { status: "done"; data: Analysis }
  | { status: "error"; message: string };

type HistoryItem = {
  id: string;
  type: "clip" | "live";
  status: string;
  url?: string;
  message?: string;
  error?: string | null;
  progress?: number;
  created_at?: string;
  clips_count?: number;
};

type Account = {
  id: string;
  platform: "tiktok" | "facebook";
  name: string;
  handle: string;
  created_at: string;
};

type Tab = "generate" | "live" | "publish" | "history";

const CATEGORIES = [
  "General",
  "Podcast",
  "Noticias / Debate",
  "Educación / Tips",
  "Humor / Entretenimiento",
  "Negocios / Finanzas",
  "Deportes",
];

/* ============================================================
 * Utilidades de formato y copy social
 * ============================================================ */
function fmtSec(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

function normalizeHashtags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.trim().replace(/^#+/, "");
    if (!clean) continue;
    const tag = `#${clean}`;
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}

function buildSocialCaptions(titleOrText: string, analysis?: Analysis) {
  const clean = (titleOrText || "Momento destacado").replace(/\s+/g, " ").trim();
  const short = clean.length > 105 ? `${clean.slice(0, 102)}...` : clean;

  const tkTags = normalizeHashtags(
    analysis?.platforms?.tiktok?.hashtags?.length
      ? analysis.platforms.tiktok.hashtags
      : ["#viral", "#parati", "#fyp", "#tendencia", "#clips"]
  );
  const igTags = normalizeHashtags(
    analysis?.platforms?.instagram?.hashtags?.length
      ? analysis.platforms.instagram.hashtags
      : ["#reels", "#instagramreels", "#viral", "#tendencias"]
  );
  const fbTags = normalizeHashtags(
    analysis?.platforms?.facebook?.hashtags?.length
      ? analysis.platforms.facebook.hashtags
      : ["#reels", "#facebookreels", "#viral", "#video"]
  );

  return {
    tiktok: `🔥 ${short}\n\n¿Qué opinas de esto? 👇💬\n${tkTags.join(" ")}`,
    instagram: `✨ ${short}\n\nGuarda este reel y compártelo 📲🔥\n${igTags.join(" ")}`,
    facebook: `👀 Mira lo que pasó aquí: ${short}\n\nDéjanos tu comentario abajo 👇\n${fbTags.join(" ")}`,
    defaultDescription: `${short}\n\n¿Qué opinas de este momento? 👇💬`,
    defaultHashtags: normalizeHashtags([...tkTags, ...fbTags]).slice(0, 6),
  };
}

/* ============================================================
 * Pantalla de Login (cuando APP_PASSWORD está activo)
 * ============================================================ */
function LoginScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(resolveUrl("/api/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.detail || "Contraseña incorrecta.");
        return;
      }
      if (data.token) {
        setStoredToken(data.token);
      }
      setPassword("");
      onAuthenticated();
    } catch (err: any) {
      setError(err?.message || "No se pudo conectar con el servidor.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        background: "#070910",
      }}
    >
      <form
        onSubmit={submit}
        className="cv-card"
        style={{ width: "100%", maxWidth: 380, padding: 24, display: "flex", flexDirection: "column", gap: 14 }}
      >
        <div>
          <div style={{ fontSize: 18, fontWeight: 900, color: "#00F2FE" }}>ClipVibe AI · Acceso</div>
          <p style={{ fontSize: 12, color: "#94A3B8", marginTop: 4 }}>
            Introduce la contraseña configurada en el backend para iniciar una sesión firmada.
          </p>
        </div>
        <input
          type="password"
          autoFocus
          className="cv-input"
          placeholder="Contraseña de acceso"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && <div style={{ fontSize: 12, color: "#FF2A5F", fontWeight: 700 }}>⚠️ {error}</div>}
        <button type="submit" className="cv-btn cv-btn-primary" disabled={busy || !password.trim()}>
          {busy ? "Verificando…" : "Iniciar sesión"}
        </button>
      </form>
    </div>
  );
}

/* ============================================================
 * Barra de estado del servidor
 * ============================================================ */
function StatusBar({
  status,
  authRequired,
  onRefresh,
  onLogout,
}: {
  status: AIStatus | null;
  authRequired: boolean;
  onRefresh: () => void;
  onLogout: () => void;
}) {
  return (
    <header
      className="cv-card"
      style={{
        padding: "12px 16px",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 10,
            background: "linear-gradient(135deg, #00F2FE, #FF2A5F)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontWeight: 900,
            color: "#05070D",
            fontSize: 14,
          }}
        >
          CV
        </div>
        <div>
          <div style={{ fontSize: 16, fontWeight: 900, letterSpacing: "-0.02em", color: "#F8FAFC" }}>
            ClipVibe AI <span style={{ fontSize: 11, color: "#00F2FE", fontWeight: 700 }}>v1.6.1</span>
          </div>
          <div style={{ fontSize: 11, color: "#94A3B8" }}>
            Shorts Virales · Directos Adaptativos · Web &amp; APK
          </div>
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 11 }}>
        {status ? (
          <>
            <span className={`cv-badge ${status.gemini ? "cv-badge-ok" : "cv-badge-off"}`}>
              Gemini {status.gemini ? "OK" : "Off"}
            </span>
            <span className={`cv-badge ${status.groq ? "cv-badge-ok" : "cv-badge-off"}`}>
              Groq {status.groq ? "OK" : "Off"}
            </span>
            <span className={`cv-badge ${status.ffmpeg ? "cv-badge-cyan" : "cv-badge-err"}`}>
              FFmpeg
            </span>
            <span className="cv-badge cv-badge-cyan">
              Whisper ({status.whisper_model || "auto"})
            </span>
            {status.signed_urls && <span className="cv-badge cv-badge-amber">URLs Firmadas</span>}
          </>
        ) : (
          <span className="cv-badge cv-badge-off">Offline / Conectando…</span>
        )}

        <button type="button" className="cv-btn cv-btn-ghost" onClick={onRefresh} title="Actualizar estado">
          ↻
        </button>

        {authRequired && (
          <button type="button" className="cv-btn cv-btn-danger" onClick={onLogout}>
            Salir
          </button>
        )}
      </div>
    </header>
  );
}

/* ============================================================
 * Formulario de generación de clips
 * ============================================================ */
function GeneratorForm({
  onStart,
  busy,
}: {
  onStart: (payload: Record<string, any>) => void;
  busy: boolean;
}) {
  const [url, setUrl] = useState("");
  const [category, setCategory] = useState("General");
  const [minDur, setMinDur] = useState(20);
  const [maxDur, setMaxDur] = useState(60);
  const [style, setStyle] = useState("hormozi");
  const [position, setPosition] = useState("bottom");
  const [size, setSize] = useState(72);
  const [color, setColor] = useState("#FFFFFF");
  const [highlight, setHighlight] = useState("#00F2FE");
  const [vertical, setVertical] = useState("crop");
  const [language, setLanguage] = useState("es");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    const safeMin = Math.max(5, Math.min(Number(minDur) || 20, 180));
    const safeMax = Math.max(safeMin, Math.min(Number(maxDur) || 60, 300));
    setMinDur(safeMin);
    setMaxDur(safeMax);
    onStart({
      url: url.trim(),
      category,
      min_duration: safeMin,
      max_duration: safeMax,
      style,
      position,
      size: Number(size) || 72,
      color,
      highlight,
      bg: "#000000",
      bg_opacity: 0.55,
      vertical_mode: vertical,
      language,
    });
  };

  return (
    <form onSubmit={submit} className="cv-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
        <div style={{ gridColumn: "span 2" }}>
          <label style={{ display: "block", fontSize: 11, fontWeight: 700, color: "#94A3B8", marginBottom: 4 }}>
            Enlace de YouTube
          </label>
          <input
            type="url"
            required
            className="cv-input"
            placeholder="https://www.youtube.com/watch?v=..."
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 11, fontWeight: 700, color: "#94A3B8", marginBottom: 4 }}>
            Categoría
          </label>
          <select className="cv-input" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(135px, 1fr))", gap: 10 }}>
        <div>
          <label style={{ display: "block", fontSize: 11, color: "#94A3B8", marginBottom: 4 }}>Mín. seg</label>
          <input
            type="number"
            min={5}
            max={180}
            className="cv-input"
            value={minDur}
            onChange={(e) => setMinDur(Number(e.target.value))}
          />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 11, color: "#94A3B8", marginBottom: 4 }}>Máx. seg</label>
          <input
            type="number"
            min={10}
            max={300}
            className="cv-input"
            value={maxDur}
            onChange={(e) => setMaxDur(Number(e.target.value))}
          />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 11, color: "#94A3B8", marginBottom: 4 }}>Estilo subtítulo</label>
          <select className="cv-input" value={style} onChange={(e) => setStyle(e.target.value)}>
            <option value="hormozi">Hormozi (3 palabras)</option>
            <option value="wordcut">Palabra por palabra</option>
            <option value="karaoke">Karaoke</option>
            <option value="sweep">Barrido</option>
          </select>
        </div>
        <div>
          <label style={{ display: "block", fontSize: 11, color: "#94A3B8", marginBottom: 4 }}>Posición</label>
          <select className="cv-input" value={position} onChange={(e) => setPosition(e.target.value)}>
            <option value="bottom">Abajo</option>
            <option value="middle">Centro</option>
            <option value="top">Arriba</option>
          </select>
        </div>
        <div>
          <label style={{ display: "block", fontSize: 11, color: "#94A3B8", marginBottom: 4 }}>Encuadre 9:16</label>
          <select className="cv-input" value={vertical} onChange={(e) => setVertical(e.target.value)}>
            <option value="crop">Recorte centrado</option>
            <option value="smart">Smart (Rostro IA)</option>
            <option value="blur">Fondo desenfocado</option>
          </select>
        </div>
        <div>
          <label style={{ display: "block", fontSize: 11, color: "#94A3B8", marginBottom: 4 }}>Idioma audio</label>
          <select className="cv-input" value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="es">Español (forzado)</option>
            <option value="">Detección automática</option>
            <option value="en">Inglés</option>
            <option value="pt">Portugués</option>
          </select>
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "#94A3B8" }}>
          <span>Tamaño:</span>
          <input
            type="number"
            min={36}
            max={120}
            className="cv-input"
            style={{ width: 68 }}
            value={size}
            onChange={(e) => setSize(Number(e.target.value))}
          />
          <span>Resalte:</span>
          <input type="color" value={highlight} onChange={(e) => setHighlight(e.target.value)} />
          <span>Base:</span>
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </div>

        <button type="submit" className="cv-btn cv-btn-primary" disabled={busy || !url.trim()}>
          {busy ? "Procesando video…" : "🚀 Generar Clips Virales"}
        </button>
      </div>
    </form>
  );
}

/* ============================================================
 * Panel de progreso del trabajo
 * ============================================================ */
function ProgressPanel({ job }: { job: Job }) {
  const pct = Math.min(100, Math.max(0, job.progress || 0));
  return (
    <div className="cv-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontWeight: 800, color: "#00F2FE", textTransform: "uppercase" }}>{job.status}</span>
          {job.status === "queued" && (job.queue_position || 0) > 0 && (
            <span className="cv-badge cv-badge-amber">Cola #{job.queue_position}</span>
          )}
          <span style={{ color: "#CBD5E1" }}>{job.message}</span>
        </div>
        <span style={{ fontWeight: 800, color: "#00F2FE" }}>{pct}%</span>
      </div>

      <div style={{ width: "100%", height: 8, borderRadius: 99, background: "#060913", overflow: "hidden" }}>
        <div
          style={{
            width: `${pct}%`,
            height: "100%",
            background: "linear-gradient(90deg, #00F2FE, #3B82F6, #FF2A5F)",
            transition: "width 0.3s ease",
          }}
        />
      </div>

      {job.error && (
        <div style={{ fontSize: 12, color: "#FF2A5F", fontWeight: 700 }}>⚠️ {job.error}</div>
      )}
    </div>
  );
}

/* ============================================================
 * Tarjeta individual de Clip (9:16 + HUD Viral + Editor + Copy)
 * ============================================================ */
function ClipCard({
  jobId,
  clip,
  sourceDeleted,
  analysisState,
  onAnalysis,
  selected,
  onToggleSelect,
}: {
  jobId: string;
  clip: Clip;
  sourceDeleted?: boolean;
  analysisState?: AnalysisState;
  onAnalysis: (jobId: string, filename: string, force?: boolean) => void;
  selected: boolean;
  onToggleSelect: () => void;
}) {
  const [localClip, setLocalClip] = useState<Clip>(clip);
  const [subtitles, setSubtitles] = useState<Subtitle[]>(clip.subtitles || []);
  const [showEditor, setShowEditor] = useState(false);
  const [rerendering, setRerendering] = useState(false);
  const [renderError, setRenderError] = useState("");
  const [copiedId, setCopiedId] = useState("");

  useEffect(() => {
    setLocalClip(clip);
    setSubtitles(clip.subtitles || []);
  }, [clip]);

  useEffect(() => {
    if (!analysisState) {
      onAnalysis(jobId, clip.filename, false);
    }
  }, [analysisState, jobId, clip.filename, onAnalysis]);

  const videoSrc = resolveUrl(
    localClip.download_url || `/download/clip/${jobId}/${encodeURIComponent(localClip.filename)}`
  );
  const srtSrc = resolveUrl(
    localClip.srt_url || `/download/srt/${jobId}/${encodeURIComponent(localClip.srt_filename)}`
  );

  const analysisData = analysisState?.status === "done" ? analysisState.data : undefined;
  const captions = buildSocialCaptions(localClip.title || localClip.hook, analysisData);

  const copyText = (id: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(""), 2000);
  };

  const handleRerender = async () => {
    setRerendering(true);
    setRenderError("");
    try {
      const res = await apiJson<{ ok: boolean; download_url?: string; srt_url?: string }>(
        `/api/render/${jobId}/${encodeURIComponent(localClip.filename)}`,
        {
          method: "POST",
          body: JSON.stringify({ subtitles }),
        }
      );
      const bust = `t=${Date.now()}`;
      const nextDownload = res.download_url
        ? `${res.download_url}${res.download_url.includes("?") ? "&" : "?"}${bust}`
        : `${videoSrc}${videoSrc.includes("?") ? "&" : "?"}${bust}`;
      setLocalClip((prev) => ({
        ...prev,
        subtitles,
        download_url: nextDownload,
        srt_url: res.srt_url || prev.srt_url,
      }));
      setShowEditor(false);
    } catch (e: any) {
      setRenderError(e?.message || "No se pudo re-renderizar el clip.");
    } finally {
      setRerendering(false);
    }
  };

  return (
    <div
      className="cv-card"
      style={{
        padding: 16,
        display: "flex",
        flexWrap: "wrap",
        gap: 16,
        borderColor: selected ? "rgba(0, 242, 254, 0.55)" : undefined,
      }}
    >
      {/* Columna izquierda: Reproductor 9:16 y acciones */}
      <div style={{ width: 240, flexShrink: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        <video
          src={videoSrc}
          controls
          playsInline
          preload="metadata"
          style={{
            width: "100%",
            aspectRatio: "9 / 16",
            borderRadius: 12,
            background: "#000",
            objectFit: "contain",
            border: "1px solid rgba(255,255,255,0.1)",
          }}
        />

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          <a href={videoSrc} download={localClip.filename} className="cv-btn cv-btn-primary" style={{ textAlign: "center", textDecoration: "none" }}>
            ⬇ MP4
          </a>
          <a href={srtSrc} download={localClip.srt_filename} className="cv-btn cv-btn-ghost" style={{ textAlign: "center", textDecoration: "none" }}>
            ⬇ SRT
          </a>
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            onClick={onToggleSelect}
            className={`cv-btn ${selected ? "cv-btn-primary" : "cv-btn-ghost"}`}
            style={{ flex: 1 }}
          >
            {selected ? "✓ Seleccionado" : "+ Publicar"}
          </button>

          {!sourceDeleted && (
            <button
              type="button"
              className="cv-btn cv-btn-ghost"
              onClick={() => setShowEditor((v) => !v)}
            >
              ✎ Subtítulos
            </button>
          )}
        </div>
      </div>

      {/* Columna derecha: Metadatos, HUD Viral y Copy */}
      <div style={{ flex: 1, minWidth: 260, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 800, color: "#F8FAFC" }}>{localClip.title}</div>
            <div style={{ fontSize: 12, color: "#94A3B8", marginTop: 2 }}>
              {fmtSec(localClip.start)} → {fmtSec(localClip.end)} ({localClip.duration.toFixed(1)}s) · {localClip.category}
            </div>
            {localClip.reason && (
              <div style={{ fontSize: 11, color: "#CBD5E1", marginTop: 4 }}>{localClip.reason}</div>
            )}
          </div>

          <button
            type="button"
            className="cv-btn cv-btn-ghost"
            onClick={() => onAnalysis(jobId, localClip.filename, true)}
          >
            ↻ Re-analizar Viral
          </button>
        </div>

        {/* Editor de subtítulos */}
        {showEditor && !sourceDeleted && (
          <div style={{ padding: 12, borderRadius: 12, background: "#060913", border: "1px solid rgba(0,242,254,0.3)", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: "#00F2FE" }}>
              Editar palabras y volver a quemar subtítulos
            </div>
            <div style={{ maxHeight: 160, overflowY: "auto", display: "flex", flexWrap: "wrap", gap: 6 }}>
              {subtitles.map((w, idx) => (
                <input
                  key={idx}
                  className="cv-input"
                  style={{ width: 92, padding: "4px 8px", fontSize: 12 }}
                  value={w.word}
                  onChange={(e) => {
                    const next = [...subtitles];
                    next[idx] = { ...next[idx], word: e.target.value };
                    setSubtitles(next);
                  }}
                />
              ))}
            </div>
            {renderError && <div style={{ fontSize: 11, color: "#FF2A5F" }}>{renderError}</div>}
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="cv-btn cv-btn-primary"
                disabled={rerendering}
                onClick={handleRerender}
              >
                {rerendering ? "Renderizando…" : "💾 Aplicar cambios"}
              </button>
              <button type="button" className="cv-btn cv-btn-ghost" onClick={() => setShowEditor(false)}>
                Cancelar
              </button>
            </div>
          </div>
        )}

        {/* HUD Viral AI */}
        <div style={{ padding: 12, borderRadius: 12, background: "#060913", border: "1px solid rgba(255,255,255,0.08)" }}>
          {analysisState?.status === "loading" && (
            <div style={{ fontSize: 12, color: "#00F2FE" }}>Analizando potencial viral…</div>
          )}
          {analysisState?.status === "error" && (
            <div style={{ fontSize: 12, color: "#FF2A5F" }}>{analysisState.message}</div>
          )}
          {analysisData && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 12 }}>
                <span style={{ fontWeight: 900, color: "#00F2FE" }}>
                  Score Global: {analysisData.overall_score}/100
                </span>
                <span style={{ color: "#94A3B8" }}>
                  Gancho: <strong style={{ color: "#F8FAFC" }}>{analysisData.hook_strength}</strong>
                </span>
                <span style={{ color: "#94A3B8" }}>
                  Retención: <strong style={{ color: "#F8FAFC" }}>{analysisData.retention}</strong>
                </span>
                <span style={{ color: "#94A3B8" }}>
                  Ritmo: <strong style={{ color: "#F8FAFC" }}>{analysisData.pacing.label}</strong> (
                  {analysisData.pacing.words_per_second} pal/s)
                </span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8 }}>
                {(
                  [
                    ["tiktok", "TikTok", "#00F2FE"],
                    ["instagram", "Instagram", "#FF2A5F"],
                    ["youtube", "Shorts", "#FF3B30"],
                    ["facebook", "Facebook", "#60A5FA"],
                  ] as const
                ).map(([key, label, accent]) => {
                  const p = analysisData.platforms[key];
                  return (
                    <div
                      key={key}
                      style={{
                        padding: 8,
                        borderRadius: 8,
                        background: "#0D1324",
                        border: "1px solid rgba(255,255,255,0.06)",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, fontWeight: 800 }}>
                        <span style={{ color: accent }}>{label}</span>
                        <span>{p.score}%</span>
                      </div>
                      <div style={{ width: "100%", height: 5, borderRadius: 99, background: "#05070D", margin: "5px 0", overflow: "hidden" }}>
                        <div style={{ width: `${p.score}%`, height: "100%", background: accent }} />
                      </div>
                      <div style={{ fontSize: 10, color: "#94A3B8", lineHeight: 1.3 }}>{p.reason}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Descripciones + Hashtags listos para copiar */}
        <div style={{ padding: 12, borderRadius: 12, background: "#060913", border: "1px solid rgba(255,255,255,0.08)" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#94A3B8", marginBottom: 8 }}>
            Descripciones + Hashtags listos para compartir:
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: 8 }}>
            {[
              { id: `${localClip.filename}_tk`, net: "TikTok", color: "#00F2FE", text: captions.tiktok },
              { id: `${localClip.filename}_ig`, net: "Instagram", color: "#FF2A5F", text: captions.instagram },
              { id: `${localClip.filename}_fb`, net: "Facebook", color: "#60A5FA", text: captions.facebook },
            ].map((it) => (
              <div
                key={it.id}
                style={{
                  padding: 8,
                  borderRadius: 8,
                  background: "#0D1324",
                  border: "1px solid rgba(255,255,255,0.07)",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <div>
                  <div style={{ fontSize: 11, fontWeight: 800, color: it.color, marginBottom: 4 }}>{it.net}</div>
                  <div style={{ fontSize: 10, color: "#CBD5E1", whiteSpace: "pre-line", lineHeight: 1.35 }}>
                    {it.text}
                  </div>
                </div>
                <button
                  type="button"
                  className="cv-btn cv-btn-ghost"
                  style={{ width: "100%", fontSize: 10 }}
                  onClick={() => copyText(it.id, it.text)}
                >
                  {copiedId === it.id ? "✓ Copiado" : `Copiar ${it.net}`}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================
 * Módulo de Directos (conserva fragmentos al detener + sin polling infinito)
 * ============================================================ */
function LiveModule({
  initialJob,
  onAuthError,
}: {
  initialJob?: Job | null;
  onAuthError: () => void;
}) {
  const [url, setUrl] = useState(initialJob?.url || "");
  const [jobId, setJobId] = useState<string | null>(initialJob?.id || null);
  const [job, setJob] = useState<Job | null>(initialJob || null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [liveAnalyses, setLiveAnalyses] = useState<Record<string, AnalysisState>>({});
  const [copiedId, setCopiedId] = useState("");
  const requestedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (initialJob) {
      setJobId(initialJob.id);
      setJob(initialJob);
      if (initialJob.url) setUrl(initialJob.url);
    }
  }, [initialJob]);

  const isLiveActive = !!jobId && ["starting", "running"].includes(job?.status || "starting");

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setStarting(true);
    setError("");
    setJob(null);
    requestedRef.current.clear();
    try {
      const res = await apiJson<{ job_id: string }>("/api/live/start", {
        method: "POST",
        body: JSON.stringify({ url: url.trim() }),
      });
      setJobId(res.job_id);
      setJob({
        id: res.job_id,
        type: "live",
        status: "starting",
        progress: 0,
        message: "Conectando con la transmisión en vivo…",
        segments: [],
      });
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError();
      else setError(e?.message || "No se pudo iniciar la captura en directo.");
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    if (!jobId) return;
    try {
      await apiJson(`/api/live/stop/${jobId}`, { method: "POST" });
      const finalJob = await apiJson<Job>(`/api/live/status/${jobId}`);
      setJob(finalJob);
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError();
      else setJob((prev) => (prev ? { ...prev, status: "stopped", message: "Directo detenido." } : null));
    }
  };

  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    const tick = async () => {
      try {
        const j = await apiJson<Job>(`/api/live/status/${jobId}`);
        if (cancelled) return;
        setJob(j);

        if (Array.isArray(j.segments)) {
          for (const seg of j.segments) {
            const key = `${jobId}:${seg.filename}`;
            if (!requestedRef.current.has(key)) {
              requestedRef.current.add(key);
              setLiveAnalyses((prev) => ({ ...prev, [key]: { status: "loading" } }));
              runWithQueue(() =>
                apiJson<Analysis>(`/api/live/analyze/${jobId}/${encodeURIComponent(seg.filename)}`)
              )
                .then((data) => {
                  if (!cancelled) {
                    setLiveAnalyses((prev) => ({ ...prev, [key]: { status: "done", data } }));
                  }
                })
                .catch((err) => {
                  if (!cancelled) {
                    setLiveAnalyses((prev) => ({
                      ...prev,
                      [key]: { status: "error", message: err?.message || "Error analizando fragmento" },
                    }));
                  }
                });
            }
          }
        }

        if (["done", "error", "stopped", "interrupted"].includes(j.status) && timer) {
          clearInterval(timer);
          timer = null;
        }
      } catch (e) {
        if (e instanceof AuthError) {
          if (timer) clearInterval(timer);
          onAuthError();
        }
      }
    };

    tick();
    timer = setInterval(tick, 3000);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [jobId, onAuthError]);

  const copyText = (id: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(""), 2000);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <form onSubmit={start} className="cv-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 800, color: "#F8FAFC" }}>
              Captura de directos (adaptativo al contenido)
            </div>
            <div style={{ fontSize: 12, color: "#94A3B8" }}>
              Detecta pausas naturales de voz (18–85 s) y conserva los clips capturados al detener.
            </div>
          </div>
          {job && <span className="cv-badge cv-badge-cyan">{job.status}</span>}
        </div>

        <input
          type="url"
          required
          className="cv-input"
          placeholder="https://www.youtube.com/watch?v=..."
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />

        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="submit"
            className="cv-btn cv-btn-primary"
            style={{ flex: 1 }}
            disabled={starting || isLiveActive || !url.trim()}
          >
            {starting ? "Iniciando…" : "● Iniciar captura"}
          </button>
          <button
            type="button"
            className="cv-btn cv-btn-danger"
            style={{ flex: 1 }}
            onClick={stop}
            disabled={!isLiveActive}
          >
            ■ Detener
          </button>
        </div>

        {error && <div style={{ fontSize: 12, color: "#FF2A5F", fontWeight: 700 }}>⚠️ {error}</div>}
        {job?.message && <div style={{ fontSize: 12, color: "#CBD5E1" }}>{job.message}</div>}
      </form>

      {job?.segments && job.segments.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
          {job.segments.map((seg, idx) => {
            const key = `${jobId}:${seg.filename}`;
            const aState = liveAnalyses[key];
            const aData = aState?.status === "done" ? aState.data : undefined;
            const mediaUrl = resolveUrl(seg.url || "");
            const dlUrl = resolveUrl(seg.download_url || seg.url || "");
            const captions = buildSocialCaptions(seg.title || seg.text || `Clip en vivo #${idx + 1}`, aData);

            return (
              <div key={seg.filename} className="cv-card" style={{ padding: 12, display: "flex", gap: 12 }}>
                <div style={{ width: 155, flexShrink: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                  <video
                    src={mediaUrl}
                    controls
                    playsInline
                    preload="metadata"
                    style={{
                      width: "100%",
                      aspectRatio: "9 / 16",
                      borderRadius: 10,
                      background: "#000",
                      objectFit: "contain",
                    }}
                  />
                  <a
                    href={dlUrl}
                    download={seg.filename}
                    className="cv-btn cv-btn-primary"
                    style={{ textAlign: "center", textDecoration: "none", fontSize: 11 }}
                  >
                    ⬇ Descargar
                  </a>
                </div>

                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: "#F8FAFC" }}>
                    Clip #{idx + 1} · {seg.duration ? fmtSec(seg.duration) : "Adaptativo"}
                  </div>
                  <div style={{ fontSize: 11, color: "#94A3B8" }}>{seg.title || seg.filename}</div>

                  {aData && (
                    <div style={{ padding: 6, borderRadius: 8, background: "#060913", fontSize: 11, display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <span style={{ color: "#00F2FE", fontWeight: 800 }}>Viral: {aData.overall_score}/100</span>
                      <span>TK: {aData.platforms.tiktok.score}</span>
                      <span>IG: {aData.platforms.instagram.score}</span>
                      <span>FB: {aData.platforms.facebook.score}</span>
                    </div>
                  )}

                  <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
                    {[
                      { id: `${key}_tk`, net: "TikTok", text: captions.tiktok },
                      { id: `${key}_ig`, net: "Instagram", text: captions.instagram },
                      { id: `${key}_fb`, net: "Facebook", text: captions.facebook },
                    ].map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className="cv-btn cv-btn-ghost"
                        style={{ justifyContent: "space-between", display: "flex", fontSize: 11 }}
                        onClick={() => copyText(c.id, c.text)}
                      >
                        <span>Copy {c.net} + Hashtags</span>
                        <span style={{ color: "#00F2FE" }}>{copiedId === c.id ? "✓ Copiado" : "Copiar"}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ============================================================
 * Centro de Publicaciones (con descripciones y hashtags precargados)
 * ============================================================ */
function PublicationsCenter({
  selectedClips,
  jobId,
  accounts,
  analyses,
  onAccountsChanged,
}: {
  selectedClips: Clip[];
  jobId: string | null;
  accounts: Account[];
  analyses?: Record<string, AnalysisState>;
  onAccountsChanged: () => void;
}) {
  const [platform, setPlatform] = useState<"tiktok" | "facebook">("tiktok");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedFn, setCopiedFn] = useState("");
  const [tagInputs, setTagInputs] = useState<Record<string, string>>({});
  const [meta, setMeta] = useState<
    Record<string, { accountId: string; description: string; hashtags: string[] }>
  >({});

  // Precargar descripciones y hashtags sugeridos al seleccionar clips
  useEffect(() => {
    setMeta((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const clip of selectedClips) {
        if (!next[clip.filename]) {
          const aState = analyses?.[clip.filename];
          const aData = aState?.status === "done" ? aState.data : undefined;
          const cap = buildSocialCaptions(clip.title || clip.hook, aData);
          next[clip.filename] = {
            accountId: accounts[0]?.id || "",
            description: cap.defaultDescription,
            hashtags: cap.defaultHashtags,
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [selectedClips, accounts, analyses]);

  const metaFor = (fn: string) =>
    meta[fn] || {
      accountId: accounts[0]?.id || "",
      description: "",
      hashtags: ["#viral", "#fyp"],
    };

  const updateMeta = (
    fn: string,
    patch: Partial<{ accountId: string; description: string; hashtags: string[] }>
  ) => {
    setMeta((m) => ({ ...m, [fn]: { ...metaFor(fn), ...patch } }));
  };

  const addAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await apiJson("/api/accounts", {
        method: "POST",
        body: JSON.stringify({ platform, name: name.trim(), handle: handle.trim() }),
      });
      setName("");
      setHandle("");
      onAccountsChanged();
    } finally {
      setBusy(false);
    }
  };

  const removeAccount = async (id: string) => {
    await apiJson(`/api/accounts/${id}`, { method: "DELETE" });
    onAccountsChanged();
  };

  const buildPackageText = (clip: Clip) => {
    const m = metaFor(clip.filename);
    const acc = accounts.find((a) => a.id === m.accountId);
    const header = acc ? `Cuenta: ${acc.platform.toUpperCase()} · ${acc.name} ${acc.handle}\n` : "";
    const tags = m.hashtags.join(" ");
    return `${header}${m.description.trim()}\n\n${tags}`.trim();
  };

  const copyPackage = async (clip: Clip) => {
    const text = buildPackageText(clip);
    await navigator.clipboard?.writeText(text);
    setCopiedFn(clip.filename);
    setTimeout(() => setCopiedFn(""), 2000);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Cuentas vinculadas */}
      <div className="cv-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 14, fontWeight: 800, color: "#F8FAFC" }}>Cuentas de publicación</div>
        <form onSubmit={addAccount} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <select
            className="cv-input"
            style={{ width: 130 }}
            value={platform}
            onChange={(e) => setPlatform(e.target.value as "tiktok" | "facebook")}
          >
            <option value="tiktok">TikTok</option>
            <option value="facebook">Facebook</option>
          </select>
          <input
            className="cv-input"
            style={{ flex: 1, minWidth: 160 }}
            placeholder="Nombre del canal o página"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="cv-input"
            style={{ width: 160 }}
            placeholder="@usuario"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
          />
          <button type="submit" className="cv-btn cv-btn-primary" disabled={busy || !name.trim()}>
            + Agregar
          </button>
        </form>

        {accounts.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {accounts.map((a) => (
              <div
                key={a.id}
                style={{
                  padding: "6px 10px",
                  borderRadius: 8,
                  background: "#060913",
                  border: "1px solid rgba(255,255,255,0.1)",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <span style={{ color: "#00F2FE", fontWeight: 800, textTransform: "uppercase" }}>
                  {a.platform}
                </span>
                <span>{a.name}</span>
                {a.handle && <span style={{ color: "#94A3B8" }}>{a.handle}</span>}
                <button
                  type="button"
                  onClick={() => removeAccount(a.id)}
                  style={{ background: "none", border: "none", color: "#FF2A5F", cursor: "pointer", fontWeight: 800 }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Paquetes de clips seleccionados */}
      <div className="cv-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 800, color: "#F8FAFC" }}>
          Clips listos para publicar ({selectedClips.length})
        </div>

        {selectedClips.length === 0 ? (
          <p style={{ fontSize: 12, color: "#94A3B8" }}>
            Marca <strong>+ Publicar</strong> en uno o varios clips generados para preparar aquí su descripción y hashtags.
          </p>
        ) : (
          selectedClips.map((clip) => {
            const m = metaFor(clip.filename);
            const tagInput = tagInputs[clip.filename] || "";
            const dlUrl = resolveUrl(
              clip.download_url ||
                (jobId ? `/download/clip/${jobId}/${encodeURIComponent(clip.filename)}` : "")
            );

            const addTag = () => {
              const clean = tagInput.trim().replace(/^#+/, "");
              if (!clean) return;
              updateMeta(clip.filename, {
                hashtags: normalizeHashtags([...m.hashtags, `#${clean}`]),
              });
              setTagInputs((prev) => ({ ...prev, [clip.filename]: "" }));
            };

            return (
              <div
                key={clip.filename}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  background: "#060913",
                  border: "1px solid rgba(255,255,255,0.08)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: "#F8FAFC" }}>{clip.title}</div>
                  {accounts.length > 0 && (
                    <select
                      className="cv-input"
                      style={{ width: 210 }}
                      value={m.accountId}
                      onChange={(e) => updateMeta(clip.filename, { accountId: e.target.value })}
                    >
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.platform.toUpperCase()} · {a.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <textarea
                  rows={3}
                  className="cv-input"
                  value={m.description}
                  onChange={(e) => updateMeta(clip.filename, { description: e.target.value })}
                  placeholder="Descripción del video…"
                />

                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  {m.hashtags.map((tag) => (
                    <span
                      key={tag}
                      style={{
                        padding: "3px 8px",
                        borderRadius: 99,
                        background: "rgba(0,242,254,0.12)",
                        color: "#00F2FE",
                        fontSize: 11,
                        fontWeight: 700,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                      }}
                    >
                      {tag}
                      <button
                        type="button"
                        onClick={() =>
                          updateMeta(clip.filename, {
                            hashtags: m.hashtags.filter((t) => t !== tag),
                          })
                        }
                        style={{ background: "none", border: "none", color: "#94A3B8", cursor: "pointer" }}
                      >
                        ×
                      </button>
                    </span>
                  ))}

                  <input
                    className="cv-input"
                    style={{ width: 130, padding: "4px 8px", fontSize: 11 }}
                    placeholder="#hashtag"
                    value={tagInput}
                    onChange={(e) =>
                      setTagInputs((prev) => ({ ...prev, [clip.filename]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addTag();
                      }
                    }}
                  />
                  <button type="button" className="cv-btn cv-btn-ghost" onClick={addTag}>
                    + Tag
                  </button>
                </div>

                <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    className="cv-btn cv-btn-primary"
                    onClick={() => copyPackage(clip)}
                  >
                    {copiedFn === clip.filename ? "✓ Paquete copiado" : "📋 Copiar copy + hashtags"}
                  </button>
                  {dlUrl && (
                    <a
                      href={dlUrl}
                      download={clip.filename}
                      className="cv-btn cv-btn-ghost"
                      style={{ textDecoration: "none" }}
                    >
                      ⬇ Descargar MP4
                    </a>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ============================================================
 * Historial de proyectos
 * ============================================================ */
function HistorySection({
  items,
  onReopen,
  onDelete,
}: {
  items: HistoryItem[];
  onReopen: (item: HistoryItem) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="cv-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 14, fontWeight: 800, color: "#F8FAFC" }}>Historial reciente</div>
      {items.length === 0 ? (
        <p style={{ fontSize: 12, color: "#94A3B8" }}>No hay proyectos guardados todavía.</p>
      ) : (
        items.map((item) => (
          <div
            key={item.id}
            style={{
              padding: 12,
              borderRadius: 10,
              background: "#060913",
              border: "1px solid rgba(255,255,255,0.08)",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ minWidth: 200, flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                <span className="cv-badge cv-badge-cyan">{item.type}</span>
                <span style={{ fontWeight: 700 }}>{item.status}</span>
                <span style={{ color: "#64748B", fontFamily: "monospace" }}>{item.id}</span>
              </div>
              <div style={{ fontSize: 11, color: "#94A3B8", marginTop: 4 }}>
                {item.url || item.message}
              </div>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="cv-btn cv-btn-primary" onClick={() => onReopen(item)}>
                Abrir
              </button>
              <button type="button" className="cv-btn cv-btn-danger" onClick={() => onDelete(item.id)}>
                Eliminar
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}

/* ============================================================
 * Página principal
 * ============================================================ */
export default function Page() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authed, setAuthed] = useState(false);
  const [aiStatus, setAiStatus] = useState<AIStatus | null>(null);

  const [tab, setTab] = useState<Tab>("generate");
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [currentJob, setCurrentJob] = useState<Job | null>(null);
  const [liveReopenedJob, setLiveReopenedJob] = useState<Job | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [clips, setClips] = useState<Clip[]>([]);
  const [analysisMap, setAnalysisMap] = useState<Record<string, AnalysisState>>({});
  const [selectedFilenames, setSelectedFilenames] = useState<Set<string>>(new Set());
  const [accounts, setAccounts] = useState<Account[]>([]);

  const [filterText, setFilterText] = useState("");
  const [filterCategory, setFilterCategory] = useState("");
  const [minScore, setMinScore] = useState(0);
  const [sortBy, setSortBy] = useState<"recent" | "score">("recent");

  const handleAuthError = useCallback(() => {
    setStoredToken("");
    setAuthStatus((prev) => ({
      auth_required: true,
      signed_urls: prev?.signed_urls ?? true,
      signed_url_ttl_minutes: prev?.signed_url_ttl_minutes ?? 60,
    }));
    setAuthed(false);
  }, []);

  const bootstrapAuth = useCallback(async () => {
    try {
      const res = await fetch(resolveUrl("/api/auth/status"), { cache: "no-store" });
      if (res.ok) {
        const info = (await res.json()) as AuthStatus;
        setAuthStatus(info);
        if (info.auth_required) {
          const tok = getStoredToken();
          if (!tok) {
            setAuthed(false);
            return;
          }
          await apiJson("/api/history");
          setAuthed(true);
        } else {
          setAuthed(true);
        }
      } else {
        setAuthed(true);
      }
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
      else setAuthed(true);
    }
  }, [handleAuthError]);

  useEffect(() => {
    bootstrapAuth();
  }, [bootstrapAuth]);

  const loadAiStatus = useCallback(async () => {
    try {
      const res = await apiJson<AIStatus>("/api/ai-status");
      setAiStatus(res);
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
    }
  }, [handleAuthError]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiJson<HistoryItem[]>("/api/history");
      setHistory(res);
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
    }
  }, [handleAuthError]);

  const loadAccounts = useCallback(async () => {
    try {
      const res = await apiJson<Account[]>("/api/accounts");
      setAccounts(res);
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
    }
  }, [handleAuthError]);

  useEffect(() => {
    if (!authed) return;
    loadAiStatus();
    loadHistory();
    loadAccounts();
  }, [authed, loadAiStatus, loadHistory, loadAccounts]);

  /* --- Polling de progreso del job actual --- */
  useEffect(() => {
    if (!currentJob?.id) return;
    const active = [
      "pending",
      "queued",
      "downloading",
      "transcribing",
      "analyzing",
      "rendering",
      "starting",
    ].includes(currentJob.status);
    if (!active) return;

    let cancelled = false;
    const tick = async () => {
      try {
        const j = await apiJson<Job>(`/api/progress/${currentJob.id}`);
        if (cancelled) return;
        setCurrentJob(j);
        if (j.clips && j.clips.length > 0) {
          setClips(j.clips);
        }
        if (j.status === "done" || j.status === "error") {
          setGenBusy(false);
          loadHistory();
        }
      } catch (e) {
        if (e instanceof AuthError) handleAuthError();
      }
    };

    const int = setInterval(tick, 1600);
    return () => {
      cancelled = true;
      clearInterval(int);
    };
  }, [currentJob?.id, currentJob?.status, loadHistory, handleAuthError]);

  const startGeneration = useCallback(
    async (payload: Record<string, any>) => {
      setGenBusy(true);
      setGenError(null);
      setClips([]);
      setSelectedFilenames(new Set());
      setAnalysisMap({});
      try {
        const res = await apiJson<{ job_id: string }>("/api/generate", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setCurrentJob({
          id: res.job_id,
          type: "clip",
          status: "pending",
          progress: 0,
          message: "En cola…",
        } as Job);
        loadHistory();
      } catch (e: any) {
        if (e instanceof AuthError) {
          handleAuthError();
        } else {
          setGenBusy(false);
          setGenError(e?.message || "No se pudo iniciar la generación.");
        }
      }
    },
    [handleAuthError, loadHistory]
  );

  const onAnalysis = useCallback(
    async (jobId: string, filename: string, force = false) => {
      setAnalysisMap((prev) => ({ ...prev, [filename]: { status: "loading" } }));
      try {
        const data = await runWithQueue(() =>
          force
            ? apiJson<Analysis>(`/api/analyze/${jobId}/${encodeURIComponent(filename)}`, {
                method: "POST",
                body: JSON.stringify({ force: true }),
              })
            : apiJson<Analysis>(`/api/analyze/${jobId}/${encodeURIComponent(filename)}`)
        );
        setAnalysisMap((prev) => ({ ...prev, [filename]: { status: "done", data } }));
      } catch (e: any) {
        if (e instanceof AuthError) {
          handleAuthError();
          return;
        }
        setAnalysisMap((prev) => ({
          ...prev,
          [filename]: { status: "error", message: e?.message || "Error analizando clip" },
        }));
      }
    },
    [handleAuthError]
  );

  const toggleSelect = (filename: string) => {
    setSelectedFilenames((prev) => {
      const next = new Set(prev);
      if (next.has(filename)) next.delete(filename);
      else next.add(filename);
      return next;
    });
  };

  const reopenJob = async (item: HistoryItem) => {
    try {
      if (item.type === "live") {
        const j = await apiJson<Job>(`/api/live/status/${item.id}`);
        setLiveReopenedJob(j);
        setTab("live");
      } else {
        const j = await apiJson<Job>(`/api/progress/${item.id}`);
        setCurrentJob(j);
        setClips(j.clips || []);
        setAnalysisMap({});
        setSelectedFilenames(new Set());
        setTab("generate");
      }
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
    }
  };

  const deleteJob = async (id: string) => {
    try {
      await apiJson(`/api/history/${id}`, { method: "DELETE" });
      setHistory((prev) => prev.filter((x) => x.id !== id));
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
    }
  };

  const filteredClips = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list = clips.filter((c) => {
      if (q && !`${c.title} ${c.hook} ${c.reason}`.toLowerCase().includes(q)) return false;
      if (filterCategory && c.category !== filterCategory) return false;
      const a = analysisMap[c.filename];
      const sc = a?.status === "done" ? a.data.overall_score : 100;
      if (minScore > 0 && sc < minScore) return false;
      return true;
    });
    if (sortBy === "score") {
      return [...list].sort((a, b) => {
        const sa = analysisMap[a.filename]?.status === "done" ? (analysisMap[a.filename] as any).data.overall_score : 0;
        const sb = analysisMap[b.filename]?.status === "done" ? (analysisMap[b.filename] as any).data.overall_score : 0;
        return sb - sa;
      });
    }
    return list;
  }, [clips, filterText, filterCategory, minScore, sortBy, analysisMap]);

  const selectedClips = useMemo(
    () => clips.filter((c) => selectedFilenames.has(c.filename)),
    [clips, selectedFilenames]
  );

  if (authStatus?.auth_required && !authed) {
    return (
      <>
        <GlobalStyles />
        <LoginScreen onAuthenticated={bootstrapAuth} />
      </>
    );
  }

  return (
    <div style={{ minHeight: "100vh", background: "#070910", color: "#F1F5F9" }}>
      <GlobalStyles />
      <div
        style={{
          maxWidth: 1080,
          margin: "0 auto",
          padding: "16px 14px 40px",
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        <StatusBar
          status={aiStatus}
          authRequired={Boolean(authStatus?.auth_required)}
          onRefresh={loadAiStatus}
          onLogout={handleAuthError}
        />

        {/* Navegación */}
        <nav style={{ display: "flex", gap: 8, overflowX: "auto" }}>
          {(
            [
              ["generate", "🎬 Generar"],
              ["live", "🎥 Directos"],
              ["publish", `📤 Publicar${selectedClips.length ? ` (${selectedClips.length})` : ""}`],
              ["history", "🕘 Historial"],
            ] as Array<[Tab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`cv-btn ${tab === key ? "cv-btn-primary" : "cv-btn-ghost"}`}
              style={{ whiteSpace: "nowrap" }}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === "generate" && (
          <>
            <GeneratorForm onStart={startGeneration} busy={genBusy} />

            {genError && (
              <div className="cv-card" style={{ padding: 12, color: "#FF2A5F", fontSize: 12, fontWeight: 700 }}>
                ⚠️ {genError}
              </div>
            )}

            {currentJob && <ProgressPanel job={currentJob} />}

            {clips.length > 0 && (
              <div className="cv-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 800 }}>Filtros</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8 }}>
                  <input
                    className="cv-input"
                    placeholder="Buscar…"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                  />
                  <select
                    className="cv-input"
                    value={filterCategory}
                    onChange={(e) => setFilterCategory(e.target.value)}
                  >
                    <option value="">Categoría: todas</option>
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    className="cv-input"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as "recent" | "score")}
                  >
                    <option value="recent">Orden: recientes</option>
                    <option value="score">Orden: score viral</option>
                  </select>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <label style={{ fontSize: 11, color: "#94A3B8", whiteSpace: "nowrap" }}>Score mín</label>
                    <input
                      className="cv-input"
                      type="number"
                      min={0}
                      max={100}
                      value={minScore}
                      onChange={(e) => setMinScore(Number(e.target.value) || 0)}
                    />
                  </div>
                </div>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {currentJob &&
                filteredClips.map((c) => (
                  <ClipCard
                    key={c.filename}
                    jobId={currentJob.id}
                    clip={c}
                    sourceDeleted={currentJob.source_deleted}
                    analysisState={analysisMap[c.filename]}
                    onAnalysis={onAnalysis}
                    selected={selectedFilenames.has(c.filename)}
                    onToggleSelect={() => toggleSelect(c.filename)}
                  />
                ))}
              {clips.length > 0 && filteredClips.length === 0 && (
                <p style={{ fontSize: 13, color: "#94A3B8" }}>Ningún clip coincide con los filtros.</p>
              )}
            </div>
          </>
        )}

        {tab === "live" && (
          <LiveModule initialJob={liveReopenedJob} onAuthError={handleAuthError} />
        )}

        {tab === "publish" && (
          <PublicationsCenter
            selectedClips={selectedClips}
            jobId={currentJob?.id || null}
            accounts={accounts}
            analyses={analysisMap}
            onAccountsChanged={loadAccounts}
          />
        )}

        {tab === "history" && (
          <HistorySection items={history} onReopen={reopenJob} onDelete={deleteJob} />
        )}

        <footer style={{ textAlign: "center", fontSize: 11, color: "#475569", paddingTop: 18 }}>
          ClipVibe AI · Web &amp; APK · Sesión Firmada
        </footer>
      </div>
    </div>
  );
}

/* ============================================================
 * Estilos globales autocontenidos (.cv-*)
 * ============================================================ */
function GlobalStyles() {
  return (
    <style jsx global>{`
      .cv-card {
        background: #0d1324;
        border: 1px solid rgba(255, 255, 255, 0.09);
        border-radius: 14px;
      }
      .cv-input {
        width: 100%;
        padding: 8px 11px;
        border-radius: 10px;
        background: #060913;
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: #f8fafc;
        font-size: 13px;
        outline: none;
        box-sizing: border-box;
      }
      .cv-input:focus {
        border-color: #00f2fe;
      }
      .cv-btn {
        padding: 8px 13px;
        border-radius: 10px;
        font-size: 12px;
        font-weight: 800;
        border: 1px solid transparent;
        cursor: pointer;
        transition: opacity 0.15s ease, background 0.15s ease;
      }
      .cv-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .cv-btn-primary {
        background: linear-gradient(90deg, #00f2fe, #3b82f6);
        color: #05070d;
      }
      .cv-btn-ghost {
        background: rgba(255, 255, 255, 0.07);
        color: #e2e8f0;
        border-color: rgba(255, 255, 255, 0.1);
      }
      .cv-btn-ghost:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.14);
      }
      .cv-btn-danger {
        background: rgba(255, 42, 95, 0.16);
        color: #ff2a5f;
        border-color: rgba(255, 42, 95, 0.35);
      }
      .cv-badge {
        padding: 3px 8px;
        border-radius: 999px;
        font-weight: 700;
      }
      .cv-badge-ok {
        background: rgba(16, 185, 129, 0.15);
        color: #34d399;
      }
      .cv-badge-cyan {
        background: rgba(0, 242, 254, 0.14);
        color: #00f2fe;
      }
      .cv-badge-amber {
        background: rgba(245, 158, 11, 0.16);
        color: #fbbf24;
      }
      .cv-badge-err {
        background: rgba(255, 42, 95, 0.16);
        color: #ff2a5f;
      }
      .cv-badge-off {
        background: rgba(148, 163, 184, 0.12);
        color: #94a3b8;
      }
    `}</style>
  );
}
