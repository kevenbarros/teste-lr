import { useCallback, useEffect, useState } from 'react';
import '../pages/PlanoB.css';
import './FechaduraCard.css';

const sec = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')}s`;

// O status vem da memória do servidor (LAN + bilhete), sem nuvem: dá para
// consultar a cada 2s de graça.
function useFechadura(intervalMs = 2000) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/fechadura');
      setInfo(await r.json());
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, intervalMs);
    return () => clearInterval(t);
  }, [refresh, intervalMs]);
  return { info, error, refresh };
}

// Um botão só. O servidor já deixa token e bilhete prontos, então o clique
// manda direto o open-door; aceito o comando, o próprio servidor dispara fita +
// selo piscando e o trovão.
export default function FechaduraCard() {
  const { info, error, refresh } = useFechadura();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const [effects, setEffects] = useState(null);

  const open = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const r = await fetch('/api/fechadura/abrir', { method: 'POST' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      setEffects(data.effects || null);
      refresh();
    } catch (err) {
      setFailure(err.message);
    } finally {
      setBusy(false);
    }
  };

  const last = info?.last;
  // Resultado da última abertura some depois de 1 minuto.
  const recent = last && Date.now() - last.at < 60000;

  return (
    <section className="planob-card fechadura-card">
      <h2>{info?.name || 'Fechadura'}</h2>

      <div className="fechadura-pills">
        <span className={`fechadura-pill ${info?.ready ? 'ok' : 'warn'}`}
          title="Token e bilhete de abertura já pedidos à nuvem">
          {info?.ready ? '⚡ pronta' : 'preparando…'}
        </span>
        <span className={`fechadura-pill ${info?.lan?.connected ? 'ok' : 'bad'}`}
          title="Conexão local com o gateway Bluetooth">
          gateway {info?.lan?.connected ? 'na rede' : 'fora da rede'}
        </span>
        {typeof info?.battery === 'number' && (
          <span className={`fechadura-pill ${info.battery <= 20 ? 'warn' : 'neutral'}`}>
            🔋 {info.battery}%
          </span>
        )}
      </div>

      <button className="fechadura-open" disabled={!info?.configured || busy} onClick={open}>
        {busy ? 'Abrindo…' : '🔓 Abrir porta'}
      </button>

      {recent && (
        <p className="fechadura-result">
          Comando aceito em <strong>{sec(last.sentMs)}</strong>
          {last.reactedMs != null
            ? <> · fechadura reagiu em <strong>{sec(last.reactedMs)}</strong></>
            : ' · esperando a fechadura…'}
          {effects?.length > 0 && <><br />Disparado: {effects.join(' · ')} (pare no card Piscar)</>}
        </p>
      )}

      {info && !info.configured && (
        <p className="planob-hint">Preencha <code>fechadura.json</code> (modelo em <code>fechadura.example.json</code>).</p>
      )}
      {info?.cloud?.error && <div className="planob-error">Nuvem: {info.cloud.error}</div>}
      {failure && <div className="planob-error">{failure}</div>}
      {error && <div className="planob-error">Erro: {error}</div>}
    </section>
  );
}
