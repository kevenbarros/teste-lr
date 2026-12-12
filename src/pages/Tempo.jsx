import { useEffect, useState } from 'react';
import { useChrono, chronoDisplayText } from '../lib/localChrono.js';
import './Tempo.css';

const STATE_LABEL = {
  idle: 'Parado',
  preparing: 'Preparando',
  running: 'Em jogo',
  paused: 'Pausado',
  finished: 'Tempo esgotado',
};

// Visor do tempo: tela limpa, só o número, para abrir em qualquer computador
// da rede (http://<ip-desta-máquina>:5757/tempo). Lê o cronômetro do
// servidor, então mostra exatamente o mesmo tempo do painel. O único comando é
// o Start (igual ao da aba Relógio, inclusive nos relógios físicos), e ele só
// aparece com o tempo parado: não há pausar nem reiniciar por aqui.
export default function Tempo() {
  const chrono = useChrono();
  const [full, setFull] = useState(false);

  useEffect(() => {
    const onChange = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const [starting, setStarting] = useState(false);
  const canStart = chrono.state === 'idle' || chrono.state === 'paused';
  const start = async () => {
    setStarting(true);
    try {
      await fetch('/api/chrono/start-all', { method: 'POST' });
    } finally {
      setStarting(false);
    }
  };

  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
  };

  return (
    <div className={`tempo-view ${chrono.state}`}>
      <div className="tempo-time">{chronoDisplayText(chrono)}</div>
      <div className="tempo-state">{STATE_LABEL[chrono.state] || chrono.state}</div>
      {canStart && (
        <button className="tempo-start" onClick={start} disabled={starting}>
          {starting ? '…' : chrono.state === 'paused' ? '▶ Continuar' : '▶ Iniciar'}
        </button>
      )}
      <button className="tempo-full" onClick={toggleFull}
        title={full ? 'Sair da tela cheia' : 'Tela cheia'}>
        {full ? '⤡' : '⛶'}
      </button>
    </div>
  );
}
