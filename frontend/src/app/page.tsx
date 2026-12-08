"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

/* ============================================================
 * ClipVibe AI — Frontend principal (v1.5.0 — Cloud)
 * - Rutas relativas al API_BASE (Railway) via NEXT_PUBLIC_API_URL
 * - Sin proxy de Next.js (GitHub Pages + Capacitor)
 * - Login con token Bearer HMAC
 * - URLs firmadas con expiración para video/SRT/directos
 * - Cola limitada de análisis viral (máx 2 concurrentes)
 * - HUD viral con barras LED segmentadas
 * ============================================================ */

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/+$/, "");

/** Antepone API_BASE a cualquier path relativo. Idempotente para URLs absolutas. */
function resolveApiUrl(path: string): string {
  if (!path) return path;
  if (/^https?:\/\//i.test(path) || path.startsWith("data:") || path.startsWith("blob:")) {
    return path;
  }
  const clean = path.startsWith("/") ? path : `/${path}`;
  return API_BASE ? `${API_BASE}${clean}` : clean;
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
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (!headers.has("Content-Type") && init.body && typeof init.body === "string") {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(resolveApiUrl(path), {
    ...init,
    headers,
    cache: "no-store",
    mode: "cors",
  });
  if (res.status === 401) throw new AuthError();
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
 * Cola limitada de análisis viral (máx 2 concurrentes)
 * ============================================================ */
const analysisQueue: {
  active: number;
  max: number;
  waiting: Array<() => void>;
} = { active: 0, max: 2, waiting: [] };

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
  transcribe_engine?: string;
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

type AIStatus = {
  gemini: boolean;
  gemini_model?: string;
  groq: boolean;
  groq_whisper_model?: string;
  local: boolean;
  whisper_model: string;
  whisper_device: string;
  ffmpeg: boolean;
  "yt-dlp": boolean;
  deno: boolean;
  cookies: boolean;
  cookies_b64?: boolean;
  proxy?: boolean;
  nvenc: boolean;
  live_adaptive?: boolean;
  signed_urls?: boolean;
  auth_required?: boolean;
};

type AuthStatus = {
  auth_required: boolean;
  signed_urls: boolean;
  signed_url_ttl_minutes: number;
};

type Account = {
  id: string;
  platform: "tiktok" | "facebook";
  name: string;
  handle: string;
  created_at: string;
};

type HistoryItem = {
  id: string;
  type: "clip" | "live";
  status: string;
  url?: string;
  message?: string;
  error?: string | null;
  progress?: number;
  created_at?: string;
  updated_at?: string;
  clips_count?: number;
};

/* ============================================================
 * Utilidades UI
 * ============================================================ */
function classNames(...xs: Array<string | false | null | undefined>): string {
  return xs.filter(Boolean).join(" ");
}

function fmtBytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${u[i]}`;
}

function fmtDuration(sec: number): string {
  if (!sec || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function scoreColor(score: number): string {
  if (score >= 70) return "on-high";
  if (score >= 40) return "on-mid";
  return "on-low";
}

function buildSocialCaptions(titleOrText: string, analysis?: Analysis) {
  const clean = (titleOrText || "Momento destacado").replace(/\s+/g, " ").trim();
  const short = clean.length > 105 ? clean.slice(0, 102) + "..." : clean;
  const tkTags =
    analysis?.platforms?.tiktok?.hashtags?.join(" ") || "#viral #parati #fyp";
  const igTags =
    analysis?.platforms?.instagram?.hashtags?.join(" ") ||
    "#reels #instagramreels #viral";
  const fbTags =
    analysis?.platforms?.facebook?.hashtags?.join(" ") ||
    "#reels #facebookreels #viral";
  return {
    tiktok: `🔥 ${short}\n\n¿Qué opinas? 👇💬\n${tkTags}`,
    instagram: `✨ ${short}\n\nGuarda y comparte 📲🔥\n${igTags}`,
    facebook: `👀 ${short}\n\nComenta abajo 👇\n${fbTags}`,
  };
}

/* ============================================================
 * Login
 * ============================================================ */
function LoginScreen({
  onLogin,
  error,
  busy,
}: {
  onLogin: (pwd: string) => void;
  error: string | null;
  busy: boolean;
}) {
  const [pwd, setPwd] = useState("");
  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <div className="neon-card p-8 w-full max-w-sm">
        <h1 className="text-2xl font-bold mb-2">
          ClipVibe <span style={{ color: "var(--accent)" }}>AI</span>
        </h1>
        <p className="text-sm opacity-70 mb-6">
          Acceso protegido. Introduce la contraseña del servidor.
        </p>
        <input
          type="password"
          className="neon-input mb-3"
          placeholder="Contraseña"
          value={pwd}
          onChange={(e) => setPwd(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onLogin(pwd)}
          autoFocus
        />
        {error && (
          <p className="text-sm mb-3" style={{ color: "var(--danger)" }}>
            {error}
          </p>
        )}
        <button
          className="neon-btn w-full"
          onClick={() => onLogin(pwd)}
          disabled={busy || !pwd.trim()}
        >
          {busy ? "Verificando…" : "Entrar"}
        </button>
      </div>
    </div>
  );
}

/* ============================================================
 * StatusBar
 * ============================================================ */
function StatusBar({ status }: { status: AIStatus | null }) {
  if (!status) {
    return (
      <div className="neon-card p-3 flex flex-wrap gap-2">
        <span className="chip skeleton" style={{ width: 90, height: 24 }} />
        <span className="chip skeleton" style={{ width: 80, height: 24 }} />
        <span className="chip skeleton" style={{ width: 100, height: 24 }} />
      </div>
    );
  }
  const items: Array<{ label: string; ok: boolean }> = [
    { label: "Gemini", ok: status.gemini },
    { label: "Groq", ok: status.groq },
    { label: "Local", ok: status.local },
    { label: "FFmpeg", ok: status.ffmpeg },
    { label: "yt-dlp", ok: status["yt-dlp"] },
    { label: "Deno", ok: status.deno },
    { label: "Whisper", ok: true },
    { label: `NVENC ${status.nvenc ? "ON" : "OFF"}`, ok: status.nvenc },
    { label: "Cookies", ok: status.cookies || !!status.cookies_b64 },
    { label: "Proxy", ok: !!status.proxy },
  ];
  return (
    <div className="neon-card p-3 flex flex-wrap gap-2 items-center">
      {items.map((it) => (
        <span
          key={it.label}
          className={classNames("chip", it.ok ? "chip-ok" : "chip-warn")}
          title={it.ok ? "Disponible" : "No disponible / no configurado"}
        >
          <span
            className="pulse-glow inline-block rounded-full"
            style={{
              width: 8,
              height: 8,
              background: it.ok ? "#22c55e" : "#fbbf24",
            }}
          />
          {it.label}
        </span>
      ))}
      <span className="chip ml-auto" title="Modelo Whisper">
        Whisper: {status.groq_whisper_model || status.whisper_model} / {status.whisper_device}
      </span>
    </div>
  );
}

/* ============================================================
 * Barra de progreso
 * ============================================================ */
function ProgressPanel({ job }: { job: Job | null }) {
  if (!job) return null;
  const pct = Math.max(0, Math.min(100, job.progress || 0));
  const running = [
    "pending", "queued", "downloading", "transcribing",
    "analyzing", "rendering", "starting",
  ].includes(job.status);
  const failed = job.status === "error";
  return (
    <div className={classNames("neon-card p-4", failed && "neon-card-danger")}>
      <div className="flex justify-between text-sm mb-2">
        <span className="opacity-80">
          {job.message || job.status} {job.engine ? `· ${job.engine}` : ""}
          {job.status === "queued" && job.queue_position
            ? ` · Cola #${job.queue_position}` : ""}
          {job.transcribe_engine ? ` · ${job.transcribe_engine}` : ""}
        </span>
        <span className="font-mono">{pct}%</span>
      </div>
      <div className="h-3 rounded-full overflow-hidden" style={{ background: "rgba(255,255,255,0.06)" }}>
        <div
          className="h-full transition-all duration-300"
          style={{
            width: `${pct}%`,
            background: failed
              ? "linear-gradient(90deg,#ff2a5f,#b91c3a)"
              : "linear-gradient(90deg,#00f2fe,#3b82f6)",
          }}
        />
      </div>
      {failed && job.error && (
        <p className="text-xs mt-2" style={{ color: "var(--danger)" }}>
          {job.error}
        </p>
      )}
      {running && (
        <p className="text-[11px] opacity-60 mt-2">
          Estado: {job.status}. Esto puede tardar varios minutos.
        </p>
      )}
    </div>
  );
}

/* ============================================================
 * HUD Viral
 * ============================================================ */
function LedRow({ score }: { score: number }) {
  const total = 10;
  const on = Math.max(0, Math.min(total, Math.round((score / 100) * total)));
  const cls = scoreColor(score);
  return (
    <div className="led-row">
      {Array.from({ length: total }).map((_, i) => (
        <div key={i} className={classNames("led-seg", i < on && cls)} />
      ))}
      <span className="text-xs font-mono ml-2 w-10 text-right">
        {Math.round(score)}
      </span>
    </div>
  );
}

function ViralHUD({
  state,
  onRecalc,
}: {
  state: AnalysisState | undefined;
  onRecalc: () => void;
}) {
  if (!state || state.status === "loading") {
    return (
      <div className="neon-card p-4">
        <div className="flex justify-between items-center mb-2">
          <div className="skeleton" style={{ width: 100, height: 18 }} />
          <div className="skeleton" style={{ width: 40, height: 18 }} />
        </div>
        <div className="skeleton mb-2" style={{ height: 12 }} />
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="skeleton mb-2" style={{ height: 16 }} />
        ))}
        <p className="text-[11px] opacity-60 mt-1">Analizando potencial viral…</p>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="neon-card neon-card-danger p-4">
        <div className="flex justify-between items-center mb-1">
          <span className="text-sm font-semibold">Viral AI</span>
          <button
            className="neon-btn"
            style={{ minHeight: 32, padding: "0 10px", fontSize: 12 }}
            onClick={onRecalc}
            title="Recalcular"
          >
            ↻
          </button>
        </div>
        <p className="text-xs" style={{ color: "var(--danger)" }}>
          {state.message}
        </p>
      </div>
    );
  }
  const a = state.data;
  const platforms: Array<{ key: keyof Analysis["platforms"]; label: string }> = [
    { key: "tiktok", label: "TikTok" },
    { key: "instagram", label: "IG Reels" },
    { key: "youtube", label: "YT Shorts" },
    { key: "facebook", label: "FB Reels" },
  ];
  return (
    <div className="neon-card p-4">
      <div className="flex justify-between items-start mb-2">
        <div>
          <div className="text-[11px] uppercase tracking-wider opacity-60">
            Viral Score
          </div>
          <div className="text-3xl font-extrabold" style={{ color: "var(--accent)", lineHeight: 1 }}>
            {Math.round(a.overall_score)}
          </div>
          <div className="text-[10px] opacity-50 mt-1">motor: {a.engine}</div>
        </div>
        <button
          className="neon-btn"
          style={{ minHeight: 32, padding: "0 10px", fontSize: 12 }}
          onClick={onRecalc}
          title="Recalcular"
        >
          ↻
        </button>
      </div>
      <div className="flex flex-wrap gap-1 mb-3">
        <span className="chip">Gancho {Math.round(a.hook_strength)}</span>
        <span className="chip">Retención {Math.round(a.retention)}</span>
        <span className="chip">Ritmo: {a.pacing.label}</span>
        <span className="chip">{a.pacing.words_per_second.toFixed(1)} pal/s</span>
      </div>
      <div className="space-y-2">
        {platforms.map((p) => {
          const pa = a.platforms[p.key];
          return (
            <div key={p.key}>
              <div className="flex justify-between text-[11px] opacity-70 mb-1">
                <span>{p.label}</span>
                <span className="font-mono">{Math.round(pa.score)}</span>
              </div>
              <LedRow score={pa.score} />
              {pa.reason && (
                <div className="text-[10px] opacity-60 mt-0.5 truncate" title={pa.reason}>
                  {pa.reason}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================
 * ClipCard
 * ============================================================ */
function ClipCard({
  jobId,
  clip,
  analysisState,
  onAnalysis,
  selected,
  onToggleSelect,
}: {
  jobId: string;
  clip: Clip;
  analysisState: AnalysisState | undefined;
  onAnalysis: (filename: string, state: AnalysisState) => void;
  selected: boolean;
  onToggleSelect: () => void;
}) {
  const [subtitles, setSubtitles] = useState<Subtitle[]>(clip.subtitles || []);
  const [rendering, setRendering] = useState(false);
  const [renderErr, setRenderErr] = useState<string | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [style, setStyle] = useState("hormozi");
  const [position, setPosition] = useState("bottom");
  const [size, setSize] = useState(72);
  const [videoKey, setVideoKey] = useState(0);
  const [localClip, setLocalClip] = useState<Clip>(clip);

  const doAnalyze = useCallback(
    async (force: boolean) => {
      onAnalysis(clip.filename, { status: "loading" });
      try {
        const res = await runWithQueue(() =>
          force
            ? apiJson<Analysis>(
                `/api/analyze/${jobId}/${encodeURIComponent(clip.filename)}`,
                { method: "POST", body: JSON.stringify({ force: true }) }
              )
            : apiJson<Analysis>(
                `/api/analyze/${jobId}/${encodeURIComponent(clip.filename)}`
              )
        );
        onAnalysis(clip.filename, { status: "done", data: res });
      } catch (e: any) {
        if (e instanceof AuthError) throw e;
        onAnalysis(clip.filename, {
          status: "error",
          message: e?.message || "No se pudo analizar",
        });
      }
    },
    [clip.filename, jobId, onAnalysis]
  );

  useEffect(() => {
    if (!analysisState) {
      doAnalyze(false).catch(() => undefined);
    }
  }, [analysisState, doAnalyze]);

  const rerender = async () => {
    setRendering(true);
    setRenderErr(null);
    try {
      const res = await apiJson<{
        ok: boolean;
        filename: string;
        download_url?: string;
        srt_url?: string;
      }>(`/api/render/${jobId}/${encodeURIComponent(clip.filename)}`, {
        method: "POST",
        body: JSON.stringify({
          subtitles, style, position, size,
          color: "#FFFFFF", highlight: "#00F2FE",
          bg: "#000000", bg_opacity: 0.55,
          vertical_mode: "crop",
        }),
      });
      setLocalClip((prev) => ({
        ...prev,
        subtitles,
        download_url: res.download_url
          ? `${res.download_url}${res.download_url.includes("?") ? "&" : "?"}t=${Date.now()}`
          : prev.download_url,
        srt_url: res.srt_url || prev.srt_url,
      }));
      setVideoKey((k) => k + 1);
    } catch (e: any) {
      if (e instanceof AuthError) throw e;
      setRenderErr(e?.message || "Render falló");
    } finally {
      setRendering(false);
    }
  };

  const videoUrl = resolveApiUrl(
    localClip.download_url || `/download/clip/${jobId}/${encodeURIComponent(clip.filename)}`
  );
  const srtUrl = resolveApiUrl(
    localClip.srt_url || `/download/srt/${jobId}/${encodeURIComponent(clip.srt_filename)}`
  );
  const finalVideoUrl = `${videoUrl}${videoUrl.includes("?") ? "&" : "?"}v=${videoKey}`;

  return (
    <div className="neon-card p-4 flex flex-col md:flex-row gap-4">
      <div className="flex flex-col items-center gap-2 md:w-[280px] shrink-0">
        <div className="video-916">
          <video
            key={videoKey}
            src={finalVideoUrl}
            preload="metadata"
            controls
            playsInline
            crossOrigin="anonymous"
            className="w-full h-full object-cover"
          />
        </div>
        <label className="flex items-center gap-2 text-xs opacity-90 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggleSelect}
            className="w-5 h-5 accent-cyan-400"
          />
          Incluir en publicaciones
        </label>
      </div>

      <div className="flex-1 min-w-0 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-base font-bold truncate">
              {clip.title || clip.filename}
            </h3>
            <div className="text-xs opacity-70 mt-0.5">
              {clip.category} · {fmtDuration(clip.start)}–{fmtDuration(clip.end)} (
              {clip.duration.toFixed(1)}s)
            </div>
            {clip.hook && (
              <p className="text-xs opacity-80 mt-1 line-clamp-2">{clip.hook}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <a
            href={videoUrl}
            download
            target="_blank"
            rel="noopener noreferrer"
            className="neon-btn text-xs"
            style={{ padding: "0 12px", display: "inline-flex", alignItems: "center" }}
          >
            ⬇ MP4
          </a>
          <a
            href={srtUrl}
            download
            target="_blank"
            rel="noopener noreferrer"
            className="neon-btn text-xs"
            style={{ padding: "0 12px", display: "inline-flex", alignItems: "center" }}
          >
            ⬇ SRT
          </a>
          <button
            className="neon-btn text-xs"
            onClick={() => setShowEditor((v) => !v)}
            style={{ padding: "0 12px" }}
          >
            ✎ Subtítulos
          </button>
        </div>

        {showEditor && (
          <div className="mt-1 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <select className="neon-input text-xs" value={style} onChange={(e) => setStyle(e.target.value)}>
                <option value="hormozi">Hormozi</option>
                <option value="karaoke">Karaoke</option>
                <option value="wordcut">Word-Cut</option>
                <option value="sweep">Marker-Sweep</option>
              </select>
              <select className="neon-input text-xs" value={position} onChange={(e) => setPosition(e.target.value)}>
                <option value="bottom">Abajo</option>
                <option value="middle">Centro</option>
                <option value="top">Arriba</option>
              </select>
              <input
                className="neon-input text-xs"
                type="number" min={20} max={140}
                value={size}
                onChange={(e) => setSize(Number(e.target.value) || 72)}
                placeholder="Tamaño"
              />
            </div>

            <div className="max-h-52 overflow-y-auto border border-cyan-500/20 rounded-lg p-2 space-y-1">
              {subtitles.length === 0 && (
                <div className="text-xs opacity-60">Sin palabras en este clip.</div>
              )}
              {subtitles.map((s, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="text-[10px] font-mono opacity-50 w-14 shrink-0">
                    {s.start.toFixed(2)}
                  </span>
                  <input
                    className="neon-input text-xs"
                    value={s.word}
                    onChange={(e) => {
                      const copy = subtitles.slice();
                      copy[i] = { ...copy[i], word: e.target.value };
                      setSubtitles(copy);
                    }}
                  />
                </div>
              ))}
            </div>

            {renderErr && (
              <p className="text-xs" style={{ color: "var(--danger)" }}>
                {renderErr}
              </p>
            )}

            <button
              className="neon-btn text-xs w-full"
              onClick={rerender}
              disabled={rendering}
            >
              {rendering ? "Re-renderizando…" : "Re-renderizar con cambios"}
            </button>
          </div>
        )}

        <ViralHUD
          state={analysisState}
          onRecalc={() => doAnalyze(true).catch(() => undefined)}
        />
      </div>
    </div>
  );
}

/* ============================================================
 * Formulario de generación
 * ============================================================ */
const CATEGORIES = [
  "General", "Humor", "Motivación", "Educativo",
  "Noticias", "Podcast", "Gaming", "Deportes",
];

function GeneratorForm({
  onStart,
  busy,
}: {
  onStart: (payload: any) => void;
  busy: boolean;
}) {
  const [url, setUrl] = useState("");
  const [category, setCategory] = useState("General");
  const [minDur, setMinDur] = useState(20);
  const [maxDur, setMaxDur] = useState(60);
  const [style, setStyle] = useState("hormozi");
  const [position, setPosition] = useState("bottom");
  const [vertical, setVertical] = useState("crop");

  const submit = () => {
    if (!url.trim()) return;
    const safeMin = Math.max(5, Math.min(Number(minDur) || 20, 180));
    const safeMax = Math.max(safeMin, Math.min(Number(maxDur) || 60, 300));
    setMinDur(safeMin);
    setMaxDur(safeMax);
    onStart({
      url: url.trim(), category,
      min_duration: safeMin, max_duration: safeMax,
      style, position,
      size: 72, color: "#FFFFFF", highlight: "#00F2FE",
      bg: "#000000", bg_opacity: 0.55,
      vertical_mode: vertical,
    });
  };

  return (
    <div className="neon-card p-4 space-y-3">
      <h2 className="text-lg font-bold">Generar clips desde YouTube</h2>
      <input
        className="neon-input"
        placeholder="https://www.youtube.com/watch?v=..."
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        inputMode="url"
        autoComplete="off"
      />
      <div className="grid grid-cols-2 gap-2">
        <select className="neon-input text-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select className="neon-input text-sm" value={style} onChange={(e) => setStyle(e.target.value)}>
          <option value="hormozi">Subtítulo: Hormozi</option>
          <option value="karaoke">Subtítulo: Karaoke</option>
          <option value="wordcut">Subtítulo: Word-Cut</option>
          <option value="sweep">Subtítulo: Marker-Sweep</option>
        </select>
        <select className="neon-input text-sm" value={position} onChange={(e) => setPosition(e.target.value)}>
          <option value="bottom">Posición: Abajo</option>
          <option value="middle">Posición: Centro</option>
          <option value="top">Posición: Arriba</option>
        </select>
        <select className="neon-input text-sm" value={vertical} onChange={(e) => setVertical(e.target.value)}>
          <option value="crop">Vertical: recorte centrado</option>
          <option value="blur">Vertical: fondo desenfocado</option>
        </select>
        <input
          className="neon-input text-sm" type="number" min={5} max={180}
          value={minDur}
          onChange={(e) => setMinDur(Number(e.target.value) || 20)}
          placeholder="Duración mín (s)"
        />
        <input
          className="neon-input text-sm" type="number" min={10} max={300}
          value={maxDur}
          onChange={(e) => setMaxDur(Number(e.target.value) || 60)}
          placeholder="Duración máx (s)"
        />
      </div>
      <button className="neon-btn w-full" onClick={submit} disabled={busy || !url.trim()}>
        {busy ? "Procesando…" : "🚀 Generar clips"}
      </button>
    </div>
  );
}

/* ============================================================
 * Módulo de Captura de Directos
 * ============================================================ */
function LiveModule() {
  const [url, setUrl] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [starting, setStarting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [analysisMap, setAnalysisMap] = useState<Record<string, AnalysisState>>({});

  const start = async () => {
    if (!url.trim()) return;
    setStarting(true);
    setErr(null);
    try {
      const res = await apiJson<{ job_id: string }>("/api/live/start", {
        method: "POST",
        body: JSON.stringify({ url: url.trim() }),
      });
      setJobId(res.job_id);
    } catch (e: any) {
      if (e instanceof AuthError) throw e;
      setErr(e?.message || "No se pudo iniciar el directo");
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    if (!jobId) return;
    try {
      await apiJson(`/api/live/stop/${jobId}`, { method: "POST" });
    } catch {
      /* ignore */
    }
    setJobId(null);
    setJob(null);
  };

  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const j = await apiJson<Job>(`/api/live/status/${jobId}`);
        if (!cancelled) setJob(j);
      } catch {
        /* ignore */
      }
    };
    tick();
    const int = setInterval(tick, 3000);
    return () => {
      cancelled = true;
      clearInterval(int);
    };
  }, [jobId]);

  const analyzeSegment = useCallback(
    async (filename: string) => {
      if (!jobId) return;
      setAnalysisMap((m) => ({ ...m, [filename]: { status: "loading" } }));
      try {
        const res = await runWithQueue(() =>
          apiJson<Analysis>(
            `/api/live/analyze/${jobId}/${encodeURIComponent(filename)}`
          )
        );
        setAnalysisMap((m) => ({ ...m, [filename]: { status: "done", data: res } }));
      } catch (e: any) {
        if (e instanceof AuthError) throw e;
        setAnalysisMap((m) => ({
          ...m,
          [filename]: { status: "error", message: e?.message || "Error" },
        }));
      }
    },
    [jobId]
  );

  return (
    <div className="neon-card p-4 space-y-3">
      <h2 className="text-lg font-bold">
        Captura de directos{" "}
        {job?.segment_seconds === 15 ? "(Adaptativa)" : "(90 s)"}
      </h2>
      <input
        className="neon-input"
        placeholder="URL del directo de YouTube / Twitch / etc."
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        inputMode="url"
      />
      <div className="flex gap-2">
        <button className="neon-btn flex-1" onClick={start} disabled={starting || !!jobId || !url.trim()}>
          {starting ? "Iniciando…" : "● Iniciar captura"}
        </button>
        <button className="neon-btn neon-btn-danger flex-1" onClick={stop} disabled={!jobId}>
          ■ Detener
        </button>
      </div>
      {err && <p className="text-xs" style={{ color: "var(--danger)" }}>{err}</p>}

      {job && (
        <div className="text-xs opacity-80">
          Job <span className="font-mono">{job.id}</span> · estado <b>{job.status}</b>
          {job.segment_seconds === 15
            ? " · captura adaptativa activa"
            : job.segment_seconds
            ? ` · segmentos de ${job.segment_seconds}s`
            : ""}
        </div>
      )}

      {job && job.segments && job.segments.length > 0 && (
        <div className="space-y-2">
          {job.segments.map((s) => {
            const st = analysisMap[s.filename];
            const fileUrl = resolveApiUrl(
              s.download_url || s.url || `/api/live/file/${job.id}/${encodeURIComponent(s.filename)}`
            );
            return (
              <div key={s.filename} className="neon-card p-3 flex flex-col md:flex-row gap-3">
                <div className="w-full md:w-[240px]">
                  <div className="video-916">
                    <video
                      src={fileUrl}
                      preload="metadata"
                      controls
                      playsInline
                      crossOrigin="anonymous"
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="font-semibold truncate">{s.title || s.filename}</div>
                  <div className="text-xs opacity-70">
                    {fmtBytes(s.size)} · {fmtDuration(s.duration)}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={fileUrl}
                      download
                      target="_blank"
                      rel="noopener noreferrer"
                      className="neon-btn text-xs"
                      style={{ padding: "0 12px", display: "inline-flex", alignItems: "center" }}
                    >
                      ⬇ Descargar
                    </a>
                    <button
                      className="neon-btn text-xs"
                      style={{ padding: "0 12px" }}
                      onClick={() => analyzeSegment(s.filename)}
                      disabled={st?.status === "loading"}
                    >
                      {st?.status === "loading" ? "Analizando…" : "🧠 Analizar viral"}
                    </button>
                  </div>
                  {st?.status === "done" && (
                    <ViralHUD state={st} onRecalc={() => analyzeSegment(s.filename)} />
                  )}
                  {st?.status === "error" && (
                    <p className="text-xs" style={{ color: "var(--danger)" }}>
                      {st.message}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {job && (!job.segments || job.segments.length === 0) && (
        <p className="text-xs opacity-60">
          Aún no hay segmentos listos.{" "}
          {job.segment_seconds === 15
            ? "Los clips aparecerán cuando la IA detecte una pausa natural."
            : "Los primeros aparecerán tras 90 s de captura."}
        </p>
      )}
    </div>
  );
}

/* ============================================================
 * Centro de Publicaciones
 * ============================================================ */
function PublicationsCenter({
  selectedClips,
  jobId,
  accounts,
  onAccountsChanged,
}: {
  selectedClips: Clip[];
  jobId: string | null;
  accounts: Account[];
  onAccountsChanged: () => void;
}) {
  const [platform, setPlatform] = useState<"tiktok" | "facebook">("tiktok");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [meta, setMeta] = useState<
    Record<string, { accountId: string; description: string; hashtags: string[] }>
  >({});
  const [busy, setBusy] = useState(false);
  const [tagInputs, setTagInputs] = useState<Record<string, string>>({});

  const addAccount = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await apiJson("/api/accounts", {
        method: "POST",
        body: JSON.stringify({
          platform, name: name.trim(), handle: handle.trim(),
        }),
      });
      setName(""); setHandle("");
      onAccountsChanged();
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  };

  const removeAccount = async (id: string) => {
    try {
      await apiJson(`/api/accounts/${id}`, { method: "DELETE" });
      onAccountsChanged();
    } catch {
      /* ignore */
    }
  };

  const metaFor = (fn: string) =>
    meta[fn] || { accountId: accounts[0]?.id || "", description: "", hashtags: [] };

  const updateMeta = (
    fn: string,
    patch: Partial<{ accountId: string; description: string; hashtags: string[] }>
  ) => {
    setMeta((m) => ({ ...m, [fn]: { ...metaFor(fn), ...patch } }));
  };

  const buildPackageText = (clip: Clip) => {
    const m = metaFor(clip.filename);
    const acc = accounts.find((a) => a.id === m.accountId);
    return [
      `Clip: ${clip.title || clip.filename}`,
      acc ? `Cuenta: ${acc.name} ${acc.handle ? `(${acc.handle})` : ""} [${acc.platform}]` : "Cuenta: —",
      "",
      m.description || "",
      "",
      (m.hashtags.length ? m.hashtags : ["#viral", "#fyp"]).join(" "),
    ].filter(Boolean).join("\n");
  };

  const copyPackage = async (clip: Clip) => {
    try {
      await navigator.clipboard.writeText(buildPackageText(clip));
      alert("Paquete copiado al portapapeles.");
    } catch {
      alert("No se pudo copiar. Selecciona el texto manualmente.");
    }
  };

  return (
    <div className="space-y-3">
      <div className="neon-card p-4 space-y-2">
        <h2 className="text-lg font-bold">Cuentas de publicación</h2>
        <p className="text-xs opacity-70">
          Guarda tus perfiles localmente. La publicación automática vía API oficial requiere credenciales
          propias; aquí preparamos el paquete (video + texto + hashtags).
        </p>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
          <select
            className="neon-input text-sm"
            value={platform}
            onChange={(e) => setPlatform(e.target.value as "tiktok" | "facebook")}
          >
            <option value="tiktok">TikTok</option>
            <option value="facebook">Facebook</option>
          </select>
          <input className="neon-input text-sm" placeholder="Nombre del perfil"
                 value={name} onChange={(e) => setName(e.target.value)} />
          <input className="neon-input text-sm" placeholder="@usuario (opcional)"
                 value={handle} onChange={(e) => setHandle(e.target.value)} />
          <button type="button" className="neon-btn text-sm"
                  onClick={addAccount} disabled={busy || !name.trim()}>
            {busy ? "Guardando…" : "+ Añadir cuenta"}
          </button>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          {accounts.map((a) => (
            <span key={a.id} className="chip text-xs">
              {a.platform === "tiktok" ? "TikTok" : "Facebook"} · {a.name}
              {a.handle ? ` (${a.handle})` : ""}
              <button type="button" className="ml-2 opacity-70 hover:opacity-100"
                      onClick={() => removeAccount(a.id)} title="Eliminar cuenta">
                ✕
              </button>
            </span>
          ))}
          {accounts.length === 0 && (
            <span className="text-xs opacity-60">Sin cuentas guardadas.</span>
          )}
        </div>
      </div>

      <div className="neon-card p-4 space-y-3">
        <h2 className="text-lg font-bold">Cola de publicación</h2>
        {!jobId && (
          <p className="text-xs opacity-60">Genera o reabre un trabajo para preparar publicaciones.</p>
        )}
        {selectedClips.length === 0 && jobId && (
          <p className="text-xs opacity-60">
            Selecciona clips con la casilla &quot;Incluir en publicaciones&quot;.
          </p>
        )}

        {selectedClips.map((clip) => {
          const m = metaFor(clip.filename);
          const tagInput = tagInputs[clip.filename] || "";
          const addTag = () => {
            const raw = tagInput.trim();
            if (!raw) return;
            const tag = raw.startsWith("#") ? raw : `#${raw}`;
            if (!m.hashtags.includes(tag)) {
              updateMeta(clip.filename, { hashtags: [...m.hashtags, tag] });
            }
            setTagInputs((prev) => ({ ...prev, [clip.filename]: "" }));
          };
          const videoUrl = resolveApiUrl(
            clip.download_url || `/download/clip/${jobId}/${encodeURIComponent(clip.filename)}`
          );
          const srtUrl = resolveApiUrl(
            clip.srt_url || `/download/srt/${jobId}/${encodeURIComponent(clip.srt_filename)}`
          );
          return (
            <div key={clip.filename} className="neon-card p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="font-semibold truncate">{clip.title || clip.filename}</div>
                <span className="chip text-[10px]">{clip.category}</span>
              </div>
              <select className="neon-input text-sm" value={m.accountId}
                      onChange={(e) => updateMeta(clip.filename, { accountId: e.target.value })}>
                <option value="">— Cuenta —</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.platform} · {a.name}</option>
                ))}
              </select>
              <textarea className="neon-input text-sm" rows={3} placeholder="Descripción del clip…"
                        value={m.description}
                        onChange={(e) => updateMeta(clip.filename, { description: e.target.value })} />
              <div className="flex flex-wrap gap-1">
                {m.hashtags.map((h, i) => (
                  <span key={i} className="chip text-[10px]">
                    {h}
                    <button type="button" className="ml-1 opacity-70 hover:opacity-100"
                            onClick={() => updateMeta(clip.filename, {
                              hashtags: m.hashtags.filter((_, idx) => idx !== i),
                            })}>
                      ✕
                    </button>
                  </span>
                ))}
              </div>
              <div className="flex gap-2">
                <input className="neon-input text-sm" placeholder="#hashtag"
                       value={tagInput}
                       onChange={(e) => setTagInputs((prev) => ({ ...prev, [clip.filename]: e.target.value }))}
                       onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }} />
                <button type="button" className="neon-btn text-xs"
                        style={{ padding: "0 12px" }} onClick={addTag}>+</button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="neon-btn text-xs"
                        style={{ padding: "0 12px" }} onClick={() => copyPackage(clip)}>
                  📋 Copiar paquete
                </button>
                <a href={videoUrl} download target="_blank" rel="noopener noreferrer"
                   className="neon-btn text-xs"
                   style={{ padding: "0 12px", display: "inline-flex", alignItems: "center" }}>
                  ⬇ Descargar video
                </a>
                <a href={srtUrl} download target="_blank" rel="noopener noreferrer"
                   className="neon-btn text-xs"
                   style={{ padding: "0 12px", display: "inline-flex", alignItems: "center" }}>
                  ⬇ SRT
                </a>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================
 * Historial
 * ============================================================ */
function HistorySection({
  items,
  onReopen,
  onDelete,
}: {
  items: HistoryItem[];
  onReopen: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="neon-card p-4 space-y-2">
      <h2 className="text-lg font-bold">Historial</h2>
      {items.length === 0 && <p className="text-xs opacity-60">Sin trabajos registrados.</p>}
      <div className="space-y-2">
        {items.map((h) => (
          <div key={h.id} className="neon-card p-3 flex flex-col md:flex-row md:items-center gap-2">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold truncate">
                {h.type === "live" ? "🎥 Directo" : "🎬 Clip"} · {h.id}
              </div>
              <div className="text-xs opacity-70 truncate">{h.url || "—"}</div>
              <div className="text-[11px] opacity-60">
                {h.status} · {h.clips_count || 0} clips
                {h.created_at ? ` · ${new Date(h.created_at).toLocaleString()}` : ""}
              </div>
            </div>
            <div className="flex gap-2 shrink-0">
              <button className="neon-btn text-xs" style={{ padding: "0 12px" }}
                      onClick={() => onReopen(h.id)}>Reabrir</button>
              <button className="neon-btn neon-btn-danger text-xs"
                      style={{ padding: "0 12px" }} onClick={() => onDelete(h.id)}>✕</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ============================================================
 * Página principal
 * ============================================================ */
type Tab = "generate" | "live" | "publish" | "history";

export default function Page() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authed, setAuthed] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [aiStatus, setAiStatus] = useState<AIStatus | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>("generate");
  const [history, setHistory] = useState<HistoryItem[]>([]);

  const [currentJob, setCurrentJob] = useState<Job | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [clips, setClips] = useState<Clip[]>([]);
  const [analysisMap, setAnalysisMap] = useState<Record<string, AnalysisState>>({});
  const [selectedFilenames, setSelectedFilenames] = useState<Set<string>>(new Set());

  const [accounts, setAccounts] = useState<Account[]>([]);

  const [filterText, setFilterText] = useState("");
  const [filterCategory, setFilterCategory] = useState("");
  const [minScore, setMinScore] = useState(0);
  const [sortBy, setSortBy] = useState<"recent" | "score">("recent");

  useEffect(() => {
    const bootstrap = async () => {
      try {
        const a = await fetch(resolveApiUrl("/api/auth/status"), {
          cache: "no-store", mode: "cors",
        }).then((r) => r.json());
        setAuthStatus(a);
        const token = getStoredToken();
        if (a.auth_required && !token) {
          setAuthed(false);
          return;
        }
        await apiJson("/api/history");
        setAuthed(true);
      } catch (e) {
        if (e instanceof AuthError) {
          setAuthed(false);
        } else {
          setBootstrapError((e as Error)?.message || "No se pudo contactar al backend.");
          setAuthed(true);
        }
      }
    };
    bootstrap();
  }, []);

  const handleLogin = async (pwd: string) => {
    if (!pwd.trim()) return;
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await fetch(resolveApiUrl("/api/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pwd }),
        mode: "cors",
      });
      const data = await res.json();
      if (!res.ok) {
        setLoginError(data.detail || "Contraseña incorrecta");
        return;
      }
      if (data.token) setStoredToken(data.token);
      setAuthed(true);
    } catch {
      setLoginError("No se pudo contactar al servidor.");
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = () => { setStoredToken(""); setAuthed(false); };

  const handleAuthError = useCallback(() => { setStoredToken(""); setAuthed(false); }, []);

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
    loadAiStatus(); loadHistory(); loadAccounts();
  }, [authed, loadAiStatus, loadHistory, loadAccounts]);

  useEffect(() => {
    if (!currentJob?.id) return;
    const active = ["pending", "queued", "downloading", "transcribing",
                    "analyzing", "rendering", "starting"].includes(currentJob.status);
    if (!active) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const j = await apiJson<Job>(`/api/progress/${currentJob.id}`);
        if (cancelled) return;
        setCurrentJob(j);
        if (j.clips && j.clips.length > 0) setClips(j.clips);
        if (j.status === "done" || j.status === "error") {
          setGenBusy(false); loadHistory();
        }
      } catch (e) {
        if (e instanceof AuthError) handleAuthError();
      }
    };
    const int = setInterval(tick, 1600);
    return () => { cancelled = true; clearInterval(int); };
  }, [currentJob?.id, currentJob?.status, loadHistory, handleAuthError]);

  const startGeneration = useCallback(async (payload: any) => {
    setGenBusy(true); setClips([]); setSelectedFilenames(new Set()); setAnalysisMap({});
    try {
      const res = await apiJson<{ job_id: string }>("/api/generate", {
        method: "POST", body: JSON.stringify(payload),
      });
      setCurrentJob({
        id: res.job_id, type: "clip", status: "pending",
        progress: 0, message: "En cola…",
      } as Job);
      loadHistory();
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
      else setGenBusy(false);
    }
  }, [handleAuthError, loadHistory]);

  const reopenJob = useCallback(async (id: string) => {
    try {
      const j = await apiJson<Job>(`/api/progress/${id}`);
      setCurrentJob(j);
      setClips(j.clips || []);
      setSelectedFilenames(new Set());
      setAnalysisMap({});
      setTab("generate");
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
    }
  }, [handleAuthError]);

  const deleteJob = useCallback(async (id: string) => {
    if (!confirm("¿Eliminar este trabajo y sus archivos?")) return;
    try {
      await apiJson(`/api/history/${id}`, { method: "DELETE" });
      if (currentJob?.id === id) { setCurrentJob(null); setClips([]); }
      loadHistory();
    } catch (e) {
      if (e instanceof AuthError) handleAuthError();
    }
  }, [currentJob?.id, handleAuthError, loadHistory]);

  const onAnalysis = useCallback((filename: string, state: AnalysisState) => {
    setAnalysisMap((m) => ({ ...m, [filename]: state }));
  }, []);

  const toggleSelect = useCallback((filename: string) => {
    setSelectedFilenames((prev) => {
      const next = new Set(prev);
      if (next.has(filename)) next.delete(filename); else next.add(filename);
      return next;
    });
  }, []);

  const filteredClips = useMemo(() => {
    let list = clips.slice();
    const q = filterText.trim().toLowerCase();
    if (q) {
      list = list.filter((c) =>
        [c.title, c.hook, c.filename, c.category].some((s) => (s || "").toLowerCase().includes(q))
      );
    }
    if (filterCategory) list = list.filter((c) => c.category === filterCategory);
    if (minScore > 0) {
      list = list.filter((c) => {
        const st = analysisMap[c.filename];
        const score = st && st.status === "done" ? st.data.overall_score : -1;
        return score >= minScore;
      });
    }
    if (sortBy === "score") {
      list.sort((a, b) => {
        const sa = analysisMap[a.filename];
        const sb = analysisMap[b.filename];
        const va = sa && sa.status === "done" ? sa.data.overall_score : -1;
        const vb = sb && sb.status === "done" ? sb.data.overall_score : -1;
        return vb - va;
      });
    }
    return list;
  }, [clips, filterText, filterCategory, minScore, sortBy, analysisMap]);

  const selectedClips: Clip[] = useMemo(
    () => clips.filter((c) => selectedFilenames.has(c.filename)),
    [clips, selectedFilenames]
  );

  if (authStatus?.auth_required && !authed) {
    return <LoginScreen onLogin={handleLogin} error={loginError} busy={loginBusy} />;
  }

  return (
    <div className="min-h-screen w-full max-w-3xl mx-auto p-4 pb-24 space-y-4">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-extrabold leading-none">
            ClipVibe <span style={{ color: "var(--accent)" }}>AI</span>
          </h1>
          <p className="text-xs opacity-60 mt-1">
            Clips verticales virales · 100% nube
          </p>
        </div>
        <div className="flex gap-2">
          <button className="neon-btn text-xs" style={{ padding: "0 12px" }}
                  onClick={loadAiStatus} title="Refrescar estado">↻</button>
          {authStatus?.auth_required && (
            <button className="neon-btn text-xs" style={{ padding: "0 12px" }}
                    onClick={handleLogout} title="Cerrar sesión">Salir</button>
          )}
        </div>
      </header>

      {bootstrapError && (
        <div className="neon-card p-3 text-xs" style={{ color: "var(--danger)" }}>
          ⚠️ {bootstrapError}
          <br />
          <span className="opacity-70">
            API: {API_BASE || "(relativo — no definido)"}
          </span>
        </div>
      )}

      <StatusBar status={aiStatus} />

      <nav className="flex gap-2 overflow-x-auto">
        {([
          ["generate", "🎬 Generar"],
          ["live", "🎥 Directos"],
          ["publish", "📤 Publicar"],
          ["history", "🕘 Historial"],
        ] as Array<[Tab, string]>).map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)}
                  className={classNames("neon-btn text-sm", tab === key && "!bg-cyan-500/20")}
                  style={{ padding: "0 14px", whiteSpace: "nowrap" }}>
            {label}
          </button>
        ))}
      </nav>

      {tab === "generate" && (
        <>
          <GeneratorForm onStart={startGeneration} busy={genBusy} />
          {currentJob && <ProgressPanel job={currentJob} />}

          {clips.length > 0 && (
            <div className="neon-card p-3 space-y-2">
              <h2 className="text-sm font-bold">Filtros</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <input className="neon-input text-sm" placeholder="Buscar…"
                       value={filterText} onChange={(e) => setFilterText(e.target.value)} />
                <select className="neon-input text-sm" value={filterCategory}
                        onChange={(e) => setFilterCategory(e.target.value)}>
                  <option value="">Categoría: todas</option>
                  {CATEGORIES.map((c) => (<option key={c} value={c}>{c}</option>))}
                </select>
                <select className="neon-input text-sm" value={sortBy}
                        onChange={(e) => setSortBy(e.target.value as any)}>
                  <option value="recent">Orden: recientes</option>
                  <option value="score">Orden: score viral</option>
                </select>
                <div className="flex items-center gap-2">
                  <label className="text-xs opacity-70 whitespace-nowrap">Score mín</label>
                  <input className="neon-input text-sm" type="number" min={0} max={100}
                         value={minScore}
                         onChange={(e) => setMinScore(Number(e.target.value) || 0)} />
                </div>
              </div>
            </div>
          )}

          <div className="space-y-3">
            {filteredClips.map((c) => (
              <ClipCard key={c.filename} jobId={currentJob!.id} clip={c}
                        analysisState={analysisMap[c.filename]} onAnalysis={onAnalysis}
                        selected={selectedFilenames.has(c.filename)}
                        onToggleSelect={() => toggleSelect(c.filename)} />
            ))}
            {clips.length > 0 && filteredClips.length === 0 && (
              <p className="text-sm opacity-60">Ningún clip coincide con los filtros.</p>
            )}
          </div>
        </>
      )}

      {tab === "live" && <LiveModule />}

      {tab === "publish" && (
        <PublicationsCenter
          selectedClips={selectedClips}
          jobId={currentJob?.id || null}
          accounts={accounts}
          onAccountsChanged={loadAccounts}
        />
      )}

      {tab === "history" && (
        <HistorySection items={history} onReopen={reopenJob} onDelete={deleteJob} />
      )}

      <footer className="text-center text-[11px] opacity-40 pt-6">
        ClipVibe AI · cloud · sin simulaciones
      </footer>
    </div>
  );
}
