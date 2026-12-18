# Fechadura CTL20H

Card na aba **Porão**. Um botão: **🔓 Abrir porta**.

## O que o botão dispara

1. **No clique**, os dois sons saem juntos, cada um na sua caixa (sem esperar a nuvem):
   - **selamento** (`selamento.mp3`) só na **JBL Go 4**;
   - **trovão** (`trovao.mp3`) só nos **Alto-falantes (High Definition Audio Device)** do PC. O Parar corta o trovão.

   As caixas ficam em `doorSound` no `sound-config.json` (`device`, `thunderDevice`; pedaço do nome, o "2- " do Windows é ignorado). Caixa desligada não impede a porta de abrir.
2. **Abre a porta** (comando na nuvem).
3. Quando a Tuya aceita o comando, o servidor dispara a **fita de LED e o selo piscando juntos**, de 800 em 800ms. Os dois estão no mesmo Smart IR (porão), então é um efeito só, que alterna `on/off` e `selo-on/selo-off`. Continua até alguém apertar **Parar** no card Piscar.

Se a abertura falhar, o pisca-pisca não é disparado (os sons já tocaram no clique).

## Como funciona

A CTL20H é Bluetooth e fica pendurada no gateway CDT02. O código ([`fechadura.js`](../fechadura.js)) usa dois canais:

| Canal | Para quê | Custo |
|-------|----------|-------|
| **LAN** (gateway, tuyapi 3.4 + `cid` da fechadura) | bateria, trava automática, aviso de que a fechadura reagiu | ~50ms, sem cota |
| **Nuvem** (OpenAPI Tuya) | o comando de abrir (`password-ticket` + `password-free/open-door`) | 1 ida e volta, ~240ms |

O dp 61 (abrir) só aceita payload assinado com chave emitida pela nuvem, por isso o comando ainda passa por ela.

## Por que abre rápido

Tudo o que dá para pagar antes é pago antes, em segundo plano:

- **Conexão HTTPS sempre aberta**: um `GET /` sem assinatura a cada 25s, que não gasta cota. Sem isso a primeira chamada paga ~500ms de TCP+TLS.
- **Token** renovado pelo `refresh_token` 5min antes de vencer (vale 2h).
- **Bilhete sempre pronto**: pedido na subida, renovado quando vence e logo depois de cada abertura (é de uso único).

No clique sobra só o `open-door`. Se a Tuya recusar o bilhete (`2327`), pede outro e tenta mais uma vez.

Comportamento da Tuya conferido em 2026-10-28: enquanto um token ou bilhete vale, ela devolve **o mesmo**, e `expire_time` é o tempo que **sobra**. Só dá para trocar o token antes da hora pelo `refresh_token`.

## Medição

Toda abertura vai para o log do servidor:

```
[fechadura] aberta: nuvem 245ms, fechadura reagiu em 2130ms
```

"Reagiu" é a primeira mensagem que a fechadura manda pela LAN depois do comando. A fechadura não tem DP de estado da trava, então esse é o sinal mais próximo de "abriu" que existe. O card mostra os dois tempos. Se algum dia aparecer `dp 61 na LAN` no log, é o payload que a nuvem mandou. Vale guardar: com ele dá para testar abrir direto pela LAN.

## Config

`fechadura.json` (gitignored; modelo em `fechadura.example.json`): ids, `cid`, local key e IP do gateway. As credenciais da nuvem vêm de `TUYA_ACCESS_ID`/`TUYA_ACCESS_SECRET` ou do configstore do `@tuyapi/cli`. Não precisam estar no arquivo.

Se o gateway não responder no IP configurado (DHCP), o módulo passa a procurá-lo na rede.

## Endpoints

```
GET  /api/fechadura        → { ready, lan, cloud, battery, autoLock, last }   (memória, sem nuvem)
POST /api/fechadura/abrir  → { ok, sentMs, hadTicket }
```

## Diagnóstico

`npm run lock:check` sobe o módulo, espera o bilhete e a LAN, e **não abre a porta** (pedir bilhete não mexe na fechadura).

| Erro | Ação |
|------|------|
| Smart Lock Open Service não assinado | trial vencido: reassinar em iot.tuya.com → Cloud → projeto → Service API |
| Gateway offline / fora da LAN | ligar o gateway; conferir IP/local key em `fechadura.json` |
