import { useEffect, useState } from 'react';
import { lockApi } from '../lib/lockApi.js';
import { ALARM_LABELS } from '../lib/useLock.js';
import '../pages/PlanoB.css';
import './LockCard.css';

// Abrir porta não pode ser um clique solto no meio da tela do porão: o botão
// pede confirmação e desarma sozinho se ninguém confirmar.
const CONFIRM_MS = 6000;

export default function LockCard({ info, error, refresh }) {
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const [failure, setFailure] = useState(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!confirming) return;
    const t = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(t);
  }, [confirming]);

  // okMsg pode ser função do resultado: o open-door às vezes responde sem
  // confirmar a abertura, e aí dizer "Porta aberta" seria mentira.
  const run = async (tag, fn, okMsg) => {
    setBusy(tag);
    setMsg(null);
    setFailure(null);
    try {
      const out = await fn();
      setMsg(typeof okMsg === 'function' ? okMsg(out) : okMsg);
      await refresh();
    } catch (err) {
      setFailure(err.message);
    } finally {
      setBusy(null);
    }
  };

  const configured = info?.configured;
  const online = !!info?.online;
  const gateway = info?.gateway;
  const battery = info?.battery;
  const lowBattery = typeof battery === 'number' && battery <= 20;

  return (
    <section className="planob-card lock-card">
      <h2>{info?.name || 'Fechadura'}</h2>

      <div className="lock-status-row">
        <span className={`lock-pill ${online ? 'ok' : 'bad'}`}>
          {online ? 'alcançável' : 'fora de alcance'}
        </span>
        {typeof battery === 'number' && (
          <span className={`lock-pill ${lowBattery ? 'warn' : 'neutral'}`}>
            🔋 {battery}%
          </span>
        )}
        <button className="ir-refresh" disabled={busy === 'refresh'}
          onClick={() => run('refresh', refresh, 'Status atualizado')}>
          {busy === 'refresh' ? '···' : '⟳ Atualizar'}
        </button>
      </div>

      {/* A fechadura é Bluetooth: ela só responde enquanto o gateway estiver
          online. Mostrar o gateway separado evita caçar o problema na fechadura. */}
      {gateway && (
        <div className="lock-gateway">
          <span className="lock-gateway-name">{gateway.name}</span>
          <span className={`lock-gateway-state ${gateway.online ? 'ok' : 'bad'}`}>
            {gateway.online ? 'online' : 'offline'}
          </span>
        </div>
      )}

      {!configured && (
        <p className="planob-hint">
          Preencha <code>tuya-cloud.json</code> com o <strong>lockId</strong> e o{' '}
          <strong>gatewayId</strong> para habilitar.
        </p>
      )}

      {configured && !gateway?.online && (
        <p className="planob-hint">
          Gateway offline — ligue o gateway Bluetooth e espere ele aparecer. Enquanto
          isso a fechadura não recebe comando nenhum.
        </p>
      )}

      <div className="planob-row lock-actions">
        {confirming ? (
          <>
            <button className="action unlock-confirm" disabled={!!busy}
              onClick={() => {
                setConfirming(false);
                run('unlock', lockApi.unlock, (out) => out?.ok
                  ? 'Porta aberta'
                  : 'Comando enviado, mas a Tuya não confirmou a abertura — confira a porta.');
              }}>
              {busy === 'unlock' ? 'Abrindo...' : 'Confirmar abertura'}
            </button>
            <button className="action stop" disabled={!!busy}
              onClick={() => setConfirming(false)}>
              Cancelar
            </button>
          </>
        ) : (
          <button className="action unlock" disabled={!configured || !!busy}
            onClick={() => { setMsg(null); setFailure(null); setConfirming(true); }}>
            🔓 Abrir porta
          </button>
        )}
      </div>

      {/* Não existe botão de trancar: a Tuya só expõe open-door para esta
          fechadura. Quem tranca é a trava automática, logo abaixo. */}

      <div className="lock-settings">
        <label className="lock-toggle">
          <input type="checkbox" checked={!!info?.autoLock}
            disabled={!configured || !!busy}
            onChange={(e) => run('autoLock',
              () => lockApi.setFunction('automatic_lock', e.target.checked),
              e.target.checked ? 'Trava automática ligada' : 'Trava automática desligada')} />
          Trancar sozinha depois de abrir
        </label>

        <label className="lock-toggle">
          <input type="checkbox" checked={info?.beepVolume === 'mute'}
            disabled={!configured || !!busy}
            onChange={(e) => run('beep',
              () => lockApi.setFunction('beep_volume', e.target.checked ? 'mute' : 'normal'),
              e.target.checked ? 'Fechadura muda' : 'Som da fechadura ligado')} />
          Silenciar os bipes
        </label>
      </div>

      {info?.alarm && (
        <p className="lock-last-event">
          Último evento registrado: {ALARM_LABELS[info.alarm] || info.alarm}
        </p>
      )}

      {msg && <div className="planob-ok">{msg}</div>}
      {failure && <div className="planob-error">{failure}</div>}
      {error && <div className="planob-error">Erro: {error}</div>}
    </section>
  );
}
