import { useMemo, useState } from 'react';
import { getChronoSnapshot, pauseChrono } from '../lib/localChrono.js';
import { buildSixledApi } from '../lib/sixledApi.js';
import { lendasApi } from '../lib/lendasApi.js';
import { momentosApi } from '../lib/momentosApi.js';
import './FinalizarJogo.css';
import '../pages/Momentos.css';
import { QrModal } from '../pages/Momentos.jsx';

const DEFAULT_IPS = ['192.168.1.21', '192.168.1.7'];

function loadStoredIps() {
  try {
    const raw = localStorage.getItem('sixled:ips');
    if (raw) {
      const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) return [parts[0], parts[1]];
    }
  } catch { /* ignore */ }
  return DEFAULT_IPS;
}

export default function FinalizarJogo() {
  const [open, setOpen] = useState(false);
  const [teams, setTeams] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const [selected, setSelected] = useState(null);
  const [minutes, setMinutes] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(null);

  const hasMultipleRooms = useMemo(
    () => new Set(teams.map((t) => t.roomId)).size > 1,
    [teams],
  );

  function resetModal() {
    setSelected(null);
    setError(null);
    setDone(null);
  }

  async function handleFinalize() {
    // 1) Captura o TEMPO RESTANTE antes de pausar (é o que vai pro ranking).
    const snap = getChronoSnapshot();
    const remainingSecs = Math.round((snap.remainingMs || 0) / 1000);
    setMinutes(Math.floor(remainingSecs / 60));
    setSeconds(remainingSecs % 60);

    // 2) Pausa o cronômetro local e os dois relógios físicos (cmd 2 = Pause).
    pauseChrono();
    try { await buildSixledApi(loadStoredIps()).cmd(2); } catch { /* relógio offline: segue */ }

    // 3) Abre o popup e carrega as equipes do dia.
    resetModal();
    setOpen(true);
    setLoading(true);
    setTeams([]);
    try {
      const list = await lendasApi.teams();
      setTeams(list);
    } catch (err) {
      setError(err.message || 'Não foi possível carregar as equipes.');
    } finally {
      setLoading(false);
    }
  }

  function selectTeam(team) {
    setSelected(team);
    setError(null);
  }

  async function handleSave(e) {
    e.preventDefault();
    if (!selected) return;
    const timeSeconds = Math.max(0, minutes) * 60 + Math.max(0, Math.min(59, seconds));
    if (timeSeconds <= 0) {
      setError('Informe o tempo da equipe (minutos e segundos).');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await lendasApi.saveRanking({
        sessionId: selected.id,
        timeSeconds,
        teamName: selected.customerName || undefined,
      });
      // Os momentos gravados no jogo passam a ser desta equipe. Sem câmeras
      // configuradas (ou servidor de momentos com erro) o ranking segue igual.
      let momentos = null;
      try {
        const r = await momentosApi.assign({
          sessionId: selected.id,
          teamName: selected.customerName || 'Equipe',
          date: selected.date,
          startTime: selected.startTime,
          roomName: selected.roomName,
          timeSeconds,
        });
        if (r.moved > 0) momentos = { id: r.id, count: r.total, state: 'idle' };
      } catch { /* momentos é opcional */ }
      setDone({ team: selected.customerName || 'Equipe', timeSeconds, momentos });
    } catch (err) {
      setError(err.message || 'Não foi possível salvar no ranking.');
    } finally {
      setSaving(false);
    }
  }

  function close() {
    setOpen(false);
    resetModal();
  }

  return (
    <>
      <button className="fj-btn" onClick={handleFinalize} title="Parar os relógios e salvar o tempo da equipe">
        <span className="fj-btn-icon">■</span>
        <span className="fj-btn-label">Finalizar jogo</span>
      </button>

      {open && (
        <div className="fj-overlay" onClick={close}>
          <div className="fj-modal" onClick={(e) => e.stopPropagation()}>
            <header className="fj-modal-head">
              <h2>{done ? 'Tempo salvo' : selected ? 'Confirmar tempo' : 'Equipes de hoje'}</h2>
              <button className="fj-close" onClick={close} aria-label="Fechar">×</button>
            </header>

            {error && <div className="fj-error">{error}</div>}

            {done ? (
              <div className="fj-done">
                <div className="fj-done-check">✓</div>
                <p>
                  <strong>{done.team}</strong> — tempo{' '}
                  <strong>{fmt(done.timeSeconds)}</strong> salvo no ranking.
                </p>
                {done.momentos && (
                  <MomentosDone info={done.momentos} team={done.team}
                    update={(patch) => setDone((d) => ({ ...d, momentos: { ...d.momentos, ...patch } }))} />
                )}
                <button className="fj-primary" onClick={close}>Fechar</button>
              </div>
            ) : selected ? (
              <form className="fj-confirm" onSubmit={handleSave}>
                <div className="fj-selected">
                  <span className="fj-selected-time">{selected.startTime || '—'}</span>
                  <span className="fj-selected-name">{selected.customerName || 'Sem nome'}</span>
                  {hasMultipleRooms && selected.roomName && (
                    <span className="fj-selected-room">{selected.roomName}</span>
                  )}
                </div>

                <label className="fj-time-label">Tempo da equipe</label>
                <div className="fj-time-row">
                  <input
                    type="number" min={0} className="fj-time-input"
                    value={minutes}
                    onChange={(e) => setMinutes(Math.max(0, Number(e.target.value) || 0))}
                  />
                  <span className="fj-time-unit">min</span>
                  <input
                    type="number" min={0} max={59} className="fj-time-input"
                    value={seconds}
                    onChange={(e) => setSeconds(Math.min(59, Math.max(0, Number(e.target.value) || 0)))}
                  />
                  <span className="fj-time-unit">seg</span>
                </div>

                <div className="fj-actions">
                  <button type="button" className="fj-secondary" onClick={resetModal} disabled={saving}>
                    ← Voltar
                  </button>
                  <button type="submit" className="fj-primary" disabled={saving}>
                    {saving ? 'Salvando…' : 'Salvar no ranking'}
                  </button>
                </div>
              </form>
            ) : loading ? (
              <div className="fj-loading">Carregando equipes…</div>
            ) : teams.length === 0 ? (
              <div className="fj-empty">Nenhuma equipe agendada para hoje.</div>
            ) : (
              <ul className="fj-list">
                {teams.map((t) => (
                  <li key={t.id}>
                    <button className="fj-team" onClick={() => selectTeam(t)}>
                      <span className="fj-team-time">{t.startTime || '—'}</span>
                      <span className="fj-team-name">{t.customerName || 'Sem nome'}</span>
                      {hasMultipleRooms && t.roomName && (
                        <span className="fj-team-room">{t.roomName}</span>
                      )}
                      <span className="fj-team-arrow">›</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  );
}

// Momentos da equipe na tela de sucesso: gerar o vídeo agora ou apagar (o
// cliente não quis). O vídeo fica na aba Momentos para assistir/baixar.
function MomentosDone({ info, update, team }) {
  const clips = info.count;
  const [qr, setQr] = useState(false);
  const qrButton = (
    <button type="button" className="mm-secondary" onClick={() => setQr(true)}>▦ QR p/ celular</button>
  );
  const qrModal = qr && <QrModal game={{ id: info.id, teamName: team }} close={() => setQr(false)} />;
  async function render() {
    update({ state: 'busy' });
    try {
      await momentosApi.render(info.id);
      update({ state: 'rendering' });
    } catch (err) {
      update({ state: 'error', error: err.message });
    }
  }
  async function remove() {
    if (!confirm('Apagar os momentos gravados desta equipe? Não dá para desfazer.')) return;
    update({ state: 'busy' });
    try {
      await momentosApi.remove(info.id);
      update({ state: 'removed' });
    } catch (err) {
      update({ state: 'error', error: err.message });
    }
  }

  return (
    <div className="mm-fj">
      {info.state === 'rendering' ? (
        <>
          <p>★ Montando o vídeo — fica pronto na aba Momentos.</p>
          <div className="mm-actions">{qrButton}</div>
        </>
      ) : info.state === 'removed' ? (
        <p>Momentos apagados.</p>
      ) : (
        <>
          <p>★ {clips} clipe(s) de melhores momentos gravados.</p>
          {info.state === 'error' && <div className="fj-error" style={{ margin: '0 0 0.6rem' }}>{info.error}</div>}
          <div className="mm-actions">
            <button type="button" className="mm-secondary danger" onClick={remove} disabled={info.state === 'busy'}>Apagar</button>
            <span className="mm-spacer" />
            {qrButton}
            <button type="button" className="mm-primary" onClick={render} disabled={info.state === 'busy'}>Gerar vídeo</button>
          </div>
        </>
      )}
      {qrModal}
    </div>
  );
}

function fmt(totalSeconds) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
