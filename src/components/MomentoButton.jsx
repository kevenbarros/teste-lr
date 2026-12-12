import { useEffect, useRef, useState } from 'react';
import { momentosApi, momentCount, toggleCamera, useMomentos } from '../lib/momentosApi.js';
import '../pages/Momentos.css';

// Botão da nav: grava os últimos segundos das câmeras selecionadas. O número
// é quantos momentos o jogo atual já tem (ainda sem equipe). O ▾ escolhe as
// câmeras — a escolha fica no servidor, igual para todas as telas.
export default function MomentoButton() {
  const { data, refresh } = useMomentos();
  const [flash, setFlash] = useState(null);   // 'saving' | 'error' | null
  const [msg, setMsg] = useState('');
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);

  // Fecha a lista clicando fora.
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  if (!data?.configured) return null;

  const count = momentCount(data.pending?.clips);
  const chosen = data.cameras.filter((c) => c.selected);
  const live = chosen.filter((c) => c.state === 'gravando').length;
  const saving = flash === 'saving' || data.capturing > 0;

  async function press() {
    try {
      const r = await momentosApi.capture();
      setFlash('saving');
      setMsg(r.ignored ? 'Já gravando esse momento' : `Gravando ${r.cameras} câmera(s)…`);
      setTimeout(() => { setFlash(null); refresh(); }, ((r.readyInSeconds || 3) + 1) * 1000);
      refresh();
    } catch (err) {
      setFlash('error');
      setMsg(err.message);
      setTimeout(() => setFlash(null), 3000);
    }
  }

  async function toggle(id) {
    try { await toggleCamera(data.cameras, id); } catch (err) { alert(err.message); }
    refresh();
  }

  const camLabel = chosen.length === 1 ? chosen[0].name
    : chosen.length === data.cameras.length ? 'todas' : `${chosen.length} câm.`;
  const title = flash ? msg
    : live ? `Gravar os últimos ${data.preSeconds}s (+${data.postSeconds}s depois) de: ${chosen.map((c) => c.name).join(', ')}`
      : chosen.length ? 'Nenhuma câmera selecionada está gravando — veja a aba Momentos'
        : 'Nenhuma câmera selecionada — clique no ▾';

  return (
    <div className="mm-split" ref={boxRef}>
      <button type="button" onClick={press} title={title}
        className={`mm-btn${saving ? ' saving' : ''}${flash === 'error' ? ' error' : ''}${live ? '' : ' offline'}`}>
        <span className="mm-btn-icon">★</span>
        <span className="mm-btn-label">{saving ? 'Gravando…' : flash === 'error' ? 'Falhou' : 'Momento'}</span>
        <span className="mm-btn-cams">{chosen.length ? camLabel : 'nenhuma'}</span>
        {count > 0 && <span className="mm-btn-count">{count}</span>}
      </button>
      <button type="button" className={`mm-caret${open ? ' open' : ''}`} onClick={() => setOpen((o) => !o)}
        title="Escolher as câmeras" aria-label="Escolher as câmeras" aria-expanded={open}>▾</button>

      {open && (
        <div className="mm-pop">
          <div className="mm-pop-head">Gravar quais câmeras?</div>
          {data.cameras.map((c) => (
            <label key={c.id} className={`mm-pop-item ${c.state}`}>
              <input type="checkbox" checked={c.selected} onChange={() => toggle(c.id)} />
              <span className="mm-dot" />
              <span className="mm-pop-name">{c.name}</span>
              <span className="mm-pop-state">{c.state === 'gravando' ? '' : c.state}</span>
            </label>
          ))}
          <div className="mm-pop-foot">
            <button type="button" className="mm-link" onClick={async () => {
              await momentosApi.setCameras(data.cameras.map((c) => c.id)); refresh();
            }}>todas</button>
            <button type="button" className="mm-link" onClick={async () => {
              await momentosApi.setCameras([]); refresh();
            }}>nenhuma</button>
          </div>
        </div>
      )}
    </div>
  );
}
