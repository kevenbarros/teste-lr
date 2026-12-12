import { useEffect, useState } from 'react';

export const DEFAULT_DURATION_MS = 60 * 60 * 1000; // 1 hour
export const DEFAULT_PREP_MS = 3000;               // 3, 2, 1

// Cronômetro "nosso", em contraste com o que o firmware do SIXLED conta por
// dentro (ele não expõe o tempo que está mostrando). O estado fica no
// servidor (chrono.js), então toda tela da rede vê o mesmo número; aqui a
// gente só consulta de vez em quando e segue contando sozinho no meio.
let raw = null;    // último estado cru do servidor (instantes absolutos)
let skewMs = 0;    // relógio do servidor − relógio deste computador

const listeners = new Set();
let pollTimer = null;
let tickTimer = null;
let inFlight = false;

function emit() {
  for (const fn of listeners) fn();
}

// Hora do servidor estimada neste computador. A correção importa quando a
// tela roda em outra máquina: duas horas de sistema diferentes mostrariam
// tempos diferentes para o mesmo jogo.
function serverNow() {
  return Date.now() + skewMs;
}

async function request(path, body) {
  const t0 = Date.now();
  const res = await fetch(`/api/chrono${path}`, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : undefined);
  if (!res.ok) throw new Error(`chrono ${res.status}`);
  const data = await res.json();
  const t1 = Date.now();
  // Metade do ida-e-volta é a melhor estimativa do instante em que o
  // servidor respondeu.
  if (typeof data.now === 'number') skewMs = data.now - (t0 + (t1 - t0) / 2);
  raw = data.chrono || null;
  emit();
  return data;
}

function pull() {
  if (inFlight) return;
  inFlight = true;
  request('').catch(() => {}).finally(() => { inFlight = false; });
}

// Os comandos devolvem o estado novo, então a tela já reage sem esperar a
// próxima consulta.
const command = (path, body) => request(path, body || {}).catch((err) => {
  console.error('[chrono]', path, err.message);
});

export function startChrono(durationMs = DEFAULT_DURATION_MS, prepMs = DEFAULT_PREP_MS) {
  return command('/start', { durationMs, prepMs });
}

export function restartChrono(durationMs = DEFAULT_DURATION_MS, prepMs = DEFAULT_PREP_MS) {
  return command('/restart', { durationMs, prepMs });
}

export function pauseChrono() {
  return command('/pause');
}

export function stopChrono(durationMs = DEFAULT_DURATION_MS) {
  return command('/stop', { durationMs });
}

export function addChronoTime(extraMs) {
  return command('/add', { ms: extraMs });
}

export function formatChronoTime(totalMs) {
  const t = Math.max(0, Math.floor(totalMs / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function msToHHMMSS(totalMs) {
  const t = Math.max(0, Math.floor(totalMs / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export function getChronoSnapshot() {
  return readDisplay();
}

function readDisplay() {
  const c = raw;
  if (!c) return { state: 'idle', remainingMs: DEFAULT_DURATION_MS, durationMs: DEFAULT_DURATION_MS, prepRemainingMs: 0 };
  const now = serverNow();

  if (c.state === 'preparing') {
    const prepRemainingMs = c.prepEndsAt - now;
    if (prepRemainingMs > 0) {
      return { state: 'preparing', prepRemainingMs, remainingMs: c.durationMs, durationMs: c.durationMs };
    }
    // Prep ended → running phase
    const remainingMs = Math.max(0, c.endsAt - now);
    return {
      state: remainingMs === 0 ? 'finished' : 'running',
      remainingMs,
      durationMs: c.durationMs,
      prepRemainingMs: 0,
    };
  }

  if (c.state === 'running') {
    const remainingMs = Math.max(0, c.endsAt - now);
    return {
      state: remainingMs === 0 ? 'finished' : 'running',
      remainingMs,
      durationMs: c.durationMs,
      prepRemainingMs: 0,
    };
  }

  return {
    state: c.state,
    remainingMs: c.remainingMs ?? c.durationMs,
    durationMs: c.durationMs,
    prepRemainingMs: 0,
  };
}

// Um só par de timers para todas as telas: consulta o servidor 1×/s e
// redesenha 5×/s com a conta local (o segundo vira na hora certa sem
// precisar de uma requisição por quadro).
function subscribe(fn) {
  listeners.add(fn);
  if (listeners.size === 1) {
    pull();
    pollTimer = setInterval(pull, 1000);
    tickTimer = setInterval(emit, 200);
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) {
      clearInterval(pollTimer);
      clearInterval(tickTimer);
      pollTimer = tickTimer = null;
    }
  };
}

export function useChrono() {
  const [snapshot, setSnapshot] = useState(readDisplay);

  useEffect(() => subscribe(() => setSnapshot(readDisplay())), []);

  return snapshot;
}

// Display helper that picks the right text based on state.
export function chronoDisplayText(snapshot) {
  if (snapshot.state === 'preparing') {
    return String(Math.max(1, Math.ceil(snapshot.prepRemainingMs / 1000)));
  }
  return formatChronoTime(snapshot.remainingMs);
}
