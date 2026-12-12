import { useState } from 'react';
import { irLocalApi } from '../lib/irLocalApi.js';
import { SELO_DEVICE, SELO_KEYS } from '../lib/useIrLocal.js';
import '../pages/PlanoB.css';
import './SeloCard.css';

// Selo do porão: um switch só, com lâmpada mostrando ligado/desligado. Liga
// manda selo-on, desliga manda selo-off (mesmo blaster da fita).
//
// O estado é OTIMISTA: infravermelho é mão única, o selo não responde se
// recebeu. A lâmpada mostra o último comando que saiu daqui, não o estado real
// do aparelho — se alguém mexer no controle físico, ou se o sinal não chegar,
// a tela fica mentindo até o próximo clique. Por isso recarregar a página
// volta para "desligado": é o único palpite honesto sem feedback do aparelho.
export default function SeloCard({ info, refresh }) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const learned = info?.devices?.[SELO_DEVICE]?.keys || [];
  const missing = SELO_KEYS.filter((k) => !learned.includes(k.key));
  const ready = missing.length === 0;

  const toggle = async () => {
    const next = !on;
    setBusy(true);
    setError(null);
    try {
      await irLocalApi.send(SELO_DEVICE, next ? 'selo-on' : 'selo-off');
      setOn(next);
      await refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="planob-card selo-card">
      <h2>Selo</h2>

      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={`Selo ${on ? 'ligado' : 'desligado'}`}
        className={`selo-switch ${on ? 'on' : 'off'}`}
        disabled={!ready || busy}
        onClick={toggle}
      >
        <span className="selo-lamp" />
        <span className="selo-track"><span className="selo-knob" /></span>
        <span className="selo-state">{busy ? '···' : on ? 'LIGADO' : 'DESLIGADO'}</span>
      </button>

      {!ready && (
        <p className="planob-hint">
          Falta gravar {missing.map((k) => k.key).join(' e ')} — pare o <code>npm run dev</code> e
          rode <code>node scripts/ir-learn.js {missing[0].key} porao selo</code>.
        </p>
      )}
      {error && <div className="planob-error">{error}</div>}
    </section>
  );
}
