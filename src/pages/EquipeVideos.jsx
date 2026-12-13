import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { momentosApi } from '../lib/momentosApi.js';
import './Momentos.css';

// Página que o QR code abre no celular do cliente: o vídeo da equipe e os
// clipes, para assistir e baixar. Só leitura — nada de apagar ou editar.
export default function EquipeVideos() {
  const { id } = useParams();
  const [team, setTeam] = useState(null);
  const [error, setError] = useState(null);

  const rendering = ['queued', 'rendering'].includes(team?.video?.state);

  useEffect(() => {
    let alive = true;
    const load = () => momentosApi.team(id)
      .then((t) => { if (alive) { setTeam(t); setError(null); } })
      .catch((err) => { if (alive) setError(err.message); });
    load();
    // Enquanto o vídeo é montado, a página se atualiza sozinha.
    const t = setInterval(load, rendering ? 3000 : 30000);
    return () => { alive = false; clearInterval(t); };
  }, [id, rendering]);

  useEffect(() => {
    if (team) document.title = `${team.title} · ${team.teamName}`;
  }, [team]);

  if (error && !team) {
    return <div className="eq-page"><div className="mm-error">Não encontrei esses vídeos. Eles podem ter sido apagados.</div></div>;
  }
  if (!team) return <div className="eq-page"><p className="mm-muted">Carregando…</p></div>;

  const v = team.video || {};
  const moments = [...new Set(team.clips.map((c) => c.pressAt))];
  const date = (team.date || '').split('-').reverse().join('/');
  const time = Number.isFinite(team.timeSeconds)
    ? `${String(Math.floor(team.timeSeconds / 60)).padStart(2, '0')}:${String(team.timeSeconds % 60).padStart(2, '0')}`
    : null;

  return (
    <div className="eq-page">
      <header className="eq-head">
        <div className="eq-kicker">{team.title}</div>
        <h1>{team.teamName}</h1>
        <div className="mm-meta">{[date, team.roomName, time && `tempo ${time}`].filter(Boolean).join(' · ')}</div>
      </header>

      <section className="eq-block">
        {v.state === 'ready' ? (
          <>
            <video className="eq-video" src={momentosApi.videoUrl(team.id, v.renderedAt)} controls playsInline preload="metadata" />
            <a className="mm-primary eq-download" href={momentosApi.downloadUrl(team.id)}>⬇ Baixar o vídeo</a>
          </>
        ) : rendering ? (
          <p className="mm-muted">O vídeo está sendo montado… esta página atualiza sozinha.</p>
        ) : (
          <p className="mm-muted">O vídeo completo ainda não foi gerado. Os clipes estão abaixo.</p>
        )}
      </section>

      {team.clips.length > 0 && (
        <section className="eq-block">
          <h2 className="mm-h2">Clipes</h2>
          {team.clips.map((c) => (
            <figure key={c.id} className="eq-clip">
              <video src={`${momentosApi.clipUrl(team.id, c.id)}#t=${c.offset}`} controls playsInline preload="metadata" />
              <figcaption>
                <span>Momento {moments.indexOf(c.pressAt) + 1} · {c.camName}</span>
                <a className="mm-secondary" href={momentosApi.clipDownloadUrl(team.id, c.id)}>⬇ Baixar</a>
              </figcaption>
            </figure>
          ))}
        </section>
      )}

      <p className="mm-muted eq-foot">
        No iPhone: depois de baixar, abra o arquivo e toque em compartilhar → “Salvar vídeo” para ir para a galeria.
      </p>
    </div>
  );
}
