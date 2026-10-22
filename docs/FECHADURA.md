# Fechadura CTL20H (pelo gateway Bluetooth)

Card na aba **Porão**, primeira coluna, abaixo da lâmpada.

## Os dois dispositivos

| Papel | Nome na Tuya | ID | Como fala |
|-------|--------------|----|-----------|
| Ponte | Wireless Bluetooth gateway (CDT02) | `ebcfeb0b3c3d916335odsh` | Wi-Fi |
| Fechadura | CTL20H SmartLock | `eb0123teegvywbfa` | **Bluetooth**, só pelo gateway |

A fechadura é **sub-device** do gateway (`node_id` `1cb89f503e29afa9`). Os outros
dois cadeados P02-PADLock da conta também penduram no mesmo gateway.

## Por que NÃO é local (ao contrário das lâmpadas e do Smart IR)

O resto do projeto fala direto com os aparelhos por `tuyapi` na LAN. A fechadura
não dá: ela não tem IP — quem está no Wi-Fi é o gateway. E o problema não é só
de rede, é o protocolo do DP de abrir:

| DP | Código | O que é |
|----|--------|---------|
| 61 | `remote_no_dp_key` | **abertura remota sem senha, com chave** — raw, exige payload assinado |
| 73 | `remote_pd_setkey_check` | configura a chave que o dp 61 valida |
| 71 | `ble_unlock_check` | abertura por Bluetooth, também com código de verificação |

Não existe um DP booleano tipo `switch` para destrancar. O dp 61 só aceita um
payload assinado com uma chave temporária que **a nuvem emite** — é exatamente
isso que o par `password-ticket` + `open-door` faz. Por isso o caminho é a
OpenAPI, implementada em [`tuyaCloud.js`](../tuyaCloud.js).

Mandar um DP solto por `tuyapi` (mesmo com `cid` de sub-device) **não abre** a
porta. O que o caminho local alcançaria são só os DPs simples de ajuste.

### Endereçamento local (tem, mas não destranca)

`tuya-cloud.json` guarda também o que seria preciso para falar com a fechadura
pela LAN: `gatewayKey` (local key do gateway) e `lockCid` (a fechadura como
sub-device). Os outros dois cadeados usam o mesmo gateway e a mesma key, cada
um com seu cid:

| Sub-device | cid |
|------------|-----|
| CTL20H SmartLock | `1cb89f503e29afa9` |
| P02-PADLock 3 | `e7ffdd8248bb085d` |
| Cadeado | `e5dcd02dc407ba80` |

Ter a key e o cid resolve **endereçamento**, não **autorização**: dá para ler
estado e escrever `automatic_lock`/`beep_volume` pela LAN sem gastar cota da
OpenAPI, mas o dp 61 continua exigindo a chave que só a nuvem emite. Ou seja,
isso **não substitui** a assinatura do Smart Lock Open Service para abrir.

Hoje esses campos estão guardados e ainda não são lidos — o status e os ajustes
passam pela nuvem, que está testada. Migrar para local é opcional (ganho: sem
cota, sem internet).

## Pré-requisito: assinar a API de fechaduras ✅ feito

Os endpoints `door-lock/*` ficam num serviço separado da Tuya. Ele **já está
assinado** neste projeto desde 2026-10-21 — `npm run lock:check` emite o
`password-ticket` sem erro.

Se um dia voltar a aparecer:

```
code 28841101 — No permissions. This API is not subscribed.
```

significa que o trial expirou. Para reassinar (é gratuito):

1. [iot.tuya.com](https://iot.tuya.com) → **Cloud** → seu projeto
2. aba **Service API** → **Go to Authorize**
3. assine **Smart Lock Open Service** e autorize no projeto

Se estiver sem assinatura, o botão **Abrir porta** devolve a mensagem acima já
traduzida, em vez de falhar calado. O resto do card (bateria, estado, trava
automática, bipes) continua funcionando mesmo assim — passa pelo controle
genérico de dispositivos, que é outra assinatura.

⚠️ **O trial tem prazo.** Foi um trial expirado (IoT Core) que já derrubou a
openapi deste projeto antes. Quando a abertura parar do nada, suspeite disso
primeiro e rode `npm run lock:check`.

## Credenciais

`tuya-cloud.json` (gitignored; modelo em `tuya-cloud.example.json`):

```json
{
  "accessId": "", "accessSecret": "", "region": "us",
  "lockId": "eb0123teegvywbfa",
  "gatewayId": "ebcfeb0b3c3d916335odsh"
}
```

Com `accessId`/`accessSecret` vazios ele cai, nesta ordem, em
`TUYA_ACCESS_ID`/`TUYA_ACCESS_SECRET` e depois em
`~/.config/configstore/@tuyapi/cli.json` — as credenciais que o
`npx @tuyapi/cli wizard` já salvou. É assim que está hoje: **sem segredo
duplicado no repo**.

## Endpoints

```
GET  /api/lock/status      → { online, battery, alarm, autoLock, beepVolume, gateway }
GET  /api/lock/config      → ids e nomes (sem segredos)
POST /api/lock/config      → { lockId?, gatewayId?, accessId?, ... }  (persiste)
POST /api/lock/unlock      → abre a porta (ticket + open-door)
POST /api/lock/function    → { code, value }  só automatic_lock e beep_volume
```

O status é consultado a cada **15s** (não 4s como os cards locais): cada
refresh são 2 chamadas na OpenAPI, que tem cota diária.

### O endpoint certo é `open-door` (e não existe "trancar")

Levantado empiricamente em 2026-10-21, sondando cada candidato com um
`ticket_id` inválido — path errado responde `1108`, path certo responde `2327
ticket is illegal`, e a fechadura não se move em nenhum dos dois:

| Path | Resposta |
|------|----------|
| `/v1.0/devices/{id}/door-lock/password-free/**open-door**` | ✅ existe (`2327`) |
| `/v1.1/devices/{id}/door-lock/password-free/open-door` | ✅ existe (`2327`) |
| `/v1.0/smart-lock/devices/{id}/password-free/door-operate` | ✅ existe (`2327`) |
| `…/password-free/door-operate` | ❌ `1108` |
| `…/close-door`, `…/lock-door`, `…/door-operate`, `…/remote-unlock` | ❌ `1108` |

Duas consequências:

1. **`open-door` não aceita `open: true/false`** — ele só abre. O corpo é
   `{ ticket_id }`.
2. **Não há comando de trancar.** Por isso o card não tem botão 🔒: quem tranca
   é a fechadura sozinha, pelo dp 33 (`automatic_lock`), exposto como
   *"Trancar sozinha depois de abrir"*.

Se precisar sondar endpoints de novo, use sempre `ticket_id` inválido — é o que
separa "path não existe" de "path existe" sem acionar a porta.

Toda abertura é logada no console do servidor com data e hora — a API de
registros da Tuya (`open-logs`) é outro serviço assinado à parte.

## Segurança do botão

**Abrir porta** é de dois toques: o primeiro vira *Confirmar abertura* (laranja)
e desarma sozinho em 6s. Evita destrancar a porta com um clique perdido numa
tela que também tem lâmpadas e sons.

## Checar sem testar na porta

```bash
npm run lock:check
```

Testa em ordem: credenciais → token → gateway/fechadura online → API de
fechaduras assinada. O último passo pede um `password-ticket` (bilhete
temporário) — **não abre a porta**, porque sem o `open-door` depois dele a
fechadura não se move. Sai com código 0 só quando está tudo pronto.

## Troubleshooting

| Sintoma | Causa | Ação |
|---------|-------|------|
| "API de fechaduras não está habilitada" | serviço não assinado | assine Smart Lock Open Service (acima) |
| "Dispositivo offline" | gateway desligado/sem Wi-Fi | ligar o gateway e esperar; o card mostra o estado dele em linha separada |
| Card diz "fora de alcance" com gateway online | fechadura fora do alcance Bluetooth | aproximar o gateway da porta |
| "Credenciais da Tuya ausentes" | sem `tuya-cloud.json`, sem env, sem configstore | rodar `npx @tuyapi/cli wizard` ou preencher o json |
| "Token da Tuya inválido" | accessId/Secret errados | conferir no console da Tuya |
| `uri path invalid` (1108) ao abrir | endpoint errado — foi o bug de 2026-10-21, quando o código usava `door-operate` | tem que ser `password-free/open-door`; ver a tabela de paths acima |
| "Bilhete de abertura recusado" (2327) | ticket expirou ou foi reusado | tentar de novo; cada abertura pede um ticket novo |

> **Estado em 2026-10-21:** API assinada, gateway online (LAN `192.168.1.16`,
> protocolo 3.4), fechadura alcançável, bateria ~90%. Verificados contra a nuvem
> real: status, assinatura das chamadas, tratamento de erro, **emissão do
> password-ticket** e a **existência do path `open-door`** (via ticket inválido).
> O `open-door` com ticket válido — o comando que destranca de fato — ainda não
> foi disparado por aqui.

## Arquivos

| Arquivo | Papel |
|---------|-------|
| [`tuyaCloud.js`](../tuyaCloud.js) | cliente da OpenAPI (assinatura, token) + fechadura |
| `tuya-cloud.json` | ids e credenciais (gitignored) |
| [`src/lib/lockApi.js`](../src/lib/lockApi.js) | fetch dos endpoints |
| [`src/lib/useLock.js`](../src/lib/useLock.js) | hook de status (15s) + rótulos de alarme |
| [`src/components/LockCard.jsx`](../src/components/LockCard.jsx) | o card |
| [`src/pages/Porao.jsx`](../src/pages/Porao.jsx) | onde o card entra |
