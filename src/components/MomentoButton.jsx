import { useState } from 'react';
import { momentosApi, momentCount, useMomentos } from '../lib/momentosApi.js';
import '../pages/Momentos.css';

// Botão da nav: grava os últimos segundos de todas as câmeras. O número é
// quantos momentos o jogo atual já tem (ainda sem equipe).
export default function MomentoButton() {
  const { data, refresh } = useMomentos();
  const [flash, setFlash] = useState(null);   // 'saving' | 'error' | null
  const [msg, setMsg] = useState('');

  if (!data?.configured) return null;

  const count = momentCount(data.pending?.clips);
  const live = data.cameras.filter((c) => c.state === 'gravando').length;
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

  const title = flash ? msg
    : live ? `Gravar os últimos ${data.preSeconds}s (+${data.postSeconds}s depois) de ${live} câmera(s)`
      : 'Nenhuma câmera gravando — veja a aba Momentos';

  return (
    <button type="button" onClick={press} title={title}
      className={`mm-btn${saving ? ' saving' : ''}${flash === 'error' ? ' error' : ''}${live ? '' : ' offline'}`}>
      <span className="mm-btn-icon">★</span>
      <span className="mm-btn-label">{saving ? 'Gravando…' : flash === 'error' ? 'Falhou' : 'Momento'}</span>
      {count > 0 && <span className="mm-btn-count">{count}</span>}
    </button>
  );
}
