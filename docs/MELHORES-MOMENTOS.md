# Melhores momentos

Botão **★ Momento** na barra de cima: grava os últimos 15s (+5s depois) de todas as
câmeras. No **Finalizar jogo**, os clipes vão para a equipe escolhida e dá para
**Gerar vídeo** (abertura com nome da equipe, data, sala e tempo + os clipes) ou
**Apagar** (o cliente não quis). Os vídeos ficam na aba **Momentos**, onde dá para
assistir e baixar, inclusive de outro computador da rede (`http://IP-DESTE-PC:5757/momentos`).

## Como funciona

As câmeras não gravam nada (não têm cartão). O servidor (`momentos.js`) puxa o vídeo
ao vivo de cada câmera por RTSP, do mesmo jeito que o VMS, e guarda **só o último
minuto** no disco, em pedaços de 2s (`momentos/buffer/`). O botão junta os pedaços
que cobrem o momento num clipe. Por isso **este computador precisa estar ligado com
o servidor rodando durante o jogo**: sem o buffer, não tem passado para recortar.

- A gravação não recodifica (`-c copy`): quase não usa CPU.
- A montagem do vídeo final recodifica para H.264 1080p (toca em qualquer lugar).
  Leva alguns minutos por equipe e roda uma de cada vez.
- O ffmpeg vem junto no `npm install` (pacote `ffmpeg-static`). Nada para instalar.

## Configurar

1. Copie `momentos-config.example.json` para `momentos-config.json` (fica fora do
   git porque tem a senha das câmeras).
2. Em `cameras`, coloque o endereço RTSP de cada câmera. Padrões comuns:
   - Intelbras / Dahua: `rtsp://USUARIO:SENHA@IP:554/cam/realmonitor?channel=1&subtype=0`
   - Hikvision: `rtsp://USUARIO:SENHA@IP:554/Streaming/Channels/101`
   - No VMS, o endereço costuma aparecer nas propriedades da câmera.
   - Teste antes no VLC: Mídia → Abrir fluxo de rede → cole o endereço.
   - Senha com `@`, `:` ou `#` precisa ir codificada (`@` → `%40`).
3. Na configuração de cada câmera (pelo navegador, no IP dela), deixe o
   **intervalo de I-frame / GOP** em 1–2s (ex.: igual ao FPS). Sem isso o clipe
   pode sair com alguns segundos a mais ou a menos.
4. Reinicie o servidor. A aba Momentos mostra cada câmera com o status `gravando`.

### Opções

| Campo | Padrão | O que é |
|---|---|---|
| `preSeconds` | 15 | segundos antes do botão |
| `postSeconds` | 5 | segundos depois do botão (a reação continua) |
| `bufferSeconds` | 60 | quanto passado fica guardado |
| `retentionDays` | 30 | vídeos de equipe somem depois disso (0 = nunca) |
| `storageDir` | `./momentos` | pasta dos vídeos (pode ser outro disco) |
| `title` | Melhores momentos | texto em cima do nome da equipe na abertura |

Por câmera: `enabled: false` desliga, `audio: false` ignora o microfone,
`transcode: true` recodifica (só para câmera que não funciona copiando; gasta CPU).

## Cuidados

- Cada câmera aceita poucas conexões RTSP ao mesmo tempo (geralmente 3 a 6). Este
  sistema usa uma e o VMS usa outra.
- O botão ignora um segundo clique dentro de 3s.
- Clipes de um momento apertado logo antes do Finalizar jogo entram na equipe certa:
  a atribuição espera o clipe terminar.
- LGPD: são imagens de clientes. Vale avisar no agendamento e manter a retenção ligada.

## Pastas

```
momentos/
  buffer/<camera>/*.ts          último minuto (apaga sozinho)
  jogos/pendente/               clipes do jogo em andamento
  jogos/<data>_<hora>_<equipe>/ meta.json, clips/, video.mp4
```
