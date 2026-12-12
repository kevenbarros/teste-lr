import { readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = join(__dirname, 'chrono-state.json');

export const DEFAULT_DURATION_MS = 60 * 60 * 1000; // 1 hora
export const DEFAULT_PREP_MS = 3000;               // 3, 2, 1

// Cronômetro do jogo. Mora aqui, no servidor, para que QUALQUER navegador da
// rede veja o mesmo número — antes ele vivia no localStorage, então só a
// máquina que apertou "Start" sabia o tempo.
//
// O estado guarda instantes absolutos (endsAt, prepEndsAt), não "faltam X":
// assim cada tela calcula o restante sozinha e continua correndo entre as
// consultas, sem depender de o servidor mandar tique a tique.
let state = load() ?? {
  state: 'idle',
  remainingMs: DEFAULT_DURATION_MS,
  durationMs: DEFAULT_DURATION_MS,
};

function load() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf-8'));
  } catch {
    return null; // primeira execução, ou arquivo corrompido
  }
}

// Grava em disco a cada mudança (são poucas: start/pause/stop/±30s). É o que
// faz o `node --watch` reiniciar no meio de um jogo sem zerar o relógio.
function save(next) {
  state = next;
  try {
    writeFileSync(STATE_FILE, JSON.stringify(state));
  } catch { /* disco cheio/sem permissão: segue com o estado em memória */ }
  return snapshot();
}

// Estado efetivo num instante: "running" com endsAt no passado já é
// "finished", e "preparing" com o preparo vencido já está correndo. As telas
// fazem essa mesma conta para desenhar; aqui ela serve para pause e ±30s
// tratarem o caso certo.
function effective(now) {
  if (state.state === 'preparing') {
    if (now < state.prepEndsAt) return 'preparing';
    return now >= state.endsAt ? 'finished' : 'running';
  }
  if (state.state === 'running') {
    return now >= state.endsAt ? 'finished' : 'running';
  }
  return state.state;
}

export function snapshot() {
  // `now` vai junto para a tela corrigir a diferença de relógio entre a
  // máquina dela e esta — sem isso, dois computadores com horas diferentes
  // mostrariam tempos diferentes.
  return { now: Date.now(), chrono: state };
}

// Start: pausado volta de onde parou; o resto entra no preparo 3-2-1 e passa
// a correr sozinho quando ele vence.
export function start(durationMs = DEFAULT_DURATION_MS, prepMs = DEFAULT_PREP_MS) {
  const now = Date.now();
  if (state.state === 'paused' && state.remainingMs > 0) {
    return save({ state: 'running', endsAt: now + state.remainingMs, durationMs: state.durationMs });
  }
  return restart(durationMs, prepMs);
}

// Começa de novo do zero (botão Restart) — ignora a retomada de pausa.
export function restart(durationMs = DEFAULT_DURATION_MS, prepMs = DEFAULT_PREP_MS) {
  const now = Date.now();
  return save({
    state: 'preparing',
    prepEndsAt: now + prepMs,
    endsAt: now + prepMs + durationMs,
    durationMs,
  });
}

export function pause() {
  const now = Date.now();
  // Só faz sentido com o tempo andando.
  if (effective(now) !== 'running') return snapshot();
  return save({
    state: 'paused',
    remainingMs: Math.max(0, state.endsAt - now),
    durationMs: state.durationMs,
  });
}

export function stop(durationMs = DEFAULT_DURATION_MS) {
  const d = state.durationMs ?? durationMs;
  return save({ state: 'idle', remainingMs: d, durationMs: d });
}

// Soma (ou subtrai, se negativo) tempo em qualquer estado.
export function add(extraMs) {
  const now = Date.now();
  switch (effective(now)) {
    case 'running':
    case 'preparing':
      return save({ ...state, endsAt: Math.max(now, state.endsAt + extraMs) });
    case 'paused':
      return save({ ...state, remainingMs: Math.max(0, state.remainingMs + extraMs) });
    case 'idle': {
      const next = Math.max(0, (state.remainingMs ?? state.durationMs) + extraMs);
      return save({ ...state, remainingMs: next });
    }
    case 'finished':
      // Ressuscita só com tempo a mais; tirar tempo de um jogo encerrado
      // não quer dizer nada.
      if (extraMs <= 0) return snapshot();
      return save({ state: 'running', endsAt: now + extraMs, durationMs: state.durationMs });
    default:
      return snapshot();
  }
}
