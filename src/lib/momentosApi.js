// Cliente do endpoint local /api/momentos/* (melhores momentos — ver momentos.js).
import { useCallback, useEffect, useState } from 'react';

async function json(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Falha na requisição');
  return data;
}

const post = (url, body) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {}),
}).then(json);

const del = (url) => fetch(url, { method: 'DELETE' }).then(json);

const enc = encodeURIComponent;

export const momentosApi = {
  status: () => fetch('/api/momentos').then(json),
  capture: () => post('/api/momentos/capturar'),
  setCameras: (ids) => post('/api/momentos/cameras', { ids }),
  assign: (payload) => post('/api/momentos/atribuir', payload),
  render: (id) => post(`/api/momentos/${enc(id)}/video`),
  remove: (id) => del(`/api/momentos/${enc(id)}`),
  removeClip: (id, clipId) => del(`/api/momentos/${enc(id)}/clips/${enc(clipId)}`),
  clipUrl: (id, clipId) => `/api/momentos/${enc(id)}/clips/${enc(clipId)}/arquivo`,
  clipDownloadUrl: (id, clipId) => `/api/momentos/${enc(id)}/clips/${enc(clipId)}/arquivo?baixar=1`,
  team: (id) => fetch(`/api/momentos/${enc(id)}/equipe`).then(json),
  qr: (id) => fetch(`/api/momentos/${enc(id)}/qr`).then(json),
  videoUrl: (id, stamp) => `/api/momentos/${enc(id)}/video?v=${stamp || ''}`,
  downloadUrl: (id) => `/api/momentos/${enc(id)}/video?baixar=1`,
};

// Quantos momentos (apertos do botão) — cada aperto vira um clipe por câmera.
export const momentCount = (clips = []) => new Set(clips.map((c) => c.pressAt)).size;

// Liga/desliga uma câmera na seleção do botão Momento.
export function toggleCamera(cameras, id) {
  const ids = cameras.filter((c) => (c.id === id ? !c.selected : c.selected)).map((c) => c.id);
  return momentosApi.setCameras(ids);
}

// Estado do servidor, reconsultado sozinho: rápido enquanto um clipe está
// saindo ou um vídeo está sendo montado, devagar no resto do tempo.
export function useMomentos() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const refresh = useCallback(() => momentosApi.status()
    .then((d) => { setData(d); setError(null); return d; })
    .catch((err) => { setError(err.message); return null; }), []);

  const busy = !!data && (data.capturing > 0
    || data.games?.some((g) => ['queued', 'rendering'].includes(g.video?.state)));

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, busy ? 1500 : 8000);
    return () => clearInterval(t);
  }, [refresh, busy]);

  return { data, error, refresh };
}
