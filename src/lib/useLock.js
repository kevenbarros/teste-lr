import { useCallback, useEffect, useState } from 'react';
import { lockApi } from './lockApi.js';

// Rótulos do dp 21 (alarm_lock). A fechadura reporta o ÚLTIMO alarme e nunca
// limpa o campo, então na tela isso é "último evento", não "alarme ativo".
export const ALARM_LABELS = {
  wrong_finger: 'digital incorreta',
  wrong_password: 'senha incorreta',
  wrong_card: 'cartão incorreto',
  wrong_face: 'rosto incorreto',
  wrong_unlock: 'tentativa de abertura inválida',
  tongue_bad: 'lingueta travada',
  too_hot: 'temperatura alta',
  unclosed_time: 'porta ficou aberta',
  tongue_not_out: 'lingueta não saiu',
  pry: 'tentativa de arrombamento',
  key_in: 'chave inserida',
  low_battery: 'bateria baixa',
  power_off: 'bateria esgotada',
  shock: 'vibração detectada',
  defense: 'alarme armado',
};

// Status da fechadura pela nuvem. Intervalo bem maior que o dos cards locais
// (4s) de propósito: cada refresh são 2 chamadas na OpenAPI da Tuya, que tem
// cota diária — 15s já deixa a tela viva sem queimar requisições.
export function useLock(intervalMs = 15000) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    try {
      setInfo(await lockApi.status());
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
