const json = (r) => r.json().then((data) => {
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
});

const post = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(json);

// channel: 'main' (Sons na caixa, aba Porão) ou 'phone' ("Som no telefone", aba
// Quarto). Cada canal tem suas próprias caixas e sua própria reprodução.
export const soundApi = {
  list: (channel) => fetch(`/api/sound/list?channel=${channel || 'main'}`).then(json),

  play: (file, loop, channel) => post('/api/sound/play', { file, loop, channel }),

  stop: (channel) => post('/api/sound/stop', { channel }),

  // volume da CAIXA ao vivo; com device ajusta só aquela caixa
  volume: (volume, device, channel) => post('/api/sound/volume', { volume, device, channel }),

  // volume específico de um SOM (vale na próxima vez que tocar)
  soundVolume: (file, volume, channel) => post('/api/sound/sound-volume', { file, volume, channel }),

  // apelido do SOM na tela (vazio volta ao nome do arquivo)
  soundName: (file, name, channel) => post('/api/sound/sound-name', { file, name, channel }),

  devices: (channel) => fetch(`/api/sound/devices?channel=${channel || 'main'}`).then(json),

  setOutputs: (outputs, channel) => post('/api/sound/outputs', { outputs, channel }),
};
