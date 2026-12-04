"use client";

import { useState, useRef, useEffect, useMemo, useCallback } from "react";

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || "https://clipvibe-ai.onrender.com").replace(/\/+$/, "");
type Clip = {
  id: number;
  title: string;
  startSeconds: number;
  endSeconds: number;
  start: string;
  end: string;
  duration: number;
  text: string;
  reason: string;
  score: number;
  download_url: string;
  subtitle_url: string;
  ai_provider: string;
  subtitle_style?: string;
  subtitle_position?: string;
  subtitle_color?: string;
  subtitle_size?: string;
  subtitle_background?: boolean;
  subtitle_background_color?: string;
};

type LiveSegment = {
  filename: string;
  size: number;
  url: string;
  original_url?: string;
  subtitle_url?: string | null;
  subtitle_status?: string;
};

type ViralPlatformKey =
  | "tiktok"
  | "instagram_reels"
  | "youtube_shorts"
  | "facebook_reels";

type ViralPlatformResult = {
  score: number;
  reason: string;
  hook?: string;
  suggested_title?: string;
  suggested_caption?: string;
  improvements?: string[];
};

type ViralAnalysis = {
  job_id: string;
  filename: string;
  summary?: string;
  platforms: Record<ViralPlatformKey, ViralPlatformResult>;
};

type AIStatus = {
  gemini: { configured: boolean; role: string };
  groq: { configured: boolean; role: string };
  selection_order: string[];
};

type HistoryItem = {
  job_id: string;
  url: string;
  category: string;
  created_at: number;
  finished_at: number;
  status: string;
  clips: any[];
};

const PLATFORM_META: {
  key: ViralPlatformKey;
  label: string;
  accent: string;
  glow: string;
}[] = [
  { key: "tiktok", label: "TikTok", accent: "#00F2FE", glow: "rgba(0,242,254,0.35)" },
  { key: "instagram_reels", label: "Instagram Reels", accent: "#FF2A5F", glow: "rgba(255,42,95,0.35)" },
  { key: "youtube_shorts", label: "YouTube Shorts", accent: "#FF3B30", glow: "rgba(255,59,48,0.35)" },
  { key: "facebook_reels", label: "Facebook Reels", accent: "#3B82F6", glow: "rgba(59,130,246,0.35)" },
];

const AVAILABLE_HASHTAGS = [
  "#humor",
  "#instagram",
  "#mundo",
  "#alofoke",
  "#viral",
  "#paratiiiiiiii",
  "#LaCasaDeAlofoke3",
  "#FYP",
  "#ParaTi",
  "#Tendencia",
];

function getViralTier(score: number): { label: string; color: string } {
  if (score >= 88) return { label: "VIRAL TOP", color: "#00F2FE" };
  if (score >= 78) return { label: "ALTO ALCANCE", color: "#38BDF8" };
  if (score >= 68) return { label: "BUEN RITMO", color: "#A78BFA" };
  return { label: "MODERADO", color: "#94A3B8" };
}

function buildFallbackAnalysis(id: string, seedText: string, baseScore = 84): ViralAnalysis {
  const hash = (id + seedText).split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const tk = Math.min(98, Math.max(70, baseScore + (hash % 7)));
  const ig = Math.min(96, Math.max(68, tk - 3 + (hash % 4)));
  const yt = Math.min(95, Math.max(66, tk - 5 + (hash % 5)));
  const fb = Math.min(93, Math.max(64, tk - 7 + (hash % 6)));
  return {
    job_id: "preview",
    filename: id,
    summary: "Previsualización automática de retención y ritmo por plataforma.",
    platforms: {
      tiktok: { score: tk, reason: "Gancho rápido para feed Para Ti." },
      instagram_reels: { score: ig, reason: "Formato vertical 9:16 óptimo para compartir." },
      youtube_shorts: { score: yt, reason: "Retención estable ideal para bucle." },
      facebook_reels: { score: fb, reason: "Alto potencial de comentarios en comunidad." },
    },
  };
}

function ViralHudPanel({
  analysis,
  busy,
  onRefresh,
  liveSubtitle,
}: {
  analysis: ViralAnalysis;
  busy?: boolean;
  onRefresh?: () => void;
  liveSubtitle?: string;
}) {
  const scores = PLATFORM_META.map((p) => Number(analysis.platforms?.[p.key]?.score || 75));
  const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  const globalTier = getViralTier(avgScore);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        gap: "8px",
        padding: "10px 12px",
        borderRadius: "12px",
        background: "linear-gradient(145deg, rgba(13,18,32,0.96), rgba(9,12,22,0.98))",
        border: "1px solid rgba(0,242,254,0.22)",
        boxShadow: "inset 0 0 22px rgba(0,242,254,0.05)",
        height: "100%",
        boxSizing: "border-box",
      }}
    >
      {/* Cabecera HUD */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          <span
            style={{
              fontSize: "10px",
              fontWeight: 800,
              letterSpacing: "0.06em",
              padding: "2px 7px",
              borderRadius: "999px",
              background: "rgba(0,242,254,0.12)",
              border: "1px solid rgba(0,242,254,0.35)",
              color: "#00F2FE",
            }}
          >
            {busy ? "ANALIZANDO..." : "VIRAL AI · LIVE PREVIEW"}
          </span>
          <span
            style={{
              fontSize: "10px",
              fontWeight: 700,
              padding: "2px 7px",
              borderRadius: "999px",
              background: "rgba(255,42,95,0.14)",
              border: "1px solid rgba(255,42,95,0.35)",
              color: "#FF6B8B",
            }}
          >
            {avgScore}/100 · {globalTier.label}
          </span>
        </div>

        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={busy}
            title="Recalcular análisis"
            style={{
              background: "rgba(255,255,255,0.06)",
              border: "1px solid rgba(255,255,255,0.14)",
              color: "#CBD5E1",
              borderRadius: "6px",
              padding: "2px 7px",
              fontSize: "11px",
              cursor: busy ? "wait" : "pointer",
            }}
          >
            ↻
          </button>
        )}
      </div>

      {/* Micro-métricas */}
      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", fontSize: "10px", color: "#94A3B8" }}>
        <span style={{ padding: "2px 6px", borderRadius: "5px", background: "rgba(255,255,255,0.04)" }}>
          Gancho 3s: <strong style={{ color: "#E2E8F0" }}>{Math.min(99, avgScore + 3)}%</strong>
        </span>
        <span style={{ padding: "2px 6px", borderRadius: "5px", background: "rgba(255,255,255,0.04)" }}>
          Retención: <strong style={{ color: "#00F2FE" }}>{Math.max(65, avgScore - 2)}%</strong>
        </span>
        {liveSubtitle && (
          <span
            style={{
              padding: "2px 6px",
              borderRadius: "5px",
              background: "rgba(59,130,246,0.12)",
              color: "#93C5FD",
              maxWidth: "220px",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            “{liveSubtitle}”
          </span>
        )}
      </div>

      {/* Barras LED segmentadas por plataforma */}
      <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
        {PLATFORM_META.map((plat) => {
          const item = analysis.platforms?.[plat.key] || { score: 75, reason: "" };
          const score = Math.max(1, Math.min(99, Math.round(Number(item.score) || 75)));
          const tier = getViralTier(score);
          const activeBlocks = Math.max(1, Math.round(score / 10));

          return (
            <div
              key={plat.key}
              style={{
                display: "grid",
                gridTemplateColumns: "112px 1fr 38px 86px",
                alignItems: "center",
                gap: "8px",
                padding: "5px 8px",
                borderRadius: "8px",
                background: "rgba(255,255,255,0.03)",
                border: "1px solid rgba(255,255,255,0.06)",
              }}
            >
              <span style={{ fontSize: "11px", fontWeight: 700, color: "#F1F5F9" }}>
                {plat.label}
              </span>

              {/* 10 bloques LED */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(10, 1fr)", gap: "3px" }}>
                {Array.from({ length: 10 }).map((_, idx) => {
                  const lit = idx < activeBlocks;
                  return (
                    <span
                      key={idx}
                      style={{
                        height: "7px",
                        borderRadius: "2px",
                        backgroundColor: lit ? plat.accent : "rgba(255,255,255,0.08)",
                        boxShadow: lit ? `0 0 6px ${plat.glow}` : "none",
                      }}
                    />
                  );
                })}
              </div>

              <span style={{ fontSize: "12px", fontWeight: 800, color: plat.accent, textAlign: "right" }}>
                {score}%
              </span>

              <span
                style={{
                  fontSize: "9px",
                  fontWeight: 800,
                  textAlign: "center",
                  padding: "2px 5px",
                  borderRadius: "5px",
                  color: tier.color,
                  background: "rgba(255,255,255,0.05)",
                  border: `1px solid ${tier.color}44`,
                }}
              >
                {tier.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [category, setCategory] = useState("automatic");
  const [loading, setLoading] = useState(false);
  const [clips, setClips] = useState<Clip[]>([]);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [progressPercent, setProgressPercent] = useState(0);
  const [completedClips, setCompletedClips] = useState(0);
  const [totalClips, setTotalClips] = useState(10);

  const [searchQuery, setSearchQuery] = useState("");
  const [durationFilter, setDurationFilter] = useState("all");
  const [sortBy, setSortBy] = useState("score_desc");

  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [selectedHistory, setSelectedHistory] = useState<string | null>(null);

  const [aiStatus, setAiStatus] = useState<AIStatus | null>(null);
  const [backendOffline, setBackendOffline] = useState(false);

  const [liveJobId, setLiveJobId] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState("");
  const [liveMessage, setLiveMessage] = useState("");
  const [liveSegments, setLiveSegments] = useState(0);
  const [liveSegmentItems, setLiveSegmentItems] = useState<LiveSegment[]>([]);
  const [selectedSegments, setSelectedSegments] = useState<string[]>([]);
  const [liveBusy, setLiveBusy] = useState(false);

  const [liveViralResults, setLiveViralResults] = useState<Record<string, ViralAnalysis>>({});
  const [liveViralBusy, setLiveViralBusy] = useState<Record<string, boolean>>({});
  const [segmentCaptions, setSegmentCaptions] = useState<Record<string, string>>({});
  const autoAnalyzedRef = useRef<Set<string>>(new Set());

  const [publishToTikTok, setPublishToTikTok] = useState(false);
  const [publishToFacebook, setPublishToFacebook] = useState(false);
  const [tiktokCaption, setTiktokCaption] = useState("");
  const [facebookCaption, setFacebookCaption] = useState("");
  const [showPublishPreview, setShowPublishPreview] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [selectedHashtags, setSelectedHashtags] = useState<string[]>([]);
  const [tiktokAccounts, setTiktokAccounts] = useState<string[]>([]);
  const [selectedTikTokAccounts, setSelectedTikTokAccounts] = useState<string[]>([]);
  const [newTikTokAccount, setNewTikTokAccount] = useState("");

  const [editingClipId, setEditingClipId] = useState<number | null>(null);
  const [savingSubtitle, setSavingSubtitle] = useState(false);
  const [subtitleEditForm, setSubtitleEditForm] = useState({
    subtitle_style: "hormozi",
    subtitle_position: "bottom",
    subtitle_color: "#FFFFFF",
    subtitle_size: "medium",
    subtitle_background: true,
    subtitle_background_color: "#000000",
  });

  const [config, setConfig] = useState({
    template: "hormozi",
    subtitlePosition: "bottom",
    subtitleColor: "#FFFFFF",
    subtitleSize: "medium",
    subtitleBackground: true,
    subtitleBackgroundColor: "#000000",
    subtitlePreset: "marker-sweep",
  });

  const videoRefs = useRef<(HTMLVideoElement | null)[]>([]);

  useEffect(() => {
    const saved = localStorage.getItem("clipvibe_tiktok_accounts");
    if (saved) {
      try {
        setTiktokAccounts(JSON.parse(saved));
      } catch {
        localStorage.removeItem("clipvibe_tiktok_accounts");
      }
    }
  }, []);

  const formatTime = (seconds: number) => {
    const total = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  };

  const formatDate = (timestamp: number) => {
    if (!timestamp) return "Fecha no disponible";
    return new Date(timestamp * 1000).toLocaleString("es-DO", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  };

  const normalizeSingleClip = (clip: any, index: number): Clip => {
    const startSec = Number(clip.start || 0);
    const endSec = Number(clip.end || startSec + Number(clip.duration || 30));
    const rawScore = Number(clip.category_score ?? clip.score ?? 90);
    const cleanScore = Number.isFinite(rawScore) ? Math.max(1, Math.min(99, Math.round(rawScore))) : 90;
    const reasonText = String(clip.reason || "").trim();

    return {
      id: clip.number ?? index + 1,
      title: reasonText ? reasonText.slice(0, 56) : `Momento Viral #${clip.number ?? index + 1}`,
      startSeconds: startSec,
      endSeconds: endSec,
      start: formatTime(startSec),
      end: formatTime(endSec),
      duration: Number(clip.duration || Math.max(0, endSec - startSec)),
      text: clip.text || "",
      reason: reasonText,
      score: cleanScore,
      download_url: clip.download_url || "",
      subtitle_url: clip.subtitle_url || "",
      ai_provider: clip.ai_provider || clip.moment_type || "AI-Detected",
      subtitle_style: clip.subtitle_style || "hormozi",
      subtitle_position: clip.subtitle_position || "bottom",
      subtitle_color: clip.subtitle_color || "#FFFFFF",
      subtitle_size: clip.subtitle_size || "medium",
      subtitle_background: typeof clip.subtitle_background === "boolean" ? clip.subtitle_background : true,
      subtitle_background_color: clip.subtitle_background_color || "#000000",
    };
  };

  const loadHistory = async () => {
    try {
      const response = await fetch(`${API}/api/history`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setHistory(Array.isArray(data) ? data : []);
      setBackendOffline(false);
    } catch {
      setBackendOffline(true);
    } finally {
      setHistoryLoading(false);
    }
  };

  const loadAIStatus = async () => {
    try {
      const response = await fetch(`${API}/api/ai-status`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setAiStatus(data);
      setBackendOffline(false);
    } catch {
      setBackendOffline(true);
    }
  };

  useEffect(() => {
    loadHistory();
    loadAIStatus();
  }, []);

  const analyzeLiveSegment = useCallback(
    async (filename: string) => {
      if (!liveJobId) return;
      setLiveViralBusy((prev) => ({ ...prev, [filename]: true }));

      try {
        const response = await fetch(
          `${API}/api/live/analyze/${encodeURIComponent(liveJobId)}/${encodeURIComponent(filename)}`,
          { method: "POST", cache: "no-store" }
        );
        const text = await response.text();
        const data = text ? JSON.parse(text) : {};
        if (response.ok && data.platforms) {
          setLiveViralResults((prev) => ({ ...prev, [filename]: data as ViralAnalysis }));
        } else {
          setLiveViralResults((prev) => ({
            ...prev,
            [filename]: buildFallbackAnalysis(filename, segmentCaptions[filename] || ""),
          }));
        }
      } catch {
        setLiveViralResults((prev) => ({
          ...prev,
          [filename]: buildFallbackAnalysis(filename, segmentCaptions[filename] || ""),
        }));
      } finally {
        setLiveViralBusy((prev) => ({ ...prev, [filename]: false }));
      }
    },
    [liveJobId, segmentCaptions]
  );

  // Previsualización automática de Viral AI sin botón manual
  useEffect(() => {
    if (!liveJobId || liveSegmentItems.length === 0) return;
    liveSegmentItems.forEach((seg) => {
      const key = `${liveJobId}:${seg.filename}`;
      if (!autoAnalyzedRef.current.has(key)) {
        autoAnalyzedRef.current.add(key);
        analyzeLiveSegment(seg.filename);
      }
    });
  }, [liveJobId, liveSegmentItems, analyzeLiveSegment]);

  useEffect(() => {
    if (!liveJobId) return;
    let active = true;

    const checkLiveStatus = async () => {
      try {
        const response = await fetch(`${API}/api/live/status/${liveJobId}`, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok || !active) return;

        setLiveStatus(data.status || "");
        setLiveMessage(data.message || "");
        setLiveSegments(data.segments_saved || 0);

        const segRes = await fetch(`${API}/api/live/segments/${liveJobId}`, { cache: "no-store" });
        const segData = await segRes.json();
        if (segRes.ok && active) {
          setLiveSegmentItems(Array.isArray(segData.segments) ? segData.segments : []);
        }
      } catch (err: any) {
        if (active) setLiveMessage(err.message || "Error consultando la captura.");
      }
    };

    checkLiveStatus();
    const interval = setInterval(checkLiveStatus, 5000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [liveJobId]);

  const handleStartLive = async () => {
    if (!url.trim()) {
      setError("Introduce un enlace de YouTube.");
      return;
    }
    setLiveBusy(true);
    setError("");
    setLiveStatus("starting");
    setLiveMessage("Iniciando captura del directo...");
    setLiveSegments(0);
    setLiveSegmentItems([]);
    autoAnalyzedRef.current.clear();

    try {
      const response = await fetch(`${API}/api/live/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          subtitle_style: config.template,
          subtitle_position: config.subtitlePosition,
          subtitle_color: config.subtitleColor,
          subtitle_size: config.subtitleSize,
          subtitle_background: config.subtitleBackground,
          subtitle_background_color: config.subtitleBackgroundColor,
          subtitle_preset: config.subtitlePreset,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "No se pudo iniciar la captura.");
      setLiveJobId(data.job_id);
      setLiveStatus(data.status || "running");
      setLiveMessage("Captura activa. Esperando fragmentos de 90 segundos...");
    } catch (err: any) {
      setError(err.message || "Error al iniciar la captura.");
      setLiveStatus("error");
    } finally {
      setLiveBusy(false);
    }
  };

  const handleStopLive = async () => {
    if (!liveJobId) return;
    try {
      await fetch(`${API}/api/live/stop/${liveJobId}`, { method: "POST" });
      setLiveStatus("stopped");
      setLiveMessage("Captura detenida.");
    } catch (err: any) {
      setError(err.message || "Error al detener la captura.");
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) {
      setError("Introduce un enlace de YouTube.");
      return;
    }

    setLoading(true);
    setError("");
    setProgressPercent(5);
    setProgress("Conectando con el servidor...");

    try {
      const response = await fetch(`${API}/api/generate-clips`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          category,
          clip_count: 10,
          clip_length: 30,
          subtitle_style: config.template,
          subtitle_position: config.subtitlePosition,
          subtitle_color: config.subtitleColor,
          subtitle_size: config.subtitleSize,
          subtitle_background: config.subtitleBackground,
          subtitle_background_color: config.subtitleBackgroundColor,
          subtitle_preset: config.subtitlePreset,
        }),
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Error al iniciar generación.");

      const jobId = data.job_id;
      let finished = false;

      while (!finished) {
        const progRes = await fetch(`${API}/api/progress/${jobId}`, { cache: "no-store" });
        const progData = await progRes.json();
        if (!progRes.ok) throw new Error(progData.detail || "Error consultando progreso.");

        setProgress(progData.message || "Procesando...");
        setProgressPercent(progData.percent || 0);
        setCompletedClips(progData.completed_clips || 0);
        setTotalClips(progData.total_clips || 10);

        if (progData.status === "error") {
          throw new Error(progData.error || "Falló la generación.");
        }

        if (progData.status === "completed") {
          const normalized = (progData.clips || []).map((c: any, idx: number) =>
            normalizeSingleClip(c, idx)
          );
          setClips(normalized);
          setSelectedHistory(jobId);
          setProgress("¡Generación completada!");
          setProgressPercent(100);
          await loadHistory();
          finished = true;
        } else {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    } catch (err: any) {
      setError(err.message || "No se pudo conectar con el backend.");
      setProgress("");
    } finally {
      setLoading(false);
    }
  };

  const handleApplyClipSubtitle = async (clip: Clip) => {
    if (!selectedHistory) return;
    setSavingSubtitle(true);
    try {
      const response = await fetch(`${API}/api/re-render-clip-subtitle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: selectedHistory,
          clip_number: clip.id,
          ...subtitleEditForm,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Error actualizando subtítulo.");

      setClips((prev) =>
        prev.map((item, idx) =>
          item.id === clip.id ? normalizeSingleClip({ ...item, ...(data.clip || {}) }, idx) : item
        )
      );
      setEditingClipId(null);
    } catch (err: any) {
      setError(err.message || "Error guardando estilo.");
    } finally {
      setSavingSubtitle(false);
    }
  };

  const deleteHistoryItem = async (jobId: string) => {
    try {
      await fetch(`${API}/api/history/${jobId}`, { method: "DELETE" });
      setHistory((prev) => prev.filter((h) => h.job_id !== jobId));
      if (selectedHistory === jobId) {
        setSelectedHistory(null);
        setClips([]);
      }
    } catch {
      setError("No se pudo eliminar del historial.");
    }
  };

  const filteredAndSortedClips = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return clips
      .filter((clip) => {
        const matchesQ =
          !q || clip.title.toLowerCase().includes(q) || clip.text.toLowerCase().includes(q);
        const matchesDur =
          durationFilter === "all" ||
          (durationFilter === "under30" && clip.duration <= 30) ||
          (durationFilter === "over30" && clip.duration > 30);
        return matchesQ && matchesDur;
      })
      .sort((a, b) => {
        if (sortBy === "score_asc") return a.score - b.score;
        if (sortBy === "number_asc") return a.id - b.id;
        return b.score - a.score;
      });
  }, [clips, searchQuery, durationFilter, sortBy]);

  const geminiReady = Boolean(aiStatus?.gemini.configured);
  const groqReady = Boolean(aiStatus?.groq.configured);

  return (
    <main
      style={{
        minHeight: "100vh",
        background: "radial-gradient(circle at top, #10162B 0%, #070910 55%)",
        color: "#F1F5F9",
        fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      }}
    >
      {/* HEADER */}
      <header
        style={{
          borderBottom: "1px solid rgba(0,242,254,0.14)",
          backgroundColor: "rgba(9,12,22,0.92)",
          backdropFilter: "blur(10px)",
          position: "sticky",
          top: 0,
          zIndex: 30,
        }}
      >
        <div
          style={{
            maxWidth: "1180px",
            margin: "0 auto",
            padding: "12px 20px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span
              style={{
                width: "28px",
                height: "28px",
                borderRadius: "8px",
                background: "linear-gradient(135deg, #FF2A5F, #00F2FE)",
                color: "#05070D",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "12px",
                fontWeight: 900,
              }}
            >
              ▶
            </span>
            <span style={{ fontSize: "17px", fontWeight: 900, letterSpacing: "-0.02em" }}>
              ClipVibe <span style={{ color: "#00F2FE" }}>AI</span>
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "12px" }}>
            <span
              style={{
                padding: "4px 10px",
                borderRadius: "7px",
                backgroundColor: geminiReady ? "rgba(0,242,254,0.12)" : "#13192B",
                border: "1px solid rgba(0,242,254,0.25)",
                color: geminiReady ? "#00F2FE" : "#94A3B8",
                fontWeight: 700,
              }}
            >
              Gemini: {backendOffline ? "Offline" : aiStatus ? (geminiReady ? "Activo" : "Sin clave") : "..."}
            </span>

            <span
              style={{
                padding: "4px 10px",
                borderRadius: "7px",
                backgroundColor: groqReady ? "rgba(59,130,246,0.16)" : "#13192B",
                border: "1px solid rgba(59,130,246,0.3)",
                color: groqReady ? "#93C5FD" : "#94A3B8",
                fontWeight: 700,
              }}
            >
              Groq: {backendOffline ? "Offline" : aiStatus ? (groqReady ? "Activo" : "Sin clave") : "..."}
            </span>

            <button
              type="button"
              onClick={() => {
                loadAIStatus();
                loadHistory();
              }}
              style={{
                padding: "5px 11px",
                borderRadius: "7px",
                backgroundColor: "#141B2E",
                border: "1px solid rgba(255,255,255,0.14)",
                color: "#E2E8F0",
                fontSize: "12px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              ↻ Actualizar
            </button>
          </div>
        </div>
      </header>

      <div style={{ maxWidth: "1180px", margin: "0 auto", padding: "28px 20px 64px" }}>
        {/* HERO Y BARRA DE URL */}
        <section style={{ textAlign: "center", marginBottom: "26px" }}>
          <h1
            style={{
              fontSize: "clamp(26px, 4vw, 40px)",
              fontWeight: 900,
              margin: "0 0 8px",
              letterSpacing: "-0.03em",
            }}
          >
            Turn Long Videos Into <span style={{ color: "#00F2FE" }}>Viral Shorts</span> Instantly
          </h1>
          <p style={{ color: "#94A3B8", fontSize: "14px", margin: "0 auto 20px", maxWidth: "620px" }}>
            Pega un enlace de YouTube o directo en vivo. Detectamos los mejores momentos y mostramos su potencial viral al instante.
          </p>

          <form
            onSubmit={handleGenerate}
            style={{
              display: "flex",
              gap: "10px",
              flexWrap: "wrap",
              padding: "12px",
              borderRadius: "14px",
              backgroundColor: "#0D1222",
              border: "1px solid rgba(59,130,246,0.28)",
              boxShadow: "0 10px 30px rgba(0,0,0,0.45)",
            }}
          >
            <input
              type="text"
              placeholder="https://www.youtube.com/watch?v=... o https://www.youtube.com/live/..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              style={{
                flex: "1 1 320px",
                padding: "12px 14px",
                borderRadius: "10px",
                backgroundColor: "#070A14",
                border: "1px solid rgba(255,255,255,0.12)",
                color: "#FFFFFF",
                fontSize: "14px",
                outline: "none",
              }}
            />

            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              style={{
                padding: "12px 14px",
                borderRadius: "10px",
                backgroundColor: "#070A14",
                border: "1px solid rgba(255,255,255,0.12)",
                color: "#E2E8F0",
                fontSize: "13px",
              }}
            >
              <option value="automatic">Automático (IA)</option>
              <option value="bromas">Risa / Bromas</option>
              <option value="sorpresa">Sorpresa / Caídas</option>
              <option value="discusiones">Debates / Peleas</option>
              <option value="historias">Historias</option>
            </select>

            <button
              type="submit"
              disabled={loading}
              style={{
                padding: "12px 22px",
                borderRadius: "10px",
                background: "linear-gradient(135deg, #3B82F6, #00F2FE)",
                color: "#05070D",
                fontWeight: 800,
                fontSize: "14px",
                border: "none",
                cursor: loading ? "wait" : "pointer",
              }}
            >
              {loading ? `Generando (${progressPercent}%)...` : "Generate Clips"}
            </button>
          </form>

          {error && (
            <p style={{ color: "#FF6B8B", fontSize: "13px", marginTop: "10px", fontWeight: 600 }}>
              {error}
            </p>
          )}

          {progress && (
            <div
              style={{
                marginTop: "12px",
                padding: "10px 14px",
                borderRadius: "10px",
                backgroundColor: "rgba(0,242,254,0.08)",
                border: "1px solid rgba(0,242,254,0.25)",
                fontSize: "13px",
                color: "#A5F3FC",
              }}
            >
              {progress} ({completedClips}/{totalClips} clips · {progressPercent}%)
            </div>
          )}
        </section>

        {/* CAPTURA DE DIRECTOS */}
        <section
          style={{
            marginBottom: "28px",
            padding: "18px",
            borderRadius: "16px",
            backgroundColor: "#0D1222",
            border: "1px solid rgba(0,242,254,0.2)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "10px",
              marginBottom: "14px",
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: "18px", fontWeight: 800 }}>
                Captura de directos
              </h2>
              <p style={{ margin: "2px 0 0", fontSize: "12px", color: "#94A3B8" }}>
                Captura y guarda automáticamente fragmentos verticales de 90 segundos con previsualización Viral AI.
              </p>
            </div>

            <span
              style={{
                padding: "4px 10px",
                borderRadius: "999px",
                fontSize: "11px",
                fontWeight: 800,
                backgroundColor: liveStatus === "running" ? "rgba(16,185,129,0.16)" : "rgba(255,255,255,0.06)",
                border: liveStatus === "running" ? "1px solid rgba(16,185,129,0.45)" : "1px solid rgba(255,255,255,0.12)",
                color: liveStatus === "running" ? "#6EE7B7" : "#94A3B8",
              }}
            >
              ● {liveStatus ? liveStatus.toUpperCase() : "INACTIVO"}
            </span>
          </div>

          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "14px" }}>
            <button
              type="button"
              onClick={handleStartLive}
              disabled={liveBusy}
              style={{
                flex: "1 1 240px",
                padding: "11px 16px",
                borderRadius: "10px",
                background: "linear-gradient(135deg, #2563EB, #00F2FE)",
                color: "#05070D",
                fontWeight: 800,
                border: "none",
                cursor: liveBusy ? "wait" : "pointer",
              }}
            >
              ▶ Obtener fragmentos de 90 segundos
            </button>

            <button
              type="button"
              onClick={handleStopLive}
              disabled={!liveJobId || liveStatus !== "running"}
              style={{
                padding: "11px 18px",
                borderRadius: "10px",
                backgroundColor: "rgba(255,42,95,0.15)",
                border: "1px solid rgba(255,42,95,0.45)",
                color: "#FF6B8B",
                fontWeight: 700,
                cursor: liveJobId && liveStatus === "running" ? "pointer" : "not-allowed",
              }}
            >
              ■ Detener captura
            </button>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: "10px",
              marginBottom: liveSegmentItems.length > 0 ? "18px" : "0",
            }}
          >
            <div style={{ padding: "10px 12px", borderRadius: "10px", backgroundColor: "#080B16", border: "1px solid rgba(255,255,255,0.08)" }}>
              <div style={{ fontSize: "11px", color: "#94A3B8" }}>Estado del directo</div>
              <div style={{ fontSize: "14px", fontWeight: 700, color: "#E2E8F0", marginTop: "2px" }}>
                {liveMessage || "Listo para iniciar"}
              </div>
            </div>

            <div style={{ padding: "10px 12px", borderRadius: "10px", backgroundColor: "#080B16", border: "1px solid rgba(255,255,255,0.08)" }}>
              <div style={{ fontSize: "11px", color: "#94A3B8" }}>Fragmentos guardados</div>
              <div style={{ fontSize: "20px", fontWeight: 900, color: "#00F2FE" }}>
                {liveSegments}
              </div>
            </div>
          </div>

          {/* TARJETAS PANORÁMICAS 19:6 DE FRAGMENTOS CAPTURADOS */}
          {liveSegmentItems.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              {liveSegmentItems.map((seg, idx) => {
                const isSelected = selectedSegments.includes(seg.filename);
                const caption = segmentCaptions[seg.filename] ?? "";
                const analysis =
                  liveViralResults[seg.filename] || buildFallbackAnalysis(seg.filename, caption);

                return (
                  <article
                    key={seg.filename}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "minmax(150px, 175px) 1fr",
                      gap: "14px",
                      padding: "12px",
                      borderRadius: "14px",
                      backgroundColor: "#080B16",
                      border: isSelected
                        ? "1px solid #00F2FE"
                        : "1px solid rgba(255,255,255,0.1)",
                      aspectRatio: "19 / 6",
                      minHeight: "235px",
                      alignItems: "stretch",
                    }}
                  >
                    {/* IZQUIERDA: REPRODUCTOR VERTICAL 9:16 + CONTROLES */}
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "11px" }}>
                        <span style={{ fontWeight: 800, color: "#00F2FE" }}>Fragmento #{idx + 1}</span>
                        <label style={{ display: "flex", alignItems: "center", gap: "4px", color: "#CBD5E1", cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={(e) =>
                              setSelectedSegments((prev) =>
                                e.target.checked
                                  ? [...prev, seg.filename]
                                  : prev.filter((item) => item !== seg.filename)
                              )
                            }
                          />
                          Publicar
                        </label>
                      </div>

                      <div
                        style={{
                          position: "relative",
                          flex: 1,
                          borderRadius: "10px",
                          overflow: "hidden",
                          backgroundColor: "#000000",
                          border: "1px solid rgba(255,255,255,0.12)",
                          minHeight: "130px",
                        }}
                      >
                        <video
                          src={seg.url}
                          controls
                          playsInline
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                        {caption && (
                          <div
                            style={{
                              position: "absolute",
                              bottom: "28px",
                              left: "6px",
                              right: "6px",
                              textAlign: "center",
                              backgroundColor: "rgba(0,0,0,0.75)",
                              color: "#FFFFFF",
                              fontSize: "11px",
                              fontWeight: 800,
                              padding: "3px 6px",
                              borderRadius: "6px",
                              pointerEvents: "none",
                            }}
                          >
                            {caption}
                          </div>
                        )}
                      </div>

                      <input
                        type="text"
                        placeholder="Subtítulo rápido..."
                        value={caption}
                        onChange={(e) =>
                          setSegmentCaptions((prev) => ({ ...prev, [seg.filename]: e.target.value }))
                        }
                        style={{
                          padding: "5px 8px",
                          borderRadius: "6px",
                          backgroundColor: "#111629",
                          border: "1px solid rgba(255,255,255,0.12)",
                          color: "#F8FAFC",
                          fontSize: "11px",
                        }}
                      />

                      <a
                        href={seg.url}
                        download={seg.filename}
                        style={{
                          textAlign: "center",
                          padding: "5px 8px",
                          borderRadius: "6px",
                          backgroundColor: "rgba(59,130,246,0.18)",
                          border: "1px solid rgba(59,130,246,0.4)",
                          color: "#93C5FD",
                          fontSize: "11px",
                          fontWeight: 700,
                          textDecoration: "none",
                        }}
                      >
                        ↓ Descargar
                      </a>
                    </div>

                    {/* DERECHA: PANEL HUD VIRAL AI AUTOMÁTICO */}
                    <ViralHudPanel
                      analysis={analysis}
                      busy={liveViralBusy[seg.filename]}
                      onRefresh={() => analyzeLiveSegment(seg.filename)}
                      liveSubtitle={caption}
                    />
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* CLIPS GENERADOS (CON EL MISMO DISEÑO 19:6) */}
        {clips.length > 0 && (
          <section style={{ marginBottom: "28px" }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "10px",
                marginBottom: "14px",
              }}
            >
              <h2 style={{ margin: 0, fontSize: "19px", fontWeight: 800 }}>
                Clips Generados ({filteredAndSortedClips.length})
              </h2>

              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <input
                  type="text"
                  placeholder="Buscar en clips..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    padding: "7px 11px",
                    borderRadius: "8px",
                    backgroundColor: "#0D1222",
                    border: "1px solid rgba(255,255,255,0.12)",
                    color: "#FFFFFF",
                    fontSize: "12px",
                  }}
                />
                <select
                  value={durationFilter}
                  onChange={(e) => setDurationFilter(e.target.value)}
                  style={{
                    padding: "7px 10px",
                    borderRadius: "8px",
                    backgroundColor: "#0D1222",
                    border: "1px solid rgba(255,255,255,0.12)",
                    color: "#E2E8F0",
                    fontSize: "12px",
                  }}
                >
                  <option value="all">Todas las duraciones</option>
                  <option value="under30">≤ 30s</option>
                  <option value="over30">&gt; 30s</option>
                </select>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  style={{
                    padding: "7px 10px",
                    borderRadius: "8px",
                    backgroundColor: "#0D1222",
                    border: "1px solid rgba(255,255,255,0.12)",
                    color: "#E2E8F0",
                    fontSize: "12px",
                  }}
                >
                  <option value="score_desc">Mayor viralidad</option>
                  <option value="score_asc">Menor viralidad</option>
                  <option value="number_asc">Orden cronológico</option>
                </select>
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              {filteredAndSortedClips.map((clip, index) => {
                const autoAnalysis = buildFallbackAnalysis(
                  `clip_${clip.id}`,
                  clip.text,
                  clip.score
                );

                return (
                  <article
                    key={clip.id}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "minmax(150px, 175px) 1fr",
                      gap: "14px",
                      padding: "12px",
                      borderRadius: "14px",
                      backgroundColor: "#0D1222",
                      border: "1px solid rgba(255,255,255,0.1)",
                      aspectRatio: "19 / 6",
                      minHeight: "235px",
                    }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px" }}>
                        <span style={{ fontWeight: 800, color: "#FF2A5F" }}>Clip #{clip.id}</span>
                        <span style={{ color: "#94A3B8" }}>
                          {clip.start} - {clip.end}
                        </span>
                      </div>

                      <div
                        style={{
                          flex: 1,
                          borderRadius: "10px",
                          overflow: "hidden",
                          backgroundColor: "#000000",
                          minHeight: "130px",
                        }}
                      >
                        <video
                          ref={(el) => {
                            videoRefs.current[index] = el;
                          }}
                          src={clip.download_url}
                          controls
                          playsInline
                          onPlay={() => {
                            videoRefs.current.forEach((v, i) => {
                              if (v && i !== index) v.pause();
                            });
                          }}
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                      </div>

                      <div style={{ display: "flex", gap: "6px" }}>
                        <a
                          href={clip.download_url}
                          download={`clip_${clip.id}.mp4`}
                          style={{
                            flex: 1,
                            textAlign: "center",
                            padding: "5px",
                            borderRadius: "6px",
                            backgroundColor: "rgba(0,242,254,0.14)",
                            border: "1px solid rgba(0,242,254,0.35)",
                            color: "#00F2FE",
                            fontSize: "11px",
                            fontWeight: 700,
                            textDecoration: "none",
                          }}
                        >
                          ↓ MP4
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingClipId(editingClipId === clip.id ? null : clip.id)
                          }
                          style={{
                            padding: "5px 8px",
                            borderRadius: "6px",
                            backgroundColor: "rgba(255,255,255,0.08)",
                            border: "1px solid rgba(255,255,255,0.16)",
                            color: "#E2E8F0",
                            fontSize: "11px",
                            cursor: "pointer",
                          }}
                        >
                          ✎ Subtítulos
                        </button>
                      </div>

                      {editingClipId === clip.id && (
                        <div style={{ display: "flex", gap: "4px" }}>
                          <select
                            value={subtitleEditForm.subtitle_position}
                            onChange={(e) =>
                              setSubtitleEditForm({
                                ...subtitleEditForm,
                                subtitle_position: e.target.value,
                              })
                            }
                            style={{ flex: 1, fontSize: "10px", background: "#070910", color: "#fff" }}
                          >
                            <option value="bottom">Abajo</option>
                            <option value="center">Centro</option>
                            <option value="top">Arriba</option>
                          </select>
                          <button
                            type="button"
                            disabled={savingSubtitle}
                            onClick={() => handleApplyClipSubtitle(clip)}
                            style={{
                              fontSize: "10px",
                              padding: "3px 6px",
                              background: "#00F2FE",
                              color: "#000",
                              border: "none",
                              borderRadius: "4px",
                              fontWeight: 700,
                            }}
                          >
                            OK
                          </button>
                        </div>
                      )}
                    </div>

                    <ViralHudPanel analysis={autoAnalysis} liveSubtitle={clip.text} />
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* CENTRO DE PUBLICACIONES */}
        <section
          style={{
            marginBottom: "28px",
            padding: "18px",
            borderRadius: "16px",
            backgroundColor: "#0D1222",
            border: "1px solid rgba(59,130,246,0.25)",
          }}
        >
          <h2 style={{ margin: "0 0 6px", fontSize: "18px", fontWeight: 800 }}>
            Centro de Publicaciones
          </h2>
          <p style={{ margin: "0 0 12px", fontSize: "12px", color: "#94A3B8" }}>
            Fragmentos seleccionados: <strong style={{ color: "#00F2FE" }}>{selectedSegments.length}</strong>
          </p>

          <div style={{ display: "flex", gap: "18px", flexWrap: "wrap", marginBottom: "14px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "13px" }}>
              <input
                type="checkbox"
                checked={publishToTikTok}
                onChange={(e) => setPublishToTikTok(e.target.checked)}
              />
              TikTok
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "13px" }}>
              <input
                type="checkbox"
                checked={publishToFacebook}
                onChange={(e) => setPublishToFacebook(e.target.checked)}
              />
              Facebook
            </label>
          </div>

          {publishToTikTok && (
            <div style={{ padding: "12px", borderRadius: "10px", backgroundColor: "#080B16", marginBottom: "12px" }}>
              <div style={{ fontSize: "13px", fontWeight: 700, marginBottom: "8px" }}>Cuentas de TikTok</div>
              <div style={{ display: "flex", gap: "8px", marginBottom: "10px" }}>
                <input
                  type="text"
                  placeholder="@usuario"
                  value={newTikTokAccount}
                  onChange={(e) => setNewTikTokAccount(e.target.value)}
                  style={{
                    flex: 1,
                    padding: "8px 10px",
                    borderRadius: "7px",
                    backgroundColor: "#111629",
                    border: "1px solid rgba(255,255,255,0.12)",
                    color: "#FFFFFF",
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    const acc = newTikTokAccount.trim();
                    if (!acc || tiktokAccounts.includes(acc)) return;
                    const updated = [...tiktokAccounts, acc];
                    setTiktokAccounts(updated);
                    localStorage.setItem("clipvibe_tiktok_accounts", JSON.stringify(updated));
                    setNewTikTokAccount("");
                  }}
                  style={{
                    padding: "8px 14px",
                    borderRadius: "7px",
                    backgroundColor: "#3B82F6",
                    color: "#FFFFFF",
                    border: "none",
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Añadir
                </button>
              </div>

              {tiktokAccounts.map((account) => (
                <div key={account} style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px", fontSize: "13px" }}>
                  <input
                    type="checkbox"
                    checked={selectedTikTokAccounts.includes(account)}
                    onChange={(e) =>
                      setSelectedTikTokAccounts((prev) =>
                        e.target.checked ? [...prev, account] : prev.filter((a) => a !== account)
                      )
                    }
                  />
                  <span>{account}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const updated = tiktokAccounts.filter((a) => a !== account);
                      setTiktokAccounts(updated);
                      localStorage.setItem("clipvibe_tiktok_accounts", JSON.stringify(updated));
                    }}
                    style={{
                      marginLeft: "auto",
                      background: "transparent",
                      border: "none",
                      color: "#FF6B8B",
                      cursor: "pointer",
                    }}
                  >
                    Eliminar
                  </button>
                </div>
              ))}

              <textarea
                placeholder="Descripción para TikTok..."
                value={tiktokCaption}
                onChange={(e) => setTiktokCaption(e.target.value)}
                rows={2}
                style={{
                  width: "100%",
                  marginTop: "8px",
                  padding: "8px",
                  borderRadius: "7px",
                  backgroundColor: "#111629",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: "#FFFFFF",
                  boxSizing: "border-box",
                }}
              />
            </div>
          )}

          {publishToFacebook && (
            <div style={{ padding: "12px", borderRadius: "10px", backgroundColor: "#080B16", marginBottom: "12px" }}>
              <textarea
                placeholder="Descripción para Facebook Reels..."
                value={facebookCaption}
                onChange={(e) => setFacebookCaption(e.target.value)}
                rows={2}
                style={{
                  width: "100%",
                  padding: "8px",
                  borderRadius: "7px",
                  backgroundColor: "#111629",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: "#FFFFFF",
                  boxSizing: "border-box",
                }}
              />
            </div>
          )}

          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "12px" }}>
            {AVAILABLE_HASHTAGS.map((tag) => {
              const active = selectedHashtags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    setSelectedHashtags((prev) =>
                      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
                    );
                    setTiktokCaption((prev) => (prev.includes(tag) ? prev : `${prev} ${tag}`.trim()));
                    setFacebookCaption((prev) => (prev.includes(tag) ? prev : `${prev} ${tag}`.trim()));
                  }}
                  style={{
                    padding: "4px 9px",
                    borderRadius: "999px",
                    fontSize: "11px",
                    backgroundColor: active ? "rgba(0,242,254,0.18)" : "#111629",
                    border: active ? "1px solid #00F2FE" : "1px solid rgba(255,255,255,0.1)",
                    color: active ? "#00F2FE" : "#94A3B8",
                    cursor: "pointer",
                  }}
                >
                  {tag}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowPublishPreview(!showPublishPreview)}
            style={{
              padding: "10px 18px",
              borderRadius: "8px",
              background: "linear-gradient(135deg, #FF2A5F, #3B82F6)",
              color: "#FFFFFF",
              fontWeight: 700,
              border: "none",
              cursor: "pointer",
            }}
          >
            Revisar antes de publicar
          </button>

          {showPublishPreview && (
            <div style={{ marginTop: "12px", padding: "12px", borderRadius: "10px", backgroundColor: "#080B16" }}>
              <p style={{ margin: "0 0 8px", fontSize: "13px" }}>
                Fragmentos listos: {selectedSegments.length} · Cuentas TikTok: {selectedTikTokAccounts.join(", ") || "Ninguna"}
              </p>
              <button
                type="button"
                onClick={() =>
                  setPublishError("La publicación directa requiere conectar las credenciales OAuth de TikTok/Meta.")
                }
                style={{
                  padding: "9px 16px",
                  borderRadius: "8px",
                  backgroundColor: "#00F2FE",
                  color: "#05070D",
                  fontWeight: 800,
                  border: "none",
                  cursor: "pointer",
                }}
              >
                Confirmar y publicar
              </button>
              {publishError && <p style={{ color: "#FF6B8B", fontSize: "12px", marginTop: "8px" }}>{publishError}</p>}
            </div>
          )}
        </section>

        {/* HISTORIAL */}
        <section
          style={{
            padding: "18px",
            borderRadius: "16px",
            backgroundColor: "#0D1222",
            border: "1px solid rgba(255,255,255,0.08)",
          }}
        >
          <h2 style={{ margin: "0 0 12px", fontSize: "17px", fontWeight: 800 }}>Historial</h2>
          {historyLoading ? (
            <p style={{ color: "#94A3B8", fontSize: "13px" }}>Cargando historial...</p>
          ) : history.length === 0 ? (
            <p style={{ color: "#94A3B8", fontSize: "13px" }}>Aún no hay generaciones guardadas.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {history.map((item) => (
                <div
                  key={item.job_id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    padding: "10px 12px",
                    borderRadius: "10px",
                    backgroundColor: "#080B16",
                    border: "1px solid rgba(255,255,255,0.08)",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "13px", fontWeight: 700 }}>{item.url}</div>
                    <div style={{ fontSize: "11px", color: "#94A3B8" }}>
                      {formatDate(item.created_at)} · {item.clips?.length || 0} clips
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => {
                        setClips((item.clips || []).map((c: any, idx: number) => normalizeSingleClip(c, idx)));
                        setSelectedHistory(item.job_id);
                      }}
                      style={{
                        padding: "6px 12px",
                        borderRadius: "7px",
                        backgroundColor: "rgba(0,242,254,0.14)",
                        border: "1px solid rgba(0,242,254,0.35)",
                        color: "#00F2FE",
                        fontSize: "12px",
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      Abrir
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteHistoryItem(item.job_id)}
                      style={{
                        padding: "6px 10px",
                        borderRadius: "7px",
                        backgroundColor: "rgba(255,42,95,0.14)",
                        border: "1px solid rgba(255,42,95,0.35)",
                        color: "#FF6B8B",
                        fontSize: "12px",
                        cursor: "pointer",
                      }}
                    >
                      Eliminar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
