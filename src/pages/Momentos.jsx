import { useEffect, useState } from 'react';
import { momentosApi, momentCount, toggleCamera, useMomentos } from '../lib/momentosApi.js';
import { lendasApi } from '../lib/lendasApi.js';
import './Momentos.css';

// Aba Momentos: câmeras, clipes do jogo atual e os vídeos de cada equipe.
// standalone = a página /videos, para outro computador da rede
// (http://IP:5757/videos): mesma tela, sem a nav com os controles da sala.
export default function Momentos({ standalone = false }) {
  const { data, error, refresh } = useMomentos();

  useEffect(() => {
    if (!standalone) return undefined;
    const old = document.title;
    document.title = 'Melhores momentos';
    return () => { document.title = old; };
  }, [standalone]);

  const page = (children) => (
    <div className={`mm-page${standalone ? ' standalone' : ''}`}>{children}</div>
  );

  if (error && !data) return page(<div className="mm-error">Servidor fora: {error}</div>);
  if (!data) return page(<p className="mm-muted">Carregando…</p>);
  if (!data.configured) {
    return (
      <div className="mm-page">
        <h1>Melhores momentos</h1>
        <div className="mm-card">
          <p>Ainda não configurado. Copie <code>momentos-config.example.json</code> para{' '}
            <code>momentos-config.json</code>, coloque o endereço RTSP das câmeras e reinicie o servidor.</p>
          <p className="mm-muted">Passo a passo em <code>docs/MELHORES-MOMENTOS.md</code>.</p>
        </div>
      </div>
    );
  }

  return page(
    <>
      <div className="mm-title-row">
        <h1>Melhores momentos</h1>
        {!standalone && <NetworkLink />}
      </div>
      <p className="mm-muted">
        O botão <strong>★ Momento</strong> grava os últimos {data.preSeconds}s (+{data.postSeconds}s depois) de cada câmera.
        No <strong>Finalizar jogo</strong> os clipes vão para a equipe.
        {data.retentionDays > 0 && <> Vídeos somem sozinhos depois de {data.retentionDays} dias.</>}
      </p>
      {error && <div className="mm-error">{error}</div>}

      <Cameras cameras={data.cameras} refresh={refresh} />
      <Pending pending={data.pending} capturing={data.capturing} refresh={refresh} />

      <h2 className="mm-h2">Vídeos das equipes</h2>
      {data.games.length === 0
        ? <p className="mm-muted">Nenhuma equipe com momentos ainda.</p>
        : data.games.map((g) => <GameCard key={g.id} game={g} refresh={refresh} />)}
    </>,
  );
}

// Endereço da página /videos para abrir no outro PC. O IP vem do servidor e é
// relido a cada 30s (DHCP pode trocar). Clicar copia.
function NetworkLink() {
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => fetch('/api/network').then((r) => r.json())
      .then((d) => { if (alive && d.ips?.length) setUrl(`http://${d.ips[0]}:${d.webPort}/videos`); })
      .catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  if (!url) return null;
  const copy = () => navigator.clipboard?.writeText(url).then(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }).catch(() => {});

  return (
    <button type="button" className="nav-address mm-net" onClick={copy} title="Abra no outro PC da rede (clique para copiar)">
      <span className="nav-address-label">{copied ? 'copiado!' : 'vídeos na rede'}</span>
      <span className="nav-address-url">{url.replace('http://', '')}</span>
    </button>
  );
}

// Clicar marca/desmarca a câmera no botão Momento (mesma escolha do ▾ da nav).
function Cameras({ cameras, refresh }) {
  if (!cameras.length) return <div className="mm-card mm-muted">Nenhuma câmera ativa no momentos-config.json.</div>;
  async function toggle(id) {
    try { await toggleCamera(cameras, id); } catch (err) { alert(err.message); }
    refresh();
  }
  return (
    <>
      <div className="mm-cams-label">Câmeras que o ★ Momento grava (clique para marcar ou desmarcar):</div>
      <div className="mm-cams">
        {cameras.map((c) => (
          <button type="button" key={c.id} onClick={() => toggle(c.id)}
            className={`mm-cam ${c.state}${c.selected ? ' selected' : ''}`}
            title={c.lastError || (c.selected ? 'Selecionada — clique para tirar' : 'Clique para gravar esta câmera')}>
            <span className="mm-check">{c.selected ? '✓' : ''}</span>
            <span className="mm-dot" />
            <span className="mm-cam-name">{c.name}</span>
            <span className="mm-cam-state">
              {c.state === 'gravando' ? `buffer ${c.bufferedSeconds}s` : c.state}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

// Agrupa por aperto do botão: um momento = um clipe de cada câmera.
function groupByMoment(clips) {
  const groups = new Map();
  for (const c of clips) {
    if (!groups.has(c.pressAt)) groups.set(c.pressAt, []);
    groups.get(c.pressAt).push(c);
  }
  return [...groups.entries()];
}

const clock = (ms) => new Date(ms).toLocaleTimeString('pt-BR');

function ClipGrid({ gameId, clips, refresh }) {
  async function drop(clip) {
    if (!confirm(`Apagar o clipe de ${clip.camName} (${clock(clip.pressAt)})?`)) return;
    try { await momentosApi.removeClip(gameId, clip.id); } catch (err) { alert(err.message); }
    refresh();
  }
  return groupByMoment(clips).map(([pressAt, list], i) => (
    <div key={pressAt} className="mm-moment">
      <div className="mm-moment-head">Momento {i + 1} · {clock(pressAt)}</div>
      <div className="mm-clips">
        {list.map((c) => (
          <figure key={c.id} className="mm-clip">
            <video src={`${momentosApi.clipUrl(gameId, c.id)}#t=${c.offset}`} controls preload="metadata" />
            <figcaption>
              <span>{c.camName}</span>
              <button type="button" className="mm-link danger" onClick={() => drop(c)}>apagar</button>
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  ));
}

function Pending({ pending, capturing, refresh }) {
  const [assigning, setAssigning] = useState(false);
  const clips = pending?.clips || [];
  const n = momentCount(clips);

  async function discard() {
    if (!confirm(`Apagar os ${n} momento(s) do jogo atual?`)) return;
    try { await momentosApi.remove('pendente'); } catch (err) { alert(err.message); }
    refresh();
  }

  return (
    <section className="mm-card">
      <div className="mm-card-head">
        <h2>Jogo atual {n > 0 && <span className="mm-pill">{n} momento(s)</span>}</h2>
        {capturing > 0 && <span className="mm-pill live">gravando clipe…</span>}
      </div>
      {n === 0 ? (
        <p className="mm-muted">Nenhum momento ainda. Aperte ★ Momento durante o jogo.</p>
      ) : (
        <>
          <ClipGrid gameId="pendente" clips={clips} refresh={refresh} />
          <div className="mm-actions">
            <button type="button" className="mm-secondary danger" onClick={discard}>Apagar todos</button>
            <button type="button" className="mm-primary" onClick={() => setAssigning(true)}>Passar para uma equipe</button>
          </div>
        </>
      )}
      {assigning && <AssignModal close={() => setAssigning(false)} refresh={refresh} />}
    </section>
  );
}

// Para quando o jogo não passou pelo Finalizar jogo: escolhe a equipe do dia
// (agenda da financas-lendas) ou digita um nome.
function AssignModal({ close, refresh }) {
  const [teams, setTeams] = useState([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    lendasApi.teams().then(setTeams).catch(() => setTeams([]));
  }, []);

  async function assign(payload) {
    setBusy(true);
    setErr(null);
    try {
      await momentosApi.assign(payload);
      refresh();
      close();
    } catch (e) {
      setErr(e.message);
      setBusy(false);
    }
  }

  return (
    <div className="mm-overlay" onClick={close}>
      <div className="mm-modal" onClick={(e) => e.stopPropagation()}>
        <header className="mm-modal-head">
          <h2>Passar momentos para…</h2>
          <button type="button" className="mm-close" onClick={close} aria-label="Fechar">×</button>
        </header>
        {err && <div className="mm-error">{err}</div>}
        <ul className="mm-team-list">
          {teams.map((t) => (
            <li key={t.id}>
              <button type="button" disabled={busy} className="mm-team" onClick={() => assign({
                sessionId: t.id, teamName: t.customerName || 'Equipe', date: t.date,
                startTime: t.startTime, roomName: t.roomName,
              })}>
                <span className="mm-team-time">{t.startTime || '—'}</span>
                <span className="mm-team-name">{t.customerName || 'Sem nome'}</span>
                <span>›</span>
              </button>
            </li>
          ))}
        </ul>
        <form className="mm-manual" onSubmit={(e) => { e.preventDefault(); if (name.trim()) assign({ teamName: name.trim() }); }}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ou digite o nome da equipe" />
          <button type="submit" className="mm-primary" disabled={busy || !name.trim()}>Salvar</button>
        </form>
      </div>
    </div>
  );
}

const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const fmtDate = (iso) => (iso || '').split('-').reverse().join('/');
const fmtSize = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

// QR code da página da equipe (/videos/<id>) para o cliente abrir no celular.
export function QrModal({ game, close }) {
  const [qr, setQr] = useState(null);
  const [err, setErr] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    momentosApi.qr(game.id).then(setQr).catch((e) => setErr(e.message));
  }, [game.id]);

  const copy = () => navigator.clipboard?.writeText(qr.url).then(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }).catch(() => {});

  return (
    <div className="mm-overlay" onClick={close}>
      <div className="mm-modal mm-qr-modal" onClick={(e) => e.stopPropagation()}>
        <header className="mm-modal-head">
          <h2>{game.teamName}</h2>
          <button type="button" className="mm-close" onClick={close} aria-label="Fechar">×</button>
        </header>
        {err && <div className="mm-error">{err}</div>}
        {qr && (
          <div className="mm-qr">
            {/* SVG gerado pelo nosso servidor (pacote qrcode), não vem do usuário. */}
            <div className="mm-qr-code" dangerouslySetInnerHTML={{ __html: qr.svg }} />
            <p>Aponte a câmera do celular para baixar o vídeo e os clipes.</p>
            <p className="mm-muted">O celular precisa estar no Wi-Fi daqui.</p>
            <button type="button" className="mm-link" onClick={copy}>{copied ? 'copiado!' : qr.url}</button>
          </div>
        )}
        {!qr && !err && <p className="mm-muted mm-qr">Gerando…</p>}
      </div>
    </div>
  );
}

function GameCard({ game, refresh }) {
  const [watch, setWatch] = useState(false);
  const [showClips, setShowClips] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const v = game.video || { state: 'none' };
  const n = momentCount(game.clips);
  const working = v.state === 'queued' || v.state === 'rendering';

  async function render() {
    try { await momentosApi.render(game.id); } catch (err) { alert(err.message); }
    refresh();
  }
  async function remove() {
    if (!confirm(`Apagar TODOS os momentos e o vídeo de "${game.teamName}"? Não dá para desfazer.`)) return;
    try { await momentosApi.remove(game.id); } catch (err) { alert(err.message); }
    refresh();
  }

  return (
    <section className="mm-card">
      <div className="mm-card-head">
        <div>
          <h2>{game.teamName}</h2>
          <div className="mm-meta">
            {fmtDate(game.date)}{game.startTime && ` · ${game.startTime}`}{game.roomName && ` · ${game.roomName}`}
            {Number.isFinite(game.timeSeconds) && ` · tempo ${fmtTime(game.timeSeconds)}`}
            {` · ${n} momento(s)`}
          </div>
        </div>
        <VideoBadge video={v} />
      </div>

      {working && (
        <div className="mm-progress"><div style={{ width: `${Math.round((v.progress || 0) * 100)}%` }} /></div>
      )}
      {v.state === 'error' && <div className="mm-error">Falhou ao montar: {v.error}</div>}
      {watch && v.state === 'ready' && (
        <video className="mm-player" src={momentosApi.videoUrl(game.id, v.renderedAt)} controls autoPlay />
      )}

      <div className="mm-actions">
        <button type="button" className="mm-secondary danger" onClick={remove} disabled={working}>Apagar</button>
        <button type="button" className="mm-secondary" onClick={() => setShowClips((s) => !s)}>
          {showClips ? 'Esconder clipes' : `Clipes (${game.clips.length})`}
        </button>
        <span className="mm-spacer" />
        <button type="button" className="mm-secondary" onClick={() => setShowQr(true)}
          title="QR code para o cliente baixar pelo celular">▦ QR</button>
        {v.state === 'ready' && (
          <>
            <button type="button" className="mm-secondary" onClick={() => setWatch((w) => !w)}>
              {watch ? 'Fechar' : '▶ Assistir'}
            </button>
            <a className="mm-secondary" href={momentosApi.downloadUrl(game.id)}>⬇ Baixar ({fmtSize(v.size)})</a>
          </>
        )}
        {!working && (v.state !== 'ready' || v.outdated) && game.clips.length > 0 && (
          <button type="button" className="mm-primary" onClick={render}>
            {v.state === 'ready' ? 'Gerar de novo' : v.state === 'error' ? 'Tentar de novo' : 'Gerar vídeo'}
          </button>
        )}
      </div>

      {showClips && <ClipGrid gameId={game.id} clips={game.clips} refresh={refresh} />}
      {showQr && <QrModal game={game} close={() => setShowQr(false)} />}
    </section>
  );
}

function VideoBadge({ video: v }) {
  if (v.state === 'queued') return <span className="mm-pill">na fila</span>;
  if (v.state === 'rendering') return <span className="mm-pill live">montando {Math.round((v.progress || 0) * 100)}%</span>;
  if (v.state === 'error') return <span className="mm-pill danger">erro</span>;
  if (v.state === 'ready') return <span className={`mm-pill ${v.outdated ? 'warn' : 'ok'}`}>{v.outdated ? 'clipes mudaram' : 'vídeo pronto'}</span>;
  return <span className="mm-pill">sem vídeo</span>;
}
