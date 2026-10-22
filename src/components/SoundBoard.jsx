import { useEffect, useRef, useState } from 'react';
import { soundApi } from '../lib/soundApi.js';
import '../pages/Sons.css';

// Nome padrão a partir do arquivo (risada.mp3 → "Risada"), usado quando o som não
// tem apelido salvo (soundNames em sound-config.json).
const pretty = (file) => {
  const base = String(file || '').replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
  return base.charAt(0).toUpperCase() + base.slice(1);
};

// ms → "m:ss"
const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Painel para tocar sons na(s) caixa(s), com volume por som e volume por caixa.
//   channel       — 'main' (aba Porão) ou 'phone' (aba Quarto). Cada canal tem
//                   suas próprias caixas, sua própria reprodução e seus sons.
//   chooseOutputs — mostra a escolha das caixas aqui mesmo; sem isso, as caixas
//                   vêm da aba Configuração (é o caso do canal 'main').
export default function SoundBoard({ channel = 'main', title = 'Sons na caixa', chooseOutputs = false }) {
  const [sounds, setSounds] = useState([]);
  const [status, setStatus] = useState({ playing: false, file: null, loop: false, outputs: [], soundVolumes: {}, alertPlaying: false });
  const [outputs, setOutputs] = useState([]);        // espelho local (sliders de caixa)
  const [soundVols, setSoundVols] = useState({});    // espelho local (sliders de som)
  const [soundNames, setSoundNames] = useState({});  // apelidos salvos (arquivo → nome)
  const [editing, setEditing] = useState(null);      // arquivo sendo renomeado
  const [draft, setDraft] = useState('');
  const [devices, setDevices] = useState([]);        // saídas do Windows (só com chooseOutputs)
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(false);     // já veio a 1ª lista de saídas?
  const [loop, setLoop] = useState(false);
  const [error, setError] = useState(null);
  // base de progresso vinda do servidor + relógio local p/ animar entre polls
  const [posBase, setPosBase] = useState({ positionMs: 0, durationMs: 0, loop: false, on: false, at: 0 });
  const [, setTick] = useState(0);
  const [volDraft, setVolDraft] = useState(null); // { file, text } enquanto a % é digitada
  const draggingBox = useRef(false);
  const draggingSound = useRef(false);
  const cancelVol = useRef(false);                // Esc: sai do input sem salvar

  const applyStatus = (s) => {
    setStatus(s);
    if (!draggingBox.current) setOutputs(s.outputs || []);
    if (!draggingSound.current) setSoundVols(s.soundVolumes || {});
    setSoundNames(s.soundNames || {});
    setPosBase({
      positionMs: s.positionMs || 0,
      durationMs: s.durationMs || 0,
      loop: !!s.loop,
      on: !!(s.playing || s.alertPlaying),
      at: Date.now(),
    });
  };

  const refresh = async () => {
    try {
      const data = await soundApi.list(channel);
      setSounds(data.sounds || []);
      applyStatus(data);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };

  // Lista as saídas de áudio do Windows (só quando as caixas são escolhidas aqui).
  const scanDevices = async () => {
    setScanning(true);
    try {
      const data = await soundApi.devices(channel);
      setDevices(data.devices || []);
      applyStatus(data);
      setError(null);
      setScanned(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [channel]);

  useEffect(() => {
    if (chooseOutputs) scanDevices();
  }, [channel, chooseOutputs]);

  // relógio local (4x/s) para a barra de progresso andar suave entre os polls
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, []);

  // posição interpolada agora
  let dispMs = posBase.positionMs;
  if (posBase.on && posBase.durationMs > 0) {
    const dt = Date.now() - posBase.at;
    dispMs = posBase.loop
      ? (posBase.positionMs + dt) % posBase.durationMs
      : Math.min(posBase.positionMs + dt, posBase.durationMs);
  }
  const showProgress = posBase.on && posBase.durationMs > 0;
  const pct = showProgress ? Math.min(100, (dispMs / posBase.durationMs) * 100) : 0;

  const play = (file) => {
    setError(null);
    soundApi.play(file, loop, channel).then(applyStatus).catch((err) => setError(err.message));
  };
  const stopAll = () => soundApi.stop(channel).then(applyStatus).catch((err) => setError(err.message));

  // Volume por caixa (endpoint), ao vivo.
  const dragBox = (name, v) =>
    setOutputs((prev) => prev.map((o) => (o.name === name ? { ...o, volume: v } : o)));
  const commitBox = (name, v) => {
    draggingBox.current = false;
    soundApi.volume(v, name, channel).then(applyStatus).catch((err) => setError(err.message));
  };

  // Volume por som (ganho do stream); vale na próxima vez que o som tocar.
  const dragSound = (file, v) => setSoundVols((prev) => ({ ...prev, [file]: v }));
  const commitSound = (file, v) => {
    draggingSound.current = false;
    soundApi.soundVolume(file, v, channel).then(applyStatus).catch((err) => setError(err.message));
  };

  // % digitada no input: salva no Enter/sair do campo (não a cada tecla). Valor
  // inválido ou Esc → descarta e o próximo poll traz de volta o que está salvo.
  const commitVolInput = (file) => {
    const raw = volDraft?.file === file ? volDraft.text : null;
    setVolDraft(null);
    if (raw == null || cancelVol.current) {
      cancelVol.current = false;
      draggingSound.current = false;
      return;
    }
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) {
      draggingSound.current = false;
      return;
    }
    const v = Math.max(0, Math.min(100, Math.round(n)));
    dragSound(file, v);
    commitSound(file, v);
  };

  // Marca/desmarca uma caixa deste canal (pelo menos uma tem que ficar).
  const toggleBox = (name) => {
    setError(null);
    const has = outputs.some((o) => o.name === name);
    if (has && outputs.length === 1) {
      setError('pelo menos uma caixa deve ficar selecionada');
      return;
    }
    const next = has
      ? outputs.filter((o) => o.name !== name)
      : [...outputs, { name, volume: 40 }];
    soundApi.setOutputs(next, channel).then(applyStatus).catch((err) => setError(err.message));
  };

  const soundVol = (file) => (soundVols[file] == null ? 100 : soundVols[file]);

  // Nome na tela: apelido salvo, ou o nome do arquivo. Renomear NÃO mexe no arquivo.
  const label = (file) => soundNames[file] || pretty(file);
  const startRename = (file) => { setEditing(file); setDraft(soundNames[file] || pretty(file)); };
  const cancelRename = () => { setEditing(null); setDraft(''); };
  const saveRename = (file) => {
    // igual ao padrão (ou vazio) → apaga o apelido e volta a seguir o arquivo
    const next = draft.trim() === pretty(file) ? '' : draft;
    setEditing(null);
    soundApi.soundName(file, next, channel).then(applyStatus).catch((err) => setError(err.message));
  };

  const busy = status.playing || status.alertPlaying;

  // Com chooseOutputs a lista mostra todas as saídas (marcadas ou não); caixas
  // salvas mas ausentes (ex.: desligadas) continuam aparecendo.
  const offline = outputs.filter((o) => !devices.includes(o.name)).map((o) => o.name);
  const boxNames = chooseOutputs ? [...devices, ...offline] : outputs.map((o) => o.name);

  return (
    <div className="sons-board">
      <h2 className="sons-h2">{title}</h2>
      <p className="sons-sub">
        Toca em <strong>{outputs.map((o) => o.name).join(' + ') || 'nenhuma caixa'}</strong>.
        {chooseOutputs
          ? ' Marque abaixo em qual caixa deve tocar.'
          : <> Escolha as caixas na aba <strong>Configuração</strong>.</>}
      </p>

      {error && <div className="sons-error">Erro: {error}</div>}

      <div className={`sons-now ${busy ? 'on' : ''}`}>
        {status.playing
          ? <>▶ Tocando <strong>{label(status.file)}</strong>{status.loop && <span className="sons-badge">loop</span>}</>
          : status.alertPlaying
            ? <>▶ Tocando <strong>{label(status.alertSound || '')}</strong><span className="sons-badge">piscar</span></>
            : '■ Parado'}
        <button className="sons-stop" onClick={stopAll} disabled={!busy}>Parar</button>
      </div>

      {showProgress && (
        <div className="sons-progress">
          <div className="sons-progress-bar">
            <div className="sons-progress-fill" style={{ width: `${pct}%` }} />
            <div className="sons-progress-knob" style={{ left: `${pct}%` }} />
          </div>
          <div className="sons-progress-time">
            <span>{fmt(dispMs)}</span>
            <span>{Math.round(pct)}%</span>
            <span>-{fmt(Math.max(0, posBase.durationMs - dispMs))}</span>
          </div>
        </div>
      )}

      <div className="sons-controls">
        <label className={`sons-loop ${loop ? 'on' : ''}`}>
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
          Repetir (loop)
        </label>
      </div>

      {boxNames.length > 0 && (
        <div className="sons-controls sons-device-card">
          <div className="sons-device">
            <span className="sons-device-title">
              {chooseOutputs ? 'Caixa e volume:' : 'Volume por caixa:'}
            </span>
            {boxNames.map((name) => {
              const out = outputs.find((o) => o.name === name);
              const on = !!out;
              return (
                <div key={name} className={`sons-out ${on ? 'on' : ''}`}>
                  {chooseOutputs ? (
                    <label className="sons-out-check">
                      <input type="checkbox" checked={on} onChange={() => toggleBox(name)} />
                      {name}
                      {scanned && offline.includes(name) && (
                        <span className="sons-out-offline"> (não encontrada)</span>
                      )}
                    </label>
                  ) : (
                    <span className="sons-out-check">{name}</span>
                  )}
                  {on && (
                    <div className="sons-out-vol">
                      <input
                        type="range" min="0" max="100" step="1"
                        value={out.volume}
                        onPointerDown={() => { draggingBox.current = true; }}
                        onChange={(e) => dragBox(name, Number(e.target.value))}
                        onPointerUp={(e) => commitBox(name, Number(e.target.value))}
                      />
                      <span className="sons-out-pct">{out.volume}%</span>
                    </div>
                  )}
                </div>
              );
            })}
            {chooseOutputs && (
              <button className="sons-refresh" onClick={scanDevices} disabled={scanning}>
                {scanning ? 'Procurando...' : '↻ Atualizar caixas'}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="sons-grid">
        {sounds.map((file) => {
          const active = (status.playing && status.file === file)
            || (status.alertPlaying && status.alertSound === file);
          return (
            <div key={file} className={`sons-card ${active ? 'active' : ''}`}>
              {editing === file ? (
                <div className="sons-edit">
                  <input
                    className="sons-edit-input"
                    autoFocus
                    maxLength={60}
                    value={draft}
                    placeholder={pretty(file)}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') saveRename(file);
                      if (e.key === 'Escape') cancelRename();
                    }}
                  />
                  <div className="sons-edit-row">
                    <span className="sons-btn-file">{file}</span>
                    <button className="sons-edit-ok" onClick={() => saveRename(file)}>Salvar</button>
                    <button className="sons-edit-cancel" onClick={cancelRename}>✕</button>
                  </div>
                </div>
              ) : (
                <>
                  <button className="sons-play" onClick={() => play(file)}>
                    <span className="sons-btn-icon">{active ? '▶' : '♪'}</span>
                    <span className="sons-btn-name">{label(file)}</span>
                    <span className="sons-btn-file">{file}</span>
                  </button>
                  <button
                    className="sons-rename"
                    title="Trocar o nome deste som"
                    onClick={() => startRename(file)}
                  >
                    ✎
                  </button>
                </>
              )}
              <div className="sons-svol">
                <input
                  type="range" min="0" max="100" step="1"
                  value={soundVol(file)}
                  onPointerDown={() => { draggingSound.current = true; }}
                  onChange={(e) => dragSound(file, Number(e.target.value))}
                  onPointerUp={(e) => commitSound(file, Number(e.target.value))}
                  title="Volume deste som"
                />
                <label className="sons-svol-num">
                  <input
                    className="sons-svol-input"
                    type="number" min="0" max="100" step="1" inputMode="numeric"
                    value={volDraft?.file === file ? volDraft.text : soundVol(file)}
                    onFocus={(e) => {
                      draggingSound.current = true;
                      cancelVol.current = false;
                      setVolDraft({ file, text: String(soundVol(file)) });
                      e.target.select();
                    }}
                    onChange={(e) => setVolDraft({ file, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') { cancelVol.current = true; e.currentTarget.blur(); }
                    }}
                    onBlur={() => commitVolInput(file)}
                    title="Volume deste som em % (0 a 100)"
                  />
                  <span className="sons-svol-sign">%</span>
                </label>
              </div>
            </div>
          );
        })}
        {sounds.length === 0 && !error && <p className="sons-hint">Nenhum som em <code>sounds/</code>.</p>}
      </div>
    </div>
  );
}
