# Ponte Telegram ↔ ATLAS

Recebe alertas do TradingView (webhook) e do robô de papel web, envia para um chat/canal do Telegram, e expõe a config do robô editável por comandos do bot.

## Setup

1. Crie um bot no Telegram com @BotFather → copie o token.
2. Obtenha o chat_id do grupo/canal onde os alertas serão postados (adicione o bot e use @userinfobot ou a API getUpdates).
3. Defina as variáveis de ambiente:

   ```
   TELEGRAM_BOT_TOKEN=123456:ABC...
   TELEGRAM_CHAT_ID=-1001234567890
   PORT=8799
   WEBHOOK_SECRET=um-segredo-opcional
   ```

4. Rode:

   ```
   cd telegram-bridge
   npm start
   ```

5. (Opcional) Registre o webhook do bot para receber comandos:

   ```
   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://SEU-HOST/telegram/webhook"
   ```

   Para uso local, use um túnel (ngrok/cloudflared) ou polling manual.

## Rotas

- `GET  /health` — ok
- `GET  /config` — config atual (o robô web lê ao carregar; envie `x-atlas-secret` se configurado)
- `POST /config` — atualiza config (JSON parcial)
- `POST /alert`  — envia alerta ao Telegram. Body JSON:
  `{ "source": "tradingview|robo", "type": "entry|close", "symbol": "BTCUSDT", "tf": "15m", "side": 1|-1, "price": 123, "entry": 123, "exit": 124, "motivo": "reversão", "total": 1.66, "r": 0.5, "gradient": "verde forte" }`
- `POST /telegram/webhook` — recebe updates do Telegram (comandos)

## Comandos do bot

- `/start`, `/help` — ajuda
- `/status` — config + último alerta
- `/config` — config completa
- `/set <chave> <valor>` — edita config. Ex: `/set tf 15m`, `/set sinal quantum`, `/set telegramAlerts false`, `/set limiar 0.6`

## TradingView (Pine ATLAS v11)

Crie um alerta em cima do indicador ATLAS v11 e configure o webhook para `https://SEU-HOST/alert` com o payload JSON (variáveis do TradingView):

```
{"source":"tradingview","type":"entry","symbol":"{{ticker}}","tf":"{{interval}}","side":"{{strategy.order.action}}","price":"{{close}}"}
```

Os `alertcondition` disponíveis: ATLAS BUY/SELL, SQUEEZE iniciado, StochRSI H1, MTF forte de ALTA/BAIXA, BT entrada LONG/SHORT.

## Nota sobre "falar com o bot"

O bot responde a comandos (não a linguagem natural). Para editar config use `/set`. O robô web sincroniza a config ao carregar a página (ou via botão "sync" se exposto). Editar inputs do Pine no TradingView não é possível via bot — esses são definidos na UI do TradingView.
