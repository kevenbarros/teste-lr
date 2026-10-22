import { useState } from 'react';
import { irLocalApi } from '../lib/irLocalApi.js';
import { SELO_DEVICE, SELO_KEYS } from '../lib/useIrLocal.js';
import '../pages/PlanoB.css';

// Selo do porão: liga/desliga por infravermelho, no MESMO blaster da fita
// (device próprio "selo", só para separar os códigos). Recebe info/refresh do
// useIrLocal do porão — o status do Smart IR já aparece no card da fita, então
// aqui não repete. Botão sem código gravado fica desabilitado.
export default function SeloCard({ info, refresh }) {
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);

  const learned = info?.devices?.[SELO_DEVICE]?.keys || [];
  const missing = SELO_KEYS.filter((k) => !learned.includes(k.key));

  const press = async ({ key, label }) => {
    setBusy(key);
    setMsg(null);
    try {
      await irLocalApi.send(SELO_DEVICE, key);
      setMsg(`Comando ${label.toUpperCase()} enviado`);
      await refresh();
    } catch (err) {
      alert(err.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="planob-card">
      <h2>Selo</h2>
      <div className="planob-row">
        {SELO_KEYS.map((k) => (
          <button
            key={k.key}
            className={`action ${k.className}`}
            disabled={!learned.includes(k.key) || !!busy}
            onClick={() => press(k)}
          >
            {busy === k.key ? 'Enviando...' : k.label}
          </button>
        ))}
      </div>
      {missing.length > 0 && (
        <p className="planob-hint">
          Falta gravar {missing.map((k) => k.key).join(' e ')} — pare o <code>npm run dev</code> e
          rode <code>node scripts/ir-learn.js {missing[0].key} porao selo</code>.
        </p>
      )}
      {msg && <div className="planob-ok">{msg}</div>}
    </section>
  );
}
