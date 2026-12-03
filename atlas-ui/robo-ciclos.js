// VECTRA · Robô de ciclos: modo de teste (operação em papel)
//
// A aba roda o motor de verdade, vela por vela, como se estivesse operando:
// abre a posição, coloca as travas da escada, mostra o livro de ordens vivo,
// marca cada giro no gráfico e acumula o resultado do dia.
//
// Regras do motor (relatório técnico de 20/11/2026):
//   entrada  cruzamento EMA8 x EMA16 com RSI (>55 compra, <45 venda)
//   stop     1,0 ATR
//   alvo     2,0 R
//   escada   travas em 1/3, 2/3, 3/3, 4/3 e 5/3 de R, fator 0,60
  //   trava    alvo +1,0 R, corte -0,5 R
(function () {
  'use strict';
  if (document.getElementById('robo-ciclos-card')) return;

  var PONTE = (function () {
    try { return (localStorage.getItem('vx_velas_url') || 'https://vectra-velas.onrender.com/velas').replace(/\/velas.*$/, ''); }
    catch (e) { return 'https://vectra-velas.onrender.com'; }
  })();

  // corte da trava em 2,0R: cortar cedo a perna travada era o que mais custava.
  // Medido desde o halving nos três tempos (tools/sim-halving.mjs), com a
  // contabilidade de perna corrigida: 15m +2.322,90 (era +1.345,37 em 0,5R),
  // 1h +2.894,52 (era +2.416,00), 4h +1.714,69 (era +1.617,75).
  // trava alvo 0,75R: na matriz refeita (tools/oos-matriz.mjs) é a melhor soma
  // nos três tempos, tanto em 2024-25 quanto em 2026 — 15m +1.685,22/+751,72,
  // 1h +1.876,20/+957,70, 4h +1.706,05/+478,37.
  // corte = null: a trava não tem stop (só sai no alvo ou no fim do ciclo).
  // corte = 0: stop no PRÓPRIO preço da trava — sai no zero a zero, que é o
  // comportamento do dono no cTrader (a venda dá breakeven na ordem e o
  // contrato se anula; quem paga o movimento é a principal). Antes o 0 era
  // sentinela de "sem stop" e o zero a zero não dava para ser testado.
  // corte > 0: stop a tantos R do nível, acima (compra) ou abaixo (venda).
  var CFG = { ativo: 'BTCUSDT', tf: '15m', lote: 0.01, fator: 0.6, alvo: 2, stop: 1, corte: null, alvoTrava: 0.75, limiar: 0.5, rearmes: 4,
              sinal: 'emasmtf', alvos: 'atr', filtro: 'base', hedge: 'auto', veto: '',
              // 'contraria' = cada trava é uma posição de lado oposto (relatório de
              // 20/11). 'parcial' = a trava encerra parte da principal no nível, sem
              // posição contrária e sem stop/alvo próprio (o mecanismo que o dono descreve).
              travaModo: 'contraria', niveis: [1 / 3, 2 / 3, 1, 4 / 3, 5 / 3],
              // REARME: quantas pernas da escada podem voltar por ciclo e de que
              // modo. O livro é relido: quando uma perna anula no zero a zero,
              // outra é recolocada. Medido desde o halving com corte 0 (0,60 de
              // fator, alvo 0,75R): 'mesmo' ganha dos três modos e de não rearmar
              // em todos os tempos — 15m +301,47 contra +195,51; 1h +2.202,80
              // contra +1.848,51; 4h +1.569,91 contra +1.472,83. O limite 6 já
              // entrega o ganho (3 = +289,63 e 12 = +302,54 no 15m).
              rearmarTravas: 6, rearmeModo: 'mesmo',
              // protegeDepois: leva a trava ao zero a zero só depois de X R de
              // lucro (0 = nunca; o corte fica onde está).
              protegeDepois: 0,
              // FILTRO DE CLÍMAX: com o Effort Oscillator ligado (osc = dir × vol/volMa20 × range/atr14),
              // só entra a operação quando o clímax |osc| >= 3 confirma o lado. Medido em
              // tools/fx-indicadores.mjs: multClimax 3,0 separa os ciclos bons dos ruins.
              // SAIDA por reversao: com a operacao aberta, o Neon Rainbow (KAMA 100 x
              // DEMA 21) ou a divergencia do CVD contra o preco confirmam o lado contrario
              // e fecham a posicao no extremo da vela. Nao cria lado: so responde a uma
              // reversao confirmada. 'neon' | 'cvd' | 'neon+cvd' | 'off'.
              climaxFiltro: true,
              // CAMADA 2: filtro de qualidade (confluência real). Bloqueia entrada quando
              // DI/ADX/CVD/Confluência contradizem o lado. Medido no relatório.
              confluenciaFiltro: true,
              // GANN (Vectra Gann Matrix): filtro de timing + ângulo
              gannFiltro: false,
              // FVG (Vectra Liquidity Void): filtro de zonas de liquidez + ímã
              fvgFiltro: true,
              // BTC.D (Vectra Correlation): filtro de regime macro (requer dados externos)
              btcdFiltro: false,
              // Sniper Trigger (ZEMA-KAMA Offset): gatilho alternativo de entrada
              sniperFiltro: true,
              // Institutional 200 Matrix: filtro de tendência macro (EMA 200 vs SMA 199)
              matrix200Filtro: true,
              // Quantum Tri-TF (Vectra Quantum): Stoch-RSI multi-TF + CVD normalizado + triângulo temporal
              quantumFiltro: true,
              // Telegram bridge: alertas de entrada/fechamento e sync de config.
              telegramBridgeUrl: 'http://127.0.0.1:8799',
              telegramAlerts: false,
              // GRID (Vectra Imperial Grid): escalonamento no recuo com saída coletiva
              modo: 'simples',            // 'simples' | 'grid'
              gridMaxOrdens: 4,
              gridStepAtr: 0.8,
              gridLotMult: 1.3,
              gridTpAtrMul: 1.2,
              gridMaxSlAtr: 3.8,
              useRevTp: true,
              reversao: 'neon+cvd' };

  var effortCache = { velas: null, res: null };

  // Telegram bridge: envio de alertas (entrada/fechamento) e sync de config.
  function tgUrl() { return (CFG.telegramBridgeUrl || '').replace(/\/$/, ''); }
  function tgAlert(payload) {
    if (!CFG.telegramAlerts) return;
    var url = tgUrl();
    if (!url) return;
    try {
      fetch(url + '/alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ symbol: CFG.ativo, tf: CFG.tf }, payload))
      }).catch(function (e) { console.warn('[tg] alerta falhou:', e && e.message); });
    } catch (e) { console.warn('[tg] alerta erro:', e && e.message); }
  }
  function tgSyncConfig() {
    var url = tgUrl();
    if (!url) return;
    fetch(url + '/config').then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.ok && j.config) {
        Object.keys(j.config).forEach(function (k) { if (k in CFG) CFG[k] = j.config[k]; });
        console.log('[tg] config sincronizada');
      }
    }).catch(function (e) { console.warn('[tg] sync falhou:', e && e.message); });
  }

  var S = {
    velas: [], ind: null, dir: null, motor: null,
    chart: null, serie: null, ema8: null, ema16: null, linhas: [], marcadores: [],
    teste: null, timer: null, ms: 220, indice: 0
  };
  var el = {};
  var C = { tinta: '#1c1c1e', fraco: '#8a8f98', linha: '#e4e4e6', vermelho: '#c8102e', verde: '#1f7a4d', ouro: '#c8a000' };

  function n(v, c) { var x = Number(v); if (!isFinite(x)) return '--'; return x.toLocaleString('pt-BR', { minimumFractionDigits: c == null ? 2 : c, maximumFractionDigits: c == null ? 2 : c }); }
  function usd(v) { return (v >= 0 ? '+' : '') + n(v, 2); }
  function hhmm(t) { var d = new Date(t * 1000); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function diahora(t) { var d = new Date(t * 1000); return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + ' ' + hhmm(t); }
  function segTf(tf) {
    var mapa = { '1s': 1, '5s': 5, '15s': 15, '30s': 30, '1m': 60, '3m': 180, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 };
    return mapa[tf] || 900;
  }

  /* ── indicadores ─────────────────────────────────────────────────── */
  function ema(src, p) { var k = 2 / (p + 1), o = [], s = null; for (var i = 0; i < src.length; i++) { s = s === null ? src[i] : src[i] * k + s * (1 - k); o.push(s); } return o; }
  function rsiCalc(src, p) {
    var o = new Array(src.length).fill(50), g = 0, l = 0;
    for (var i = 1; i < src.length; i++) {
      var d = src[i] - src[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i === 1) { g = up; l = dn; } else { g = (g * (p - 1) + up) / p; l = (l * (p - 1) + dn) / p; }
      o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return o;
  }
  function atrCalc(v, p) {
    var tr = [0], o = new Array(v.length).fill(null), s = null;
    for (var i = 1; i < v.length; i++) tr[i] = Math.max(v[i].high - v[i].low, Math.abs(v[i].high - v[i - 1].close), Math.abs(v[i].low - v[i - 1].close));
    for (var j = p; j < v.length; j++) {
      if (s === null) { var q = 0; for (var k = j - p + 1; k <= j; k++) q += tr[k]; s = q / p; }
      else s = (s * (p - 1) + tr[j]) / p;
      o[j] = s;
    }
    return o;
  }
  function smaCalc(src, p) {
    var o = new Array(src.length).fill(null), s = 0;
    for (var i = 0; i < src.length; i++) {
      s += src[i];
      if (i >= p) s -= src[i - p];
      if (i >= p - 1) o[i] = s / p;
    }
    return o;
  }
  // RevRSI: preço no qual o RSI atinge o nível alvo (70 compra / 30 venda).
  // Fórmula reversa do RSI de Wilder. Usado como teto/piso de saída no Grid.
  function revRsiCalc(cl, alvoRsi, len) {
    len = len || 14;
    var n = cl.length;
    var out = new Array(n).fill(null);
    // RMA do up/down
    var avgUp = 0, avgDn = 0, init = false, cnt = 0;
    for (var i = 1; i < n; i++) {
      var up = Math.max(cl[i] - cl[i - 1], 0);
      var dn = Math.max(cl[i - 1] - cl[i], 0);
      if (!init) {
        avgUp += up; avgDn += dn; cnt++;
        if (cnt >= len) { avgUp /= len; avgDn /= len; init = true; }
        continue;
      }
      avgUp = (avgUp * (len - 1) + up) / len;
      avgDn = (avgDn * (len - 1) + dn) / len;
      var x = (len - 1) * (avgDn * alvoRsi / (100 - alvoRsi) - avgUp);
      out[i] = x >= 0 ? cl[i] + x : cl[i] + x * (100 - alvoRsi) / alvoRsi;
    }
    return out;
  }
  // ZEMA: Zero-Lag EMA. Antecipa a curva subtraindo o lag estimado.
  function zemaCalc(cl, len) {
    len = len || 8;
    var lag = Math.max(1, Math.floor((len - 1) / 2));
    var src = cl.map(function (c, i) { return i >= lag ? c + (c - cl[i - lag]) : c; });
    return ema(src, len);
  }
  // KAMA: Kaufman Adaptive Moving Average com Efficiency Ratio.
  // Retorna { kama: array, er: array }.
  function kamaCalc(cl, len) {
    len = len || 21;
    var n = cl.length;
    var kama = new Array(n).fill(null);
    var er = new Array(n).fill(0);
    var fastSc = 2.0 / (2.0 + 1.0);
    var slowSc = 2.0 / (30.0 + 1.0);
    var prev = null;
    for (var i = 0; i < n; i++) {
      if (i < len) { kama[i] = cl[i]; continue; }
      var change = Math.abs(cl[i] - cl[i - len]);
      var vol = 0;
      for (var j = i - len + 1; j <= i; j++) vol += Math.abs(cl[j] - cl[j - 1]);
      er[i] = vol !== 0 ? change / vol : 0;
      var sc = Math.pow(er[i] * (fastSc - slowSc) + slowSc, 2);
      prev = (prev === null) ? cl[i] : prev + sc * (cl[i] - prev);
      kama[i] = prev;
    }
    return { kama: kama, er: er };
  }
  // Institutional 200 Matrix: EMA 200 + SMA 199 + MA 9 (ignição).
  // Retorna { e200, s199, m9, bull, crossBull, crossBear, m9BreakUp, m9BreakDn }.
  function matrix200Calc(v, cl) {
    var n = v.length;
    var e200 = ema(cl, 200);
    var s199 = smaCalc(cl, 199);
    var m9 = ema(cl, 9);
    var bull = new Array(n).fill(false);
    var crossBull = new Array(n).fill(false);
    var crossBear = new Array(n).fill(false);
    var m9BreakUp = new Array(n).fill(false);
    var m9BreakDn = new Array(n).fill(false);
    for (var i = 1; i < n; i++) {
      if (e200[i] == null || s199[i] == null || m9[i] == null) continue;
      var top = Math.max(e200[i], s199[i]);
      var bot = Math.min(e200[i], s199[i]);
      bull[i] = (e200[i] > s199[i]) && (v[i].close > top);
      if (i > 0 && e200[i - 1] != null && s199[i - 1] != null) {
        if (e200[i - 1] <= s199[i - 1] && e200[i] > s199[i]) crossBull[i] = true;
        if (e200[i - 1] >= s199[i - 1] && e200[i] < s199[i]) crossBear[i] = true;
      }
      if (i > 0 && m9[i - 1] != null) {
        if (m9[i - 1] <= top && m9[i] > top) m9BreakUp[i] = true;
        if (m9[i - 1] >= bot && m9[i] < bot) m9BreakDn[i] = true;
      }
    }
    return { e200: e200, s199: s199, m9: m9, bull: bull,
      crossBull: crossBull, crossBear: crossBear,
      m9BreakUp: m9BreakUp, m9BreakDn: m9BreakDn };
  }
  // Quantum Tri-TF: Stoch-RSI (local) + CVD normalizado + triângulo temporal.
  // Retorna { k, d, rsi, cvdNorm, triTop, triBot, compPct, stochUp, stochDn,
  //          triUp, triDn, sigBuy, sigSell }.
  function quantumCalc(v) {
    var n = v.length;
    var cl = v.map(function (x) { return x.close; });
    var rsi = rsiCalc(cl, 14);
    // stoch rsi local
    var lo = new Array(n).fill(null), hi = new Array(n).fill(null);
    for (var i = 0; i < n; i++) {
      if (i < 13) { lo[i] = rsi[i]; hi[i] = rsi[i]; continue; }
      var l = rsi[i], h = rsi[i];
      for (var j = 0; j < 14; j++) { var x = rsi[i - j]; if (x == null) continue; if (x < l) l = x; if (x > h) h = x; }
      lo[i] = l; hi[i] = h;
    }
    var st = new Array(n).fill(50);
    for (var i = 0; i < n; i++) {
      if (hi[i] == null || lo[i] == null || hi[i] === lo[i]) { st[i] = 50; continue; }
      st[i] = (rsi[i] - lo[i]) / (hi[i] - lo[i]) * 100;
    }
    var k = new Array(n).fill(50), d = new Array(n).fill(50);
    // sma 3
    for (var i = 0; i < n; i++) {
      var s = 0, c = 0;
      for (var j = 0; j < 3 && i - j >= 0; j++) { s += st[i - j]; c++; }
      k[i] = c ? s / c : 50;
    }
    for (var i = 0; i < n; i++) {
      var s = 0, c = 0;
      for (var j = 0; j < 3 && i - j >= 0; j++) { s += k[i - j]; c++; }
      d[i] = c ? s / c : 50;
    }
    // CVD normalizado
    var delta = v.map(function (c) { var vol = c.volume || 0; return vol > 0 ? ((c.close - c.low) - (c.high - c.close)) / (c.high - c.low || 1) * vol : 0; });
    var cvdEma = ema(delta, 4);
    // stdev 20
    var cvdNorm = new Array(n).fill(0);
    for (var i = 0; i < n; i++) {
      if (i < 19) { cvdNorm[i] = 0; continue; }
      var m = 0;
      for (var j = 0; j < 20; j++) m += (cvdEma[i - j] || 0);
      m /= 20;
      var sd = 0;
      for (var j = 0; j < 20; j++) { var dd = (cvdEma[i - j] || 0) - m; sd += dd * dd; }
      sd = Math.sqrt(sd / 20);
      var raw = sd !== 0 ? (cvdEma[i] / sd) * 13 : 0;
      cvdNorm[i] = Math.max(-25, Math.min(25, raw));
    }
    // triângulo temporal: pivôs do RSI
    var pivLen = 8;
    var ph1b = -1, ph1v = 0, ph2v = 0, pl1b = -1, pl1v = 0, pl2v = 0;
    var phs = [], pls = [];
    for (var i = pivLen; i < n - pivLen; i++) {
      var isPH = true, isPL = true;
      for (var k2 = 1; k2 <= pivLen; k2++) {
        if (rsi[i] <= rsi[i - k2] || rsi[i] <= rsi[i + k2]) isPH = false;
        if (rsi[i] >= rsi[i - k2] || rsi[i] >= rsi[i + k2]) isPL = false;
      }
      if (isPH) { phs.push({ b: i, v: rsi[i] }); }
      if (isPL) { pls.push({ b: i, v: rsi[i] }); }
    }
    var triTop = new Array(n).fill(68), triBot = new Array(n).fill(32);
    var compPct = new Array(n).fill(0);
    // slopes
    for (var i = 0; i < n; i++) {
      // find last two pivots before i
      var lastPH = null, prevPH = null, lastPL = null, prevPL = null;
      for (var p = phs.length - 1; p >= 0; p--) { if (phs[p].b <= i) { if (!lastPH) lastPH = phs[p]; else if (!prevPH) { prevPH = phs[p]; break; } } }
      for (var p = pls.length - 1; p >= 0; p--) { if (pls[p].b <= i) { if (!lastPL) lastPL = pls[p]; else if (!prevPL) { prevPL = pls[p]; break; } } }
      var upSlope = -0.15, dnSlope = 0.15;
      if (lastPH && prevPH && lastPH.b !== prevPH.b) upSlope = Math.min((lastPH.v - prevPH.v) / (lastPH.b - prevPH.b), -0.06);
      if (lastPL && prevPL && lastPL.b !== prevPL.b) dnSlope = Math.max((lastPL.v - prevPL.v) / (lastPL.b - prevPL.b), 0.06);
      var tt = lastPH ? lastPH.v + upSlope * (i - lastPH.b) : 68;
      var bb = lastPL ? lastPL.v + dnSlope * (i - lastPL.b) : 32;
      triTop[i] = tt; triBot[i] = bb;
      if (lastPH && lastPL) {
        var denom = dnSlope - upSlope;
        var apexB = denom !== 0 ? Math.round((lastPH.v - upSlope * lastPH.b - (lastPL.v - dnSlope * lastPL.b)) / denom) : i + 12;
        apexB = Math.max(i + 1, Math.min(i + 40, apexB));
        var startB = Math.min(lastPH.b, lastPL.b);
        var tot = Math.max(1, apexB - startB);
        compPct[i] = Math.min(100, Math.max(0, ((i - startB) / tot) * 100));
      }
    }
    // sinais
    var stochUp = new Array(n).fill(false), stochDn = new Array(n).fill(false);
    var triUp = new Array(n).fill(false), triDn = new Array(n).fill(false);
    var sigBuy = new Array(n).fill(false), sigSell = new Array(n).fill(false);
    for (var i = 1; i < n; i++) {
      stochUp[i] = (k[i] > d[i] && k[i - 1] <= d[i - 1]) && k[i] < 78;
      stochDn[i] = (k[i] < d[i] && k[i - 1] >= d[i - 1]) && k[i] > 22;
      triUp[i] = (rsi[i] > triTop[i]) || (rsi[i] > 50 && rsi[i] > rsi[i - 1]);
      triDn[i] = (rsi[i] < triBot[i]) || (rsi[i] < 50 && rsi[i] < rsi[i - 1]);
      var bullScore = (rsi[i] > 50 && k[i] >= d[i]) ? 1 : 0; // local only
      var bearScore = (rsi[i] < 50 && k[i] <= d[i]) ? 1 : 0;
      sigBuy[i] = stochUp[i] && triUp[i] && (cvdNorm[i] > 0) && (bullScore >= 1);
      sigSell[i] = stochDn[i] && triDn[i] && (cvdNorm[i] < 0) && (bearScore >= 1);
    }
    return { k: k, d: d, rsi: rsi, cvdNorm: cvdNorm, triTop: triTop, triBot: triBot,
      compPct: compPct, stochUp: stochUp, stochDn: stochDn, triUp: triUp, triDn: triDn,
      sigBuy: sigBuy, sigSell: sigSell };
  }
  function indicadores(v) {
    var cl = v.map(function (x) { return x.close; });
    var e55 = ema(cl, 55), m56 = smaCalc(cl, 56), m89 = smaCalc(cl, 89), e98 = ema(cl, 98), e200 = ema(cl, 200);
    var e8 = ema(cl, 8), e16 = ema(cl, 16);
    var cruzes = [];
    for (var i = 1; i < cl.length; i++) {
      if (e8[i - 1] <= e16[i - 1] && e8[i] > e16[i]) cruzes.push({ i: i, dir: 'alta' });
      else if (e8[i - 1] >= e16[i - 1] && e8[i] < e16[i]) cruzes.push({ i: i, dir: 'baixa' });
    }
    var fora = adxCalc(v, 14);
    var kamaRes = kamaCalc(cl, 21);
    // CVD institucional: fluxo agressor acumulado (taker*2 - volume). A inclinação
    // de 60 velas dá o lado do fluxo — medido no relatório como um dos melhores
    // indicadores isolados (+211,63 líquido, 96,2% acerto).
    var cvd = new Array(v.length).fill(0);
    var acc = 0;
    for (var ci = 0; ci < v.length; ci++) {
      var vol = +(v[ci].volume || v[ci][5] || 0), tak = +(v[ci].taker || v[ci][9] || 0);
      var delta = (vol && tak) ? (tak * 2 - vol) : 0;
      acc += delta;
      cvd[ci] = acc;
    }
    return {
      e8: e8, e16: e16, rsi: rsiCalc(cl, 14), atr: atrCalc(v, 14), cruzes: cruzes,
      // ADX com DI+/DI- (força e lado do movimento) e estrutura de topos/fundos
      adx: fora.adx, dmais: fora.dmais, dmenos: fora.dmenos,
      estrutura: estruturaCalc(v, 20),
      // CVD institucional (inclinação de 60 velas) — lado do fluxo
      cvd: cvd,
      // RevRSI 70/30 — preço projetado onde RSI chega em 70 (compra) / 30 (venda)
      revRsi70: revRsiCalc(cl, 70, 14),
      revRsi30: revRsiCalc(cl, 30, 14),
      // GANN: último pivô institucional (high/low) + ciclos temporais + ângulo
      gann: gannCalc(v),
      // FVG: Fair Value Gaps + Order Blocks + ímã magnético (suporte/resistência)
      fvg: fvgCalc(v),
      // Sniper Trigger: ZEMA (zero-lag) + KAMA (com ER) + offset channel
      zema: zemaCalc(cl, 8),
      kamaSniper: kamaRes.kama,
      erSniper: kamaRes.er,
      // Institutional 200 Matrix: EMA 200 + SMA 199 + MA 9 (ignição) + MTF alignment
      matrix200: matrix200Calc(v, cl),
      // Quantum Tri-TF: Stoch-RSI + CVD normalizado + triângulo temporal
      quantum: quantumCalc(v),
      // base de médias do painel, na ordem em que elas seguram o preço
      ma55: e55, ma56: m56, ma89: m89, ma98: e98, ma200: e200,
      base: [
        { nome: 'EMA 55', s: e55 }, { nome: 'MA 56', s: m56 }, { nome: 'MA 89', s: m89 },
        { nome: 'EMA 98', s: e98 }, { nome: 'EMA 200', s: e200 }
      ]
    };
  }

  // ALVO PELA BASE DE MÉDIAS: o alvo é o nível mais alto da pilha de médias
  // (8/16 no gatilho, 55/56/89/98/200 como estrutura) que está à frente do
  // preço, na direção da operação. Antes o alvo era 2R de ATR — curto demais:
  // ele parava antes da primeira média e não seguia a base. Regras:
  //   · precisa pagar pelo menos o risco (1 ATR), senão não é alvo, é ruído;
  //   · teto de 8R para uma média perdida não virar alvo absurdo;
  //   · sem nenhum nível à frente, cai no 2R de ATR (piso antigo).
  function alvoPorMedias(i, entrada, lado) {
    var m = S.ind, risco = (m.atr[i] || entrada * 0.01);
    var niveis = [];
    m.base.forEach(function (b) {
      var v = b.s[i];
      if (v == null || !isFinite(v)) return;
      var dist = (v - entrada) * lado;   // > 0 = nível à frente, na direção
      if (dist > 0) niveis.push({ dist: dist, nivel: v, nome: b.nome });
    });
    var pagam = niveis.filter(function (n) { return n.dist >= risco * 0.999; });
    var dentroDoTeto = pagam.filter(function (n) { return n.dist <= risco * 8; });
    if (dentroDoTeto.length) {
      // o mais distante que ainda cabe no teto = topo da pilha na direção
      return dentroDoTeto[dentroDoTeto.length - 1];
    }
    if (pagam.length) return pagam[0];
    // Em tendência as médias ficam ATRÁS do preço: não existe nível à frente.
    // Aí o alvo sai da própria pilha — metade da largura que ela ocupa (distância
    // entre a média mais curta e a mais longa da base), com piso de 2R.
    var vals = m.base.map(function (b) { return b.s[i]; }).filter(function (v) { return v != null && isFinite(v); });
    var largura = vals.length > 1 ? Math.abs(Math.max.apply(null, vals) - Math.min.apply(null, vals)) : 0;
    // 'medias' projeta meia pilha; 'pilha' usa a largura inteira da base
    var fator = CFG.alvos === 'pilha' ? 1 : 0.5;
    var proj = Math.max(CFG.alvo * risco, largura * fator);
    return { dist: proj, nivel: entrada + lado * proj,
             nome: largura * fator > CFG.alvo * risco * 1.2 ? (fator === 1 ? 'pilha inteira' : 'meia pilha') : 'ATR ' + CFG.alvo + 'R' };
  }
  // FILTRO DA BASE: a operação só nasce a favor da pilha de médias — compra
  // quando a EMA 55 está acima da EMA 200, venda quando está abaixo. É o que o
  // usuário pediu: alvo segue o ATR (2R), a base serve para não operar contra
  // a estrutura.
  function passaFiltroBase(i, lado) {
    if (CFG.filtro === 'livre') return true;
    var m = S.ind;
    if (!m || !m.ma55 || !m.ma200) return true;
    var a = m.ma55[i], b = m.ma200[i];
    if (a == null || b == null) return true;
    return lado === 1 ? a >= b : a <= b;
  }

  // FILTRO DE CLÍMAX: o Effort Oscillator (osc = dir × volume/volMa20 × range/atr14)
  // com multClimax 3,0 só permite a entrada quando o clímax confirma o lado. Não é
  // gatilho: nunca cria lado, apenas rejeita entrada sem clímax no sentido da operação.
  // Fallback local: o sim (tools/sim-halving.mjs) injeta o motor num Function sem o
  // calcEffortOscillator do main.js, então o próprio robô calcula o oscilador.
  function effortCalc(v) {
    var n = v ? v.length : 0;
    if (!n) return null;
    var volume = [], close = [], open = [], high = [], low = [];
    for (var k = 0; k < n; k++) { volume[k] = Number(v[k].volume || 0); close[k] = Number(v[k].close); open[k] = Number(v[k].open); high[k] = Number(v[k].high); low[k] = Number(v[k].low); }
    var volMa = new Array(n), atr14 = new Array(n), osc = new Array(n);
    var isClimax = new Array(n);
    var volSum = 0;
    for (var i = 0; i < n; i++) { volSum += volume[i]; if (i >= 20) volSum -= volume[i - 20]; volMa[i] = volSum / Math.min(i + 1, 20); }
    var tr = new Array(n); tr[0] = high[0] - low[0];
    for (var i2 = 1; i2 < n; i2++) tr[i2] = Math.max(high[i2] - low[i2], Math.abs(high[i2] - close[i2 - 1]), Math.abs(low[i2] - close[i2 - 1]));
    var trSum = 0;
    for (var j = 0; j < 14 && j < n; j++) trSum += tr[j];
    var atrFill = trSum / Math.min(14, n);
    for (var i3 = 0; i3 < Math.min(14, n); i3++) atr14[i3] = atrFill;
    var rSum = trSum;
    for (var i4 = 14; i4 < n; i4++) { if (i4 >= 14) rSum += tr[i4] - tr[i4 - 14]; atr14[i4] = rSum / 14; }
    for (var i5 = 0; i5 < n; i5++) {
      var eff = volMa[i5] > 0 ? (volume[i5] / volMa[i5]) : 1;
      var rng = high[i5] - low[i5];
      var res = atr14[i5] > 0 ? (rng / atr14[i5]) : 1;
      var dir = close[i5] >= open[i5] ? 1 : -1;
      var val = dir * eff * res;
      osc[i5] = val;
      isClimax[i5] = Math.abs(val) >= 3 ? 1 : 0;
    }
    return { osc: osc, isClimax: isClimax };
  }
  function passaFiltroClimax(i, lado) {
    if (!CFG.climaxFiltro) return true;
    if (!effortCache || effortCache.velas !== S.velas) {
      effortCache = { velas: S.velas, res: (typeof window !== 'undefined' && typeof window.calcEffortOscillator === 'function') ? window.calcEffortOscillator(S.velas) : effortCalc(S.velas) };
    }
    var res = effortCache.res;
    if (!res || !res.isClimax || !res.isClimax.length) return false;
    if (res.isClimax[i] !== 1) return false;
    var o = res.osc ? res.osc[i] : 0;
    var clima = o > 0 ? 1 : (o < 0 ? -1 : 0);
    return clima === lado;
  }
  // CAMADA 2 — filtro de qualidade (confluência real, não o indicador Confluência).
  // Bloqueia a entrada quando os indicadores de alta performance contradizem o lado.
  // Medidos no relatório: DI+ / DI- (98% retenção), ADX (1,77/ciclo), CVD 60v
  // (96,2% acerto), Confluência 9 votos (95% retenção).
  function passaFiltroConfluencia(i, lado) {
    if (!CFG.confluenciaFiltro) return true;
    var m = S.ind;
    if (!m) return true;
    // DI+/DI-: o lado do movimento precisa concordar
    if (m.dmais && m.dmenos && m.dmais[i] != null && m.dmenos[i] != null) {
      var diLado = m.dmais[i] > m.dmenos[i] ? 1 : (m.dmais[i] < m.dmenos[i] ? -1 : 0);
      if (diLado !== 0 && diLado !== lado) return false;
    }
    // ADX: precisa ter tendência (>= 20)
    if (m.adx && m.adx[i] != null && m.adx[i] < 20) return false;
    // CVD 60v: o fluxo precisa concordar com o lado
    if (m.cvd && i >= 60 && m.cvd[i] != null && m.cvd[i - 60] != null) {
      var cvdLado = m.cvd[i] > m.cvd[i - 60] ? 1 : (m.cvd[i] < m.cvd[i - 60] ? -1 : 0);
      if (cvdLado !== 0 && cvdLado !== lado) return false;
    }
    // Confluência 9 votos (se window.confluenciaDir disponível): score >= 3
    if (typeof window !== 'undefined' && typeof window.confluenciaDir === 'function') {
      try {
        var dir = window.confluenciaDir(S.velas, { nivel: 3 }, null);
        if (dir && dir[i] != null && dir[i] !== 0 && dir[i] !== lado) return false;
      } catch (e) { /* ignora */ }
    }
    return true;
  }

  // GANN (Camada 4): filtro de timing + ângulo.
  // Bloqueia entrada se o preço perdeu o ângulo 1x1 (força insuficiente)
  // ou se estamos longe de uma janela de ciclo (barsToNext > 2).
  function passaFiltroGann(i, lado) {
    if (!CFG.gannFiltro) return true;
    var m = S.ind;
    if (!m || !m.gann) return true;
    var g = m.gann;
    // ângulo: bloqueia se perdeu força (preço fora do ângulo 1x1)
    if (g.zone === 'PERDA DE ÂNGULO' || g.zone === 'PERDA DE FORÇA') return false;
    return true;
  }

  // FVG (Camada 5): filtro de zonas de liquidez + ímã magnético.
  // Bloqueia compra se há ímã bearish (resistência) muito próximo (< 1 ATR).
  // Bloqueia venda se há ímã bullish (suporte) muito próximo (< 1 ATR).
  function passaFiltroFVG(i, lado) {
    if (!CFG.fvgFiltro) return true;
    var m = S.ind;
    if (!m || !m.fvg) return true;
    var f = m.fvg;
    var atr = (m.atr && m.atr[i]) || 1;
    if (lado === 1 && f.nearestBear !== null && f.distUp < atr) return false;
    if (lado === -1 && f.nearestBull !== null && f.distDn < atr) return false;
    // pressão magnética contra o lado
    if (lado === 1 && f.magBias === 'bear' && f.distUp < atr * 2) return false;
    if (lado === -1 && f.magBias === 'bull' && f.distDn < atr * 2) return false;
    return true;
  }

  // Sniper Trigger (Camada 7): ZEMA-KAMA Offset como filtro de entrada.
  // Bloqueia entrada se ER < 0.28 (lateral), se ZEMA não rompeu o offset,
  // se volume delta não concorda, ou se não há espaço (RevRSI).
  function passaFiltroSniper(i, lado) {
    if (!CFG.sniperFiltro) return true;
    var m = S.ind;
    if (!m || !m.zema || !m.kamaSniper || !m.erSniper || !m.atr) return true;
    var er = m.erSniper[i];
    if (er == null || er < 0.28) return false;
    var zema = m.zema[i], kama = m.kamaSniper[i], atr = m.atr[i];
    if (zema == null || kama == null || atr == null || !(atr > 0)) return true;
    var off = atr * 0.25;
    var v = S.velas[i];
    // volume delta
    var volDelta = 0;
    if (v.volume && v.high > v.low) {
      volDelta = ((v.close - v.low) - (v.high - v.close)) / (v.high - v.low) * (v.volume || 1);
    }
    if (lado === 1) {
      if (!(zema > kama + off && v.close > kama + off)) return false;
      if (!(volDelta > 0)) return false;
      // room to buy: close < rev_70 - 0.5*ATR
      if (m.revRsi70 && m.revRsi70[i] != null) {
        if (!(v.close < m.revRsi70[i] - atr * 0.5)) return false;
      }
    } else {
      if (!(zema < kama - off && v.close < kama - off)) return false;
      if (!(volDelta < 0)) return false;
      if (m.revRsi30 && m.revRsi30[i] != null) {
        if (!(v.close > m.revRsi30[i] + atr * 0.5)) return false;
      }
    }
    return true;
  }

  // Quantum Tri-TF (Camada 9): filtro baseado no Pine Script Vectra Quantum.
  // Bloqueia entrada se o sinal triangulado (Stoch-RSI + CVD + triângulo) não
  // confirma o lado. Local: usa Stoch-RSI local + CVD normalizado + triângulo.
  function passaFiltroQuantum(i, lado) {
    if (!CFG.quantumFiltro) return true;
    var m = S.ind;
    if (!m || !m.quantum) return true;
    var q = m.quantum;
    if (lado === 1) return !!q.sigBuy[i];
    if (lado === -1) return !!q.sigSell[i];
    return true;
  }

  // Scoring: todos os filtros de qualidade votam; entrada se a maioria (>= metade)
  // confirmar o lado. Evita bloqueio total por um único filtro (que zerava os
  // sinais ao vivo) mantendo todos os 30+ indicadores participando.
  function passaScore(i, lado) {
    var fp = 0, ft = 0;
    function conta(fn) { ft++; if (fn(i, lado)) fp++; }
    conta(passaFiltroConfluencia); conta(passaFiltroGann); conta(passaFiltroFVG);
    conta(passaFiltroSniper); conta(passaFiltro200Matrix); conta(passaFiltroQuantum);
    return ft === 0 ? true : (fp >= Math.ceil(ft / 2));
  }

  // Institutional 200 Matrix (Camada 8): filtro de tendência macro.
  // Bloqueia compra se EMA 200 < SMA 199 (estrutura bearish).
  // Bloqueia venda se EMA 200 > SMA 199 (estrutura bullish).
  function passaFiltro200Matrix(i, lado) {
    if (!CFG.matrix200Filtro) return true;
    var m = S.ind;
    if (!m || !m.matrix200) return true;
    var mx = m.matrix200;
    if (!mx.e200 || !mx.s199 || mx.e200[i] == null || mx.s199[i] == null) return true;
    if (lado === 1 && mx.e200[i] <= mx.s199[i]) return false;
    if (lado === -1 && mx.e200[i] >= mx.s199[i]) return false;
    return true;
  }

  // SAÍDA POR REVERSÃO: Neon Rainbow (KAMA 100 x DEMA 21) e divergência do
  // CVD. Não criam lado: só confirmam o contrário e fecham a posição no
  // extremo da vela. O sinal de cada indicador é +1 (alta) ou -1 (baixa).
  var neonCache = { velas: null, kama: null, dema: null };
  var cvdCache = { velas: null, cv: null };
  function kamaCalc(src, len, fast, slow) {
    len = len == null ? 10 : len; fast = fast == null ? 2 : fast; slow = slow == null ? 30 : slow;
    var out = new Array(src.length).fill(null);
    var fs = 2 / (fast + 1), ss = 2 / (slow + 1), prev = null;
    for (var i = 0; i < src.length; i++) {
      if (i < len) continue;
      var atual = Number(src[i]), antes = Number(src[i - len]);
      if (!isFinite(atual) || !isFinite(antes)) continue;
      var ruido = 0, ok = true;
      for (var j = i - len + 1; j <= i; j++) {
        var a = Number(src[j]), b = Number(src[j - 1]);
        if (!isFinite(a) || !isFinite(b)) { ok = false; break; }
        ruido += Math.abs(a - b);
      }
      if (!ok || ruido === 0) continue;
      var er = Math.abs(atual - antes) / ruido;
      var sc = Math.pow(er * (fs - ss) + ss, 2);
      prev = prev === null ? atual : prev + sc * (atual - prev);
      out[i] = prev;
    }
    return out;
  }
  function demaCalc(src, len) {
    var a = ema(src, len);
    var b = ema(a.map(function (x) { return x == null || !isFinite(x) ? 0 : x; }), len);
    return a.map(function (x, i) {
      if (x == null || !isFinite(x)) return null;
      var bb = b[i];
      if (bb == null || !isFinite(bb)) return x;
      return x - (bb - x);
    });
  }
  function neonSeries(v) {
    if (!neonCache.velas || neonCache.velas !== v) {
      var cl = v.map(function (x) { return Number(x.close); });
      neonCache = { velas: v, kama: kamaCalc(cl, 100), dema: demaCalc(cl, 21) };
    }
    return neonCache;
  }
  function neonDir(i) {
    var c = neonSeries(S.velas);
    var k = c.kama[i], d = c.dema[i];
    if (k == null || d == null || !isFinite(k) || !isFinite(d)) return 0;
    return k > d ? 1 : -1;
  }
  function cvdSeries(v) {
    if (!cvdCache.velas || cvdCache.velas !== v) {
      var cv = new Array(v.length);
      var acc = 0;
      for (var k = 0; k < v.length; k++) {
        var delta = (v[k].volume && v[k].taker) ? (v[k].taker * 2 - v[k].volume) : 0;
        acc += delta;
        cv[k] = acc;
      }
      cvdCache = { velas: v, cv: cv };
    }
    return cvdCache.cv;
  }
  function cvdDiverg(i) {
    var v = S.velas, cv = cvdSeries(v);
    var nJan = 60;
    if (i < nJan) return 0;
    var de = i - nJan, meio = de + Math.floor(nJan / 2);
    var maxP1 = -Infinity, maxP2 = -Infinity, minP1 = Infinity, minP2 = Infinity;
    var maxC1 = -Infinity, maxC2 = -Infinity, minC1 = Infinity, minC2 = Infinity;
    for (var j = de; j < i; j++) {
      var a = j < meio;
      if (v[j].high > (a ? maxP1 : maxP2)) { if (a) maxP1 = v[j].high; else maxP2 = v[j].high; }
      if (v[j].low < (a ? minP1 : minP2)) { if (a) minP1 = v[j].low; else minP2 = v[j].low; }
      if (cv[j] > (a ? maxC1 : maxC2)) { if (a) maxC1 = cv[j]; else maxC2 = cv[j]; }
      if (cv[j] < (a ? minC1 : minC2)) { if (a) minC1 = cv[j]; else minC2 = cv[j]; }
    }
    if (maxP2 > maxP1 && maxC2 < maxC1) return -1;
    if (minP2 < minP1 && minC2 > minC1) return 1;
    return 0;
  }
  function reversao(i) {
    if (!CFG.reversao || CFG.reversao === 'off') return 0;
    var n = neonDir(i), c = cvdDiverg(i);
    if (CFG.reversao === 'neon') return n;
    if (CFG.reversao === 'cvd') return c;
    // 'neon+cvd': basta um dos dois confirmar o lado contrário
    if (n !== 0) return n;
    return c;
  }

  // ALVO PELO FIBO: mesma régua do painel (perna pelo cruzamento EMA 8x16,
  // p0 = extremo antes do cruzamento, p1 = extremo até a vela atual). O alvo é
  // o nível 1,666 da perna (o "alvo" que o cartão do fibo mostra); 2,333 e
  // 1,333 entram como alternativas quando o nível padrão já ficou para trás.
  // p1 usa só velas até i: nada de ler o futuro.
  function alvoFibo(i, entrada, lado, risco) {
    var cz = (S.ind && S.ind.cruzes) || [], k = -1;
    for (var j = 0; j < cz.length; j++) { if (cz[j].i <= i) k = j; else break; }
    if (k < 0) return null;
    var cr = cz[k], ini = k > 0 ? cz[k - 1].i : Math.max(0, cr.i - 96);
    var p0, p1, z;
    if (cr.dir === 'baixa') {
      p0 = -Infinity; for (z = ini; z <= cr.i; z++) p0 = Math.max(p0, S.velas[z].high);
      p1 = Infinity; for (z = cr.i; z <= i; z++) p1 = Math.min(p1, S.velas[z].low);
    } else {
      p0 = Infinity; for (z = ini; z <= cr.i; z++) p0 = Math.min(p0, S.velas[z].low);
      p1 = -Infinity; for (z = cr.i; z <= i; z++) p1 = Math.max(p1, S.velas[z].high);
    }
    if (!isFinite(p0) || !isFinite(p1) || p0 === p1) return null;
    var niveis = [1.666, 2.333, 1.333];
    for (z = 0; z < niveis.length; z++) {
      var preco = p0 + (p1 - p0) * niveis[z];
      var dist = (preco - entrada) * lado;
      if (dist >= risco * 0.5) return { dist: dist, nivel: preco, nome: 'fibo ' + String(niveis[z]).replace('.', ',') };
    }
    return null;
  }

  function sinalEm(i) {
    var m = S.ind;
    if (i < 1 || m.atr[i] == null) return 0;
    // Com sinal escolhido (SuperTrend, Imperial ou a confluência arbitrada) o
    // gatilho é a virada de lado; o resto do motor — stop, alvo, escada de
    // travas e o resultado em dólar — continua idêntico ao modo dos ciclos.
    if (S.dir && S.dir.length > i) {
      var a = S.dir[i], b = S.dir[i - 1];
      if (a === 1 && b !== 1) return 1;
      if (a === -1 && b !== -1) return -1;
      return 0;
    }
    if (m.e8[i - 1] <= m.e16[i - 1] && m.e8[i] > m.e16[i] && m.rsi[i] > 55) return 1;
    if (m.e8[i - 1] >= m.e16[i - 1] && m.e8[i] < m.e16[i] && m.rsi[i] < 45) return -1;
    return 0;
  }

  // O CONJUNTO DAS EMAS: conta quantos pares da escada 8/16/55/56/89/98/200
  // estão na ordem de alta (e quantos na de baixa). Não é o cruzamento 8x16
  // sozinho — é a pilha inteira, que é o que desenha a direção no gráfico.
  // ADX de Wilder com DI+/DI-: mede se o mercado anda (>=20) e para que lado.
  function adxCalc(v, p) {
    var n = v.length;
    var adx = new Array(n).fill(null), dmais = new Array(n).fill(null), dmenos = new Array(n).fill(null);
    if (n < p * 3) return { adx: adx, dmais: dmais, dmenos: dmenos };
    var tr = [], pos = [], neg = [];
    for (var i = 1; i < n; i++) {
      var a = v[i].high, b = v[i].low, f = v[i].close, fa = v[i - 1].close;
      tr.push(Math.max(a - b, Math.abs(a - fa), Math.abs(b - fa)));
      var subiu = a - v[i - 1].high, desceu = v[i - 1].low - b;
      pos.push(subiu > desceu && subiu > 0 ? subiu : 0);
      neg.push(desceu > subiu && desceu > 0 ? desceu : 0);
    }
    var suave = function (arr) {
      var out = new Array(arr.length).fill(null), soma = 0;
      for (var k = 0; k < arr.length; k++) {
        if (k < p) { soma += arr[k]; if (k === p - 1) out[k] = soma; }
        else out[k] = out[k - 1] - out[k - 1] / p + arr[k];
      }
      return out;
    };
    var trS = suave(tr), pS = suave(pos), nS = suave(neg);
    var dx = new Array(tr.length).fill(null);
    for (var k = 0; k < tr.length; k++) {
      if (!trS[k]) continue;
      var diP = 100 * pS[k] / trS[k], diN = 100 * nS[k] / trS[k], soma2 = diP + diN;
      dmais[k + 1] = diP; dmenos[k + 1] = diN;
      dx[k] = soma2 ? 100 * Math.abs(diP - diN) / soma2 : 0;
    }
    var media = null, cont = 0, soma = 0;
    for (var j = 0; j < dx.length; j++) {
      if (dx[j] == null) continue;
      if (media == null) {
        soma += dx[j]; cont++;
        if (cont >= p) { media = soma / cont; adx[j + 1] = media; }
      } else {
        media = (media * (p - 1) + dx[j]) / p;
        adx[j + 1] = media;
      }
    }
    return { adx: adx, dmais: dmais, dmenos: dmenos };
  }

  // ESTRUTURA: topos e fundos mais altos nesta janela do que na anterior.
  function estruturaCalc(v, janela) {
    var n = v.length, out = new Array(n).fill(0);
    for (var i = janela * 2; i < n; i++) {
      var altaAgora = -Infinity, altaAntes = -Infinity;
      var baixaAgora = Infinity, baixaAntes = Infinity;
      for (var k = 0; k < janela; k++) {
        var x = v[i - k], y = v[i - janela - k];
        if (x.high > altaAgora) altaAgora = x.high;
        if (y.high > altaAntes) altaAntes = y.high;
        if (x.low < baixaAgora) baixaAgora = x.low;
        if (y.low < baixaAntes) baixaAntes = y.low;
      }
      var sobe = altaAgora > altaAntes && baixaAgora > baixaAntes;
      var desce = altaAgora < altaAntes && baixaAgora < baixaAntes;
      out[i] = sobe ? 1 : desce ? -1 : 0;
    }
    return out;
  }

  // GANN: detecta último pivô institucional (high/low) e calcula ciclos temporais
  // + vetor angular. Retorna { anchorBar, anchorPrice, anchorDir, barsElapsed,
  // nextCycle, barsToNext, inTimeWindow, zone, price1x1 }.
  function gannCalc(v) {
    var n = v.length, pivLen = 20;
    var anchorBar = -1, anchorPrice = 0, anchorDir = 0, anchorUnit = 0;
    var atr = 0;
    // ATR simples
    var tr = new Array(n).fill(0);
    for (var i = 1; i < n; i++) {
      tr[i] = Math.max(v[i].high - v[i].low, Math.abs(v[i].high - v[i-1].close), Math.abs(v[i].low - v[i-1].close));
    }
    var atrArr = new Array(n).fill(0);
    var s = 0;
    for (var i = 0; i < n; i++) { s += tr[i]; if (i >= 14) s -= tr[i-14]; if (i >= 13) atrArr[i] = s / 14; }
    // encontrar último pivô
    for (var i = pivLen; i < n - pivLen; i++) {
      var isPH = true, isPL = true;
      for (var k = 1; k <= pivLen; k++) {
        if (v[i].high <= v[i-k].high || v[i].high <= v[i+k].high) isPH = false;
        if (v[i].low >= v[i-k].low || v[i].low >= v[i+k].low) isPL = false;
      }
      if (isPL) { anchorBar = i; anchorPrice = v[i].low; anchorDir = 1; anchorUnit = (atrArr[i] || 1) * 0.5; }
      if (isPH && (anchorBar < 0 || i > anchorBar)) { anchorBar = i; anchorPrice = v[i].high; anchorDir = -1; anchorUnit = (atrArr[i] || 1) * 0.5; }
    }
    var barsElapsed = anchorBar >= 0 ? (n - 1 - anchorBar) : 0;
    var cycles = [45, 90, 135, 180, 360];
    var nextCyc = 45;
    for (var c = 0; c < cycles.length; c++) { if (barsElapsed < cycles[c]) { nextCyc = cycles[c]; break; } if (c === cycles.length - 1) nextCyc = cycles[c]; }
    var barsToNext = Math.max(nextCyc - barsElapsed, 0);
    var inTimeWindow = barsToNext <= 2;
    var price1x1 = anchorBar >= 0 ? anchorPrice + (anchorDir * anchorUnit * 1.0 * barsElapsed) : v[n-1].close;
    var price2x1 = anchorBar >= 0 ? anchorPrice + (anchorDir * anchorUnit * 2.0 * barsElapsed) : v[n-1].close;
    var zone = 'SEM PIVÔ';
    var lastClose = v[n-1].close;
    if (anchorBar >= 0) {
      if (anchorDir === 1) {
        zone = lastClose >= price2x1 ? 'HIPER-EXPANSÃO' : lastClose >= price1x1 ? 'TENDÊNCIA SAUDÁVEL' : 'PERDA DE ÂNGULO';
      } else {
        zone = lastClose <= price2x1 ? 'QUEDA ACELERADA' : lastClose <= price1x1 ? 'QUEDA SAUDÁVEL' : 'PERDA DE FORÇA';
      }
    }
    return { anchorBar: anchorBar, anchorPrice: anchorPrice, anchorDir: anchorDir,
      barsElapsed: barsElapsed, nextCycle: nextCyc, barsToNext: barsToNext,
      inTimeWindow: inTimeWindow, zone: zone, price1x1: price1x1, price2x1: price2x1 };
  }

  // FVG: detecta Fair Value Gaps e Order Blocks, encontra ímã magnético mais próximo
  function fvgCalc(v) {
    var n = v.length;
    var atr = 0;
    var tr = new Array(n).fill(0);
    for (var i = 1; i < n; i++) tr[i] = Math.max(v[i].high - v[i].low, Math.abs(v[i].high - v[i-1].close), Math.abs(v[i].low - v[i-1].close));
    var atrArr = new Array(n).fill(0);
    var s = 0;
    for (var i = 0; i < n; i++) { s += tr[i]; if (i >= 14) s -= tr[i-14]; if (i >= 13) atrArr[i] = s / 14; }
    var lastAtr = atrArr[n-1] || 1;
    var minGap = lastAtr * 0.35;
    var nearestBull = null, nearestBear = null;
    // buscar FVGs nas últimas 30 velas
    for (var i = Math.max(2, n - 30); i < n; i++) {
      // Bullish FVG: low[0] > high[2]
      var bullGap = v[i].low - v[i-2].high;
      if (bullGap > minGap) {
        var mid = (v[i].low + v[i-2].high) / 2;
        if (mid < v[n-1].close && (nearestBull === null || mid > nearestBull)) nearestBull = mid;
      }
      // Bearish FVG: high[0] < low[2]
      var bearGap = v[i-2].low - v[i].high;
      if (bearGap > minGap) {
        var mid2 = (v[i-2].low + v[i].high) / 2;
        if (mid2 > v[n-1].close && (nearestBear === null || mid2 < nearestBear)) nearestBear = mid2;
      }
    }
    // Order Blocks: vela de baixa seguida de expansão de alta (bull OB) e vice-versa
    var nearestBullOB = null, nearestBearOB = null;
    for (var i = Math.max(1, n - 20); i < n - 1; i++) {
      // Bull OB: vela de baixa [i] seguida de expansão forte de alta [i+1]
      if (v[i].close < v[i].open && v[i+1].close > v[i+1].open &&
          (v[i+1].close - v[i+1].open) > lastAtr * 1.4 && v[i+1].close > v[i].high) {
        if (v[i].low < v[n-1].close && (nearestBullOB === null || v[i].low > nearestBullOB)) nearestBullOB = v[i].low;
      }
      // Bear OB: vela de alta [i] seguida de expansão forte de baixa [i+1]
      if (v[i].close > v[i].open && v[i+1].close < v[i+1].open &&
          (v[i+1].open - v[i+1].close) > lastAtr * 1.4 && v[i+1].close < v[i].low) {
        if (v[i].high > v[n-1].close && (nearestBearOB === null || v[i].high < nearestBearOB)) nearestBearOB = v[i].high;
      }
    }
    // pressão magnética: para onde o preço está sendo puxado
    var lastClose = v[n-1].close;
    var distUp = nearestBear !== null ? (nearestBear - lastClose) : 999999;
    var distDn = nearestBull !== null ? (lastClose - nearestBull) : 999999;
    var magBias = distUp < distDn ? 'bear' : distDn < distUp ? 'bull' : 'neutral';
    return { nearestBull: nearestBull, nearestBear: nearestBear,
      nearestBullOB: nearestBullOB, nearestBearOB: nearestBearOB,
      magBias: magBias, distUp: distUp, distDn: distDn };
  }

  function paresDaPilha(m, i) {
    var seq = [m.e8[i], m.e16[i], m.ma55[i], m.ma56[i], m.ma89[i], m.ma98[i], m.ma200[i]];
    var alta = 0, baixa = 0, total = 0;
    for (var k = 0; k + 1 < seq.length; k++) {
      var a = seq[k], b = seq[k + 1];
      if (a == null || b == null || !isFinite(a) || !isFinite(b)) continue;
      total++;
      if (a > b) alta++; else if (a < b) baixa++;
    }
    return { alta: alta, baixa: baixa, total: total };
  }

  // Voto MTF: a pilha do tempo base pesa 3, cada tempo maior pesa 1 e o RSI
  // do base entra com meio voto. Só há lado quando o saldo passa do limiar.
  function pilhaMTF(v, externos) {
    var m = S.ind, n = v.length, dir = new Array(n).fill(0);
    var ponteiro = externos.map(function () { return 0; });
    var PESO_BASE = 3, PESO_MAIOR = 1, PESO_RSI = 0.5;
    for (var i = 0; i < n; i++) {
      var t = v[i].time, alta = 0, baixa = 0, peso = 0;
      var pb = paresDaPilha(m, i);
      if (pb.total) { alta += PESO_BASE * pb.alta / pb.total; baixa += PESO_BASE * pb.baixa / pb.total; peso += PESO_BASE; }
      if (m.rsi[i] != null) {
        if (m.rsi[i] > 55) alta += PESO_RSI; else if (m.rsi[i] < 45) baixa += PESO_RSI;
        peso += PESO_RSI;
      }
      // ADX só vota quando há tendência de verdade (>= 20) e o lado vem do
      // DI, não do próprio ADX (que é só força).
      if (m.adx && m.adx[i] != null && m.adx[i] >= 20 && m.dmais[i] != null) {
        if (m.dmais[i] > m.dmenos[i]) alta += PESO_RSI; else baixa += PESO_RSI;
        peso += PESO_RSI;
      }
      // Estrutura: topos e fundos mais altos = alta; mais baixos = baixa.
      if (m.estrutura && m.estrutura[i]) {
        if (m.estrutura[i] > 0) alta += PESO_RSI; else baixa += PESO_RSI;
        peso += PESO_RSI;
      }
      for (var k = 0; k < externos.length; k++) {
        var e = externos[k];
        while (ponteiro[k] + 1 < e.velas.length && e.velas[ponteiro[k] + 1].time <= t) ponteiro[k]++;
        var pm = paresDaPilha(e.ind, ponteiro[k]);
        if (!pm.total) continue;
        alta += PESO_MAIOR * pm.alta / pm.total;
        baixa += PESO_MAIOR * pm.baixa / pm.total;
        peso += PESO_MAIOR;
      }
      if (!peso) continue;
      var saldo = (alta - baixa) / peso;   // -1 (tudo para baixo) a +1 (tudo para cima)
      dir[i] = saldo >= CFG.limiar ? 1 : saldo <= -CFG.limiar ? -1 : 0;
    }
    return dir;
  }

  // A série de direção do sinal escolhido. Reaproveita o motor do painel
  // (window.supertrendDir / window.confluenciaDir, do main.js) e o Imperial do
  // core, para o gatilho ser exatamente o mesmo indicador que está na tela.
  async function construirDirecao(v) {
    if (!CFG.sinal || CFG.sinal === 'ciclos') return null;
    var dirImperial = null;
    try {
      var mod = await import('./core/imperial.js');
      var imp = mod && mod.imperial ? mod.imperial(v) : null;
      dirImperial = imp && imp.series && Array.isArray(imp.series.dir) ? imp.series.dir : null;
    } catch (e) { dirImperial = null; }
    if (CFG.sinal === 'supertrend2' && typeof window.supertrendDir === 'function') return window.supertrendDir(v, 14, 2);
    if (CFG.sinal === 'supertrend3' && typeof window.supertrendDir === 'function') return window.supertrendDir(v, 14, 3);
    if (CFG.sinal === 'imperial') return dirImperial;
    if (CFG.sinal === 'confluencia' && typeof window.confluenciaDir === 'function') return window.confluenciaDir(v, { nivel: 3 }, dirImperial);
    if (CFG.sinal === 'quantum') {
      var qd = indicadores(v).quantum;
      if (qd && qd.sigBuy && qd.sigSell) {
        var out = new Array(v.length).fill(0);
        for (var qi = 0; qi < v.length; qi++) {
          if (qd.sigBuy[qi]) out[qi] = 1;
          else if (qd.sigSell[qi]) out[qi] = -1;
        }
        return out;
      }
      return null;
    }
    // CASCATA: quem governa é o cruzamento das EMA 8 x 16 no tempo base, e o
    // mesmo cruzamento precisa estar vivo nos micro-tempos abaixo dele. É o
    // desenho do CONFLUATOR: as EMAs 8/16 andam entre as médias maiores e o
    // cruzamento delas é o gatilho; o micro-tempo é a confirmação.
    // EMAs MTF: a pilha inteira no tempo do painel e nos três tempos maiores.
    // O lado só nasce quando o conjunto concorda — é o "anual diz venda, então
    // venda" que governa, com o 8x16 servindo de gatilho de timing.
    if (CFG.sinal === 'emasmtf') {
      var maiores = ['5m', '15m', '1h', '4h', '1d']
        .filter(function (t) { return segTf(t) > segTf(CFG.tf); }).slice(0, 3);
      var externos = [];
      for (var q = 0; q < maiores.length; q++) {
        var mv = null;
        try { mv = await window.fetchCandles(CFG.ativo, maiores[q], 1500); } catch (e) { mv = null; }
        if (Array.isArray(mv) && mv.length > 60) externos.push({ velas: mv, ind: indicadores(mv) });
      }
      return aplicarVeto(pilhaMTF(v, externos), v);
    }
    if (CFG.sinal === 'cascata') {
      var base = typeof window.emaDir === 'function' ? window.emaDir(v, 8, 16)
        : (typeof window.confluenciaDir === 'function' ? window.confluenciaDir(v, { nivel: 3 }, dirImperial) : null);
      if (!base) return null;
      // CONFIRMAÇÃO VEM DE CIMA: o tempo maior diz se a estrutura sustenta, o
      // tempo do painel dá o gatilho. Antes era o contrário (1m confirmado em
      // 15s) e, além de inverter a lógica, dependia da fonte de segundos, que
      // não responde — resultado: nenhum sinal.
      var alvos = ['5m', '15m', '1h', '4h', '1d'].filter(function (t) { return segTf(t) > segTf(CFG.tf); }).slice(0, 2);
      // uma leitura por micro-tempo em paralelo, cada uma com teto de tempo: a
      // fonte de segundos pode simplesmente não responder, e a cascata não
      // pode ficar parada esperando por ela.
      var comTeto = function (p, ms) {
        return Promise.race([
          p.catch(function () { return null; }),
          new Promise(function (r) { setTimeout(function () { r(null); }, ms); })
        ]);
      };
      var pedidos = alvos.map(function (t) {
        return comTeto(window.fetchCandles(CFG.ativo, t, 1200), 4000);
      });
      var respostas = await Promise.all(pedidos);
      var micros = [];
      respostas.forEach(function (mv) {
        if (Array.isArray(mv) && mv.length > 40 && typeof window.emaDir === 'function') {
          micros.push({ velas: mv, dir: window.emaDir(mv, 8, 16) });
        }
      });
      if (!micros.length || typeof window.cascataDir !== 'function') return base;
      // basta uma confirmação dos tempos maiores para liberar o lado
      return window.cascataDir(base, v, micros, 1);
    }
    return null;
  }

  // VETO: o lado do sinal só passa se o indicador escolhido não apontar ao
  // contrário na mesma vela. Medido em tools/fx-indicadores.mjs: DI+/DI- e RSI
  // separam os ciclos bons dos ruins (a carteira "contra" deles perde), por
  // isso são os dois que valem como veto. Não é gatilho: nunca cria lado.
  function aplicarVeto(dir, v) {
    if (!CFG.veto || !dir) return dir;
    var ind = indicadores(v), lado;
    if (CFG.veto === 'di') lado = function (i) { return ind.dmais[i] > ind.dmenos[i] ? 1 : ind.dmais[i] < ind.dmenos[i] ? -1 : 0; };
    else if (CFG.veto === 'rsi') lado = function (i) { var r = ind.rsi[i]; return r == null ? 0 : r > 55 ? 1 : r < 45 ? -1 : 0; };
    else return dir;
    return dir.map(function (x, i) { if (!x) return 0; return lado(i) === -x ? 0 : x; });
  }

  /* ── modo de teste: uma vela por passo ───────────────────────────── */
  function novoTeste(i0) {
    return { i: i0, pos: null, ciclos: [], equity: 0, aberto: 0, marcadores: [], inicio: i0 };
  }

  function abrir(ctx, i, lado) {
    var risco = CFG.stop * S.ind.atr[i];
    var ent = S.velas[i].close;
    // alvos: 'atr' é o 2R do relatório (padrão), 'fibo' usa a perna do painel,
    // 'medias'/'pilha' projetam a base de médias
    var alvo;
    if (CFG.alvos === 'atr') alvo = { dist: CFG.alvo * risco, nivel: ent + lado * CFG.alvo * risco, nome: 'ATR ' + CFG.alvo + 'R' };
    else if (CFG.alvos === 'fibo') alvo = alvoFibo(i, ent, lado, risco) || { dist: CFG.alvo * risco, nivel: ent + lado * CFG.alvo * risco, nome: 'ATR ' + CFG.alvo + 'R' };
    else alvo = alvoPorMedias(i, ent, lado);
    ctx.pos = {
      lado: lado, i: i, entrada: ent, risco: risco, tamanho: CFG.lote,
      stop: ent - lado * risco, alvo: alvo.nivel, alvoNome: alvo.nome,
      // unidade da escada: no modo relatório ela é o risco (passo de 1R, como
      // sempre foi); nos modos de base ela é a distância até o alvo, então a
      // escada sobe em direção às médias (1/3, 2/3, 3/3 do alvo).
      unidade: CFG.alvos === 'atr' ? risco : alvo.dist, travas: [], usados: {}, pnlTravas: 0,
      // pernas recolocadas depois de anular no zero (REARME) e quantas já foram
      pendentes: [], rearmesTrava: 0,
      // livro-caixa do ciclo: pernas já encerradas + a perna que está aberta
      legAberta: true, realizado: 0, reentradas: 0
    };
    tgAlert({ type: 'entry', side: lado, price: ent, gradient: 'EMA ' + (lado === 1 ? '8>16' : '8<16') });
  }

  // Cria uma perna da escada no preço do nível. 'parcial' realiza parte da
  // principal (1 fill); a contrária abre posição de lado oposto com alvo e
  // corte próprios (2 fills).
  function abrirTrava(p, nivel, niv, d2, i) {
    if (CFG.travaModo === 'nenhuma') return false;
    if (CFG.travaModo === 'parcial') {
      var restante = p.tamanho - (p.parciaisTam || 0);
      var tamParc = Math.min(CFG.fator * CFG.lote, restante);
      if (!(tamParc > 0.0000001)) return false;
      var resParc = (nivel - p.entrada) * p.lado * tamParc;
      p.parciaisTam = (p.parciaisTam || 0) + tamParc;
      p.pnlTravas += resParc;
      p.travas.push({ nivel: niv, preco: nivel, lado: p.lado, tamanho: tamParc,
                      aberta: i, saida: i, estado: 'parcial', resultado: resParc });
      return true;
    }
    p.travas.push({ nivel: niv, preco: nivel, lado: -p.lado, tamanho: CFG.fator * CFG.lote,
                    alvo: nivel - p.lado * CFG.alvoTrava * d2,
                    // null = trava sem stop e o teste de saída ignora o corte.
                    // (Infinity não serve: no lado venda a comparação "preço <=
                    // corte" vira sempre verdadeira.)
                    corte: CFG.corte == null ? null : nivel + p.lado * CFG.corte * d2,
                    aberta: i, estado: 'aberta', resultado: 0 });
    return true;
  }

  // REARME: a perna que anulou no zero volta para o livro. 'mesmo' espera o
  // preço voltar ao nível; 'degrau' põe um degrau (1/3 de R) à frente do nível
  // que anulou; 'atual' põe um degrau à frente do preço do momento da anulação.
  // (nome com "Trava" porque passo() tem uma variável local chamada rearmar)
  function rearmarTrava(p, t, d2, preco) {
    if (!CFG.rearmarTravas) return;
    if ((p.rearmesTrava || 0) >= CFG.rearmarTravas) return;
    p.rearmesTrava = (p.rearmesTrava || 0) + 1;
    var passo = (CFG.niveis[1] || 1 / 3) * d2;
    if (CFG.rearmeModo === 'degrau') p.pendentes.push({ preco: t.preco + p.lado * passo, espera: false, usado: false });
    else if (CFG.rearmeModo === 'atual') p.pendentes.push({ preco: preco + p.lado * passo, espera: false, usado: false });
    else p.pendentes.push({ preco: t.preco, espera: true, usado: false });
  }

  function fechar(ctx, i, preco, motivo) {
    var p = ctx.pos;
    p.travas.forEach(function (t) {
      if (t.estado === 'aberta') {
        // P&L da perna = (saida - entrada) x lado DA PERNA x tamanho. Antes era
        // (t.preco - preco) * (-p.lado), que é o mesmo número com o sinal
        // trocado: toda perna ainda aberta no fim do ciclo era contada ao
        // contrário. O backtest já usa a forma certa em vectra-backtest.js.
        t.resultado = (preco - t.preco) * t.lado * t.tamanho;
        t.estado = 'encerrada'; t.saida = i; p.pnlTravas += t.resultado;
      }
    });
    // livro-caixa: pernas encerradas (realizado) + a perna viva (se houver) +
    // a contra-ordem de proteção. Assim o ciclo pode ter ido e voltado sem
    // perder o histórico do que já foi fechado.
    // a perna que sobra: no modo parcial parte do lote já foi realizada
    var restante = Math.max(0, p.tamanho - (p.parciaisTam || 0));
    var legRes = p.legAberta ? (preco - p.entrada) * p.lado * restante : 0;
    var principal = (p.realizado || 0) + legRes;
    var hedgeRes = p.hedge ? (p.hedge.resultado || 0) : 0;
    var total = principal + hedgeRes + p.pnlTravas;
    ctx.ciclos.push({
      i: p.i, saida: i, lado: p.lado, entrada: p.entrada, precoSaida: preco, motivo: motivo,
      risco: p.risco, stop: p.stop, alvo: p.alvo, alvoNome: p.alvoNome, unidade: p.unidade, tamanho: p.tamanho,
      reentradas: p.reentradas || 0, travaModo: CFG.travaModo,
      principal: principal, travas: p.pnlTravas, hedge: hedgeRes,
      total: total, r: total / (p.risco * p.tamanho), lista: p.travas.slice()
    });
    ctx.equity += total;
    ctx.pos = null;
    tgAlert({ type: 'close', side: p.lado, entry: p.entrada, exit: preco, motivo: motivo, total: total, r: total / (p.risco * p.tamanho) });
  }

  // DIAGNÓSTICO DAS SAÍDAS: para cada ciclo fechado, olha as velas seguintes e
  // mede quanto o preço ainda andou na direção da operação depois da saída.
  // É a resposta para "a venda foi no momento certo mas não persistiu":
  // mostra qual motivo cortou e qual era o potencial deixado na mesa.
  function diagnostico(ctx, janela) {
    if (!ctx || !ctx.ciclos || !ctx.ciclos.length) return null;
    var velas = S.velas, N = janela || 60;
    var porMotivo = {}, prematuras = 0, perdidoTotal = 0, lista = [];
    ctx.ciclos.forEach(function (c) {
      var saida = c.saida != null ? c.saida : c.i;
      var riscoPreco = c.risco || 0;
      var melhor = 0;
      for (var j = saida + 1; j <= Math.min(saida + N, velas.length - 1); j++) {
        var ganho = (c.lado === 1 ? velas[j].high - c.precoSaida : c.precoSaida - velas[j].low) * c.lado;
        if (ganho > melhor) melhor = ganho;
      }
      var emR = riscoPreco > 0 ? melhor / riscoPreco : 0;
      var prematura = emR >= 1;
      if (prematura) { prematuras++; perdidoTotal += melhor * (c.tamanho || CFG.lote); }
      var chave = c.motivo || '--';
      porMotivo[chave] = porMotivo[chave] || { ciclos: 0, prematuras: 0 };
      porMotivo[chave].ciclos++;
      if (prematura) porMotivo[chave].prematuras++;
      if (prematura && lista.length < 8) lista.push({ entrada: +c.entrada.toFixed(1), motivo: chave, saida: +c.precoSaida.toFixed(1), deixouEmR: +emR.toFixed(2), total: +c.total.toFixed(2) });
    });
    return { ciclos: ctx.ciclos.length, prematuras: prematuras, pctPrematuras: +(prematuras / ctx.ciclos.length * 100).toFixed(1),
             perdidoUsd: +perdidoTotal.toFixed(2), porMotivo: porMotivo, exemplos: lista };
  }

  // ── LIVRO MTF: um robô por tempo ────────────────────────────────────
  // Roda o mesmo motor em vários tempos e mede o que o usuário descreveu: em
  // algum momento uma trava do micro fica contra uma venda aberta no macro? Se
  // sim, quanto tempo o livro fica travado (exposição líquida zero) e quanto
  // isso rende? Travado é exposição zerada, não lucro: as duas pernas se anulam.
  async function mtf(tfs, cfg) {
    var lista = tfs || ['1m', '5m', '15m', '1h', '4h', '1d'];
    var antes = { tf: CFG.tf, sinal: CFG.sinal, alvos: CFG.alvos, filtro: CFG.filtro, hedge: CFG.hedge };
    if (cfg) Object.assign(CFG, cfg);
    var saida = [];
    for (var k = 0; k < lista.length; k++) {
      var tf = lista[k], v = null;
      CFG.tf = tf;
      try { v = await window.fetchCandles(CFG.ativo, tf, 800); } catch (e) { v = null; }
      if (!Array.isArray(v) || v.length < 80) { saida.push({ tf: tf, erro: 'sem série' }); continue; }
      await preparar(v);
      var n = S.velas.length;
      for (var i = 0; i < n; i++) passo(true);
      var c = S.teste;
      var acertos = c.ciclos.filter(function (x) { return x.total > 0; }).length;
      saida.push({
        tf: tf, velas: n, ciclos: c.ciclos.length,
        acerto: c.ciclos.length ? +(acertos / c.ciclos.length * 100).toFixed(1) : 0,
        acumulado: +c.equity.toFixed(2),
        de: S.velas[0].time, ate: S.velas[n - 1].time,
        lista: c.ciclos.map(function (x) {
          return { tEntrada: S.velas[x.i].time, tSaida: S.velas[Math.min(x.saida, n - 1)].time,
                   lado: x.lado, tamanho: x.tamanho, total: x.total };
        })
      });
    }
    Object.assign(CFG, antes);
    // varredura de eventos: abre na entrada, fecha na saída
    var eventos = [], tMin = Infinity, tMax = -Infinity;
    saida.forEach(function (r) {
      (r.lista || []).forEach(function (c) {
        eventos.push({ t: c.tEntrada, d: c.lado * c.tamanho, abre: 1 });
        eventos.push({ t: c.tSaida, d: -c.lado * c.tamanho, abre: 0 });
        if (c.tEntrada < tMin) tMin = c.tEntrada;
        if (c.tSaida > tMax) tMax = c.tSaida;
      });
    });
    eventos.sort(function (a, b) { return a.t - b.t; });
    var liquida = 0, pernas = 0, travadoMs = 0, ultimo = tMin, picoAbs = 0, momentos = 0;
    eventos.forEach(function (e) {
      if (e.t > ultimo) {
        if (Math.abs(liquida) < 1e-9 && pernas >= 2) travadoMs += e.t - ultimo;
        ultimo = e.t;
      }
      liquida += e.d;
      pernas += e.abre ? 1 : -1;
      if (Math.abs(liquida) > picoAbs) picoAbs = Math.abs(liquida);
      if (Math.abs(liquida) < 1e-9 && pernas >= 2) momentos++;
    });
    var janela = tMax > tMin ? (tMax - tMin) : 1;
    return {
      porTempo: saida,
      realizado: +saida.reduce(function (s, r) { return s + (r.acumulado || 0); }, 0).toFixed(2),
      travadoPct: +(travadoMs / janela * 100).toFixed(1),
      janelaDias: +(janela / 86400).toFixed(1),
      exposicaoMaxima: +picoAbs.toFixed(3),
      momentosTravados: momentos
    };
  }

  // ── CONTRA-CRUZAMENTO MTF: as duas pontas ao mesmo tempo ──────────────
  // A tese é: no desacordo entre o tempo maior e o menor, abre compra numa
  // ponta e venda na outra. Aqui isso é medido de verdade: cada ponta roda o
  // motor na sua própria série, só nos trechos de contra-cruzamento, e o
  // resultado vem com custo (taxa por lado + slippage de 1 tick por lado),
  // porque travado as duas pernas se anulam e só o custo sobra.
  async function contra(tfMaior, tfMenor, cfg) {
    var antes = { tf: CFG.tf, sinal: CFG.sinal, alvos: CFG.alvos, filtro: CFG.filtro, hedge: CFG.hedge };
    if (cfg) Object.assign(CFG, cfg);
    CFG.sinal = 'ciclos';
    var maior = null, menor = null;
    try {
      maior = await window.fetchCandles(CFG.ativo, tfMaior, 800);
      menor = await window.fetchCandles(CFG.ativo, tfMenor, 800);
    } catch (e) { maior = menor = null; }
    if (!Array.isArray(maior) || !Array.isArray(menor) || maior.length < 80 || menor.length < 80) {
      Object.assign(CFG, antes);
      return { erro: 'sem série para ' + tfMaior + '/' + tfMenor };
    }
    var dMaior = window.emaDir(maior, 8, 16), dMenor = window.emaDir(menor, 8, 16);
    // tempo menor alinhado sobre o maior (última vela menor conhecida)
    var j = 0, noMaior = [];
    for (var i = 0; i < maior.length; i++) {
      while (j + 1 < menor.length && menor[j + 1].time <= maior[i].time) j++;
      noMaior.push(dMenor[j]);
    }
    var k = 0, noMenor = [];
    for (var m = 0; m < menor.length; m++) {
      while (k + 1 < maior.length && maior[k + 1].time <= menor[m].time) k++;
      noMenor.push(dMaior[k]);
    }
    var divergencia = 0;
    var dirMaior = maior.map(function (_, x) {
      var op = noMaior[x] === -dMaior[x] && dMaior[x] !== 0;
      if (op) divergencia++;
      return op ? dMaior[x] : 0;
    });
    var dirMenor = menor.map(function (_, x) {
      return (dMenor[x] === -noMenor[x] && dMenor[x] !== 0) ? dMenor[x] : 0;
    });
    var contas = {};
    async function rodar(velas, dir, chave) {
      await preparar(velas);
      S.dir = dir;
      var n = S.velas.length;
      for (var x = 0; x < n; x++) passo(true);
      var c = S.teste, bruto = 0, custo = 0;
      c.ciclos.forEach(function (q) {
        bruto += q.total;
        custo += custoCiclo(q);
      });
      contas[chave] = { ciclos: c.ciclos.length, bruto: +bruto.toFixed(2), custo: +custo.toFixed(2),
                        liquido: +(bruto - custo).toFixed(2) };
    }
    await rodar(maior, dirMaior, 'maior');
    await rodar(menor, dirMenor, 'menor');
    Object.assign(CFG, antes);
    return { par: tfMaior + '/' + tfMenor, velasDivergentes: divergencia,
             maior: contas.maior, menor: contas.menor,
             somaBruta: +(contas.maior.bruto + contas.menor.bruto).toFixed(2),
             somaCusto: +(contas.maior.custo + contas.menor.custo).toFixed(2),
             somaLiquida: +(contas.maior.liquido + contas.menor.liquido).toFixed(2) };
  }

  // CUSTO DE EXECUÇÃO: cada fill paga 0,04% do nocional e mais 1 tick (0,01)
  // por unidade. Um ciclo tem 2 fills por perna (entrada e saída), 2 por trava
  // da escada e 2 extras quando o stop vira contra-ordem — contar só a entrada
  // e a saída subestimava o custo justamente nos ciclos que mais giram.
  // Cada fill paga sobre o SEU tamanho. A trava da escada é 0,6 do lote, e
  // cobrar-lhe 1,0 inflava o custo de todas as operações com escada (a maior
  // parte dos fills) e fazia a escada parecer no vermelho.
  function custoCiclo(q) {
    var t = q.tamanho || CFG.lote;
    var precoMedio = (q.entrada + q.precoSaida) / 2;
    var fill = function (preco, tam) { return 0.0004 * preco * tam + 0.01 * tam; };
    // parcial = 1 fill (é fechamento da principal); contrária = 2 (abre e fecha)
    var parcialTam = 0;
    (q.lista || []).forEach(function (tr) { if (tr.estado === 'parcial') parcialTam += (tr.tamanho || 0); });
    var custo = (1 + (q.reentradas || 0)) * (fill(precoMedio, t) + fill(precoMedio, Math.max(0, t - parcialTam)));
    (q.lista || []).forEach(function (tr) {
      custo += (tr.estado === 'parcial' ? 1 : 2) * fill(tr.preco || precoMedio, tr.tamanho || t);
    });
    if (q.motivo === 'trava de proteção') custo += 2 * fill(precoMedio, t);
    return custo;
  }

  // ── CARTEIRAS (futuros): reserva de 10% do lucro + saque a cada 15 dias ──
  // O risco por operação é fixo em % do caixa (padrão 1%), o resultado do ciclo
  // entra em R (resultado dividido pelo risco nominal), então o tamanho cresce
  // junto com o caixa. Do lucro de cada ciclo 10% vão para a reserva (não
  // negociada) e 90% ficam reinvestidos. A cada 15 dias, 10% do que o caixa
  // cresceu na janela é sacado para a carteira de retirada.
  async function carteiras(velas, opcoes) {
    var o = opcoes || {};
    var inicial = o.capital || 1000;
    var riscoPct = o.riscoPct || 1;
    var reservaPct = o.reservaPct || 10;
    var cicloDias = o.cicloDias || 15;
    var saquePct = o.saquePct || 10;
    var antes = { alvos: CFG.alvos, filtro: CFG.filtro, hedge: CFG.hedge, sinal: CFG.sinal };
    if (o.cfg) Object.assign(CFG, o.cfg);
    await preparar(velas);
    var n = S.velas.length;
    for (var i = 0; i < n; i++) passo(true);
    var c = S.teste;
    var caixa = inicial, reserva = 0, sacado = 0, pico = inicial, queda = 0, custoTotal = 0;
    var marca = S.velas[0].time, baseJanela = inicial, janelas = 0, historia = [];
    c.ciclos.forEach(function (q) {
      // cada rearme carrega um stop de 1R próprio: o risco do ciclo é
      // 1R x (1 + rearmes). Normalizar por isso mantém o risco do ciclo em
      // riscoPct, em vez de deixar o rearme multiplicar o risco por até 5.
      var pernas = 1 + (q.reentradas || 0);
      var riscoUsd = Math.abs(q.risco) * (q.tamanho || CFG.lote) * pernas;
      if (!(riscoUsd > 0)) return;
      // a corretora cobra por fill: o ciclo só entra na carteira depois do
      // custo, senão a carteira mostra o lucro que a taxa leva embora
      var custo = custoCiclo(q);
      custoTotal += custo;
      var r = (q.total - custo) / riscoUsd;
      var pnl = caixa * (riscoPct / 100) * r;
      if (pnl > 0) { var res = pnl * reservaPct / 100; reserva += res; pnl -= res; }
      caixa += pnl;
      var t = S.velas[Math.min(q.saida, n - 1)].time;
      while (t - marca >= cicloDias * 86400) {
        marca += cicloDias * 86400;
        janelas++;
        var ganho = Math.max(0, caixa - baseJanela);
        var tirar = ganho * saquePct / 100;
        caixa -= tirar;
        sacado += tirar;
        baseJanela = caixa;
      }
      var total = caixa + reserva + sacado;
      if (total > pico) pico = total;
      var dd = pico > 0 ? (pico - total) / pico * 100 : 0;
      if (dd > queda) queda = dd;
      if (historia.length < 4000) historia.push({ t: t, caixa: +caixa.toFixed(2), total: +total.toFixed(2), r: +r.toFixed(2) });
    });
    Object.assign(CFG, antes);
    var total2 = caixa + reserva + sacado;
    return { inicial: inicial, caixaFinal: +caixa.toFixed(2), reserva: +reserva.toFixed(2),
             sacado: +sacado.toFixed(2), total: +total2.toFixed(2), custos: +custoTotal.toFixed(2),
             retornoPct: +((total2 / inicial - 1) * 100).toFixed(1), quedaPct: +queda.toFixed(1),
             ciclos: c.ciclos.length, janelasDe15d: janelas, historia: historia };
  }

  function fecharGrid(ctx, i, preco, motivo) {
    var p = ctx.pos;
    if (!p || !p.layers || !p.layers.length) return;
    var totalSize = p.totalSize || 0;
    var avgPrice = p.avgPrice || p.layers[0].entrada;
    var pnl = 0;
    p.layers.forEach(function (l) {
      pnl += (preco - l.entrada) * p.lado * l.tamanho;
    });
    var q = { lado: p.lado === 1 ? 'compra' : 'venda', entrada: avgPrice, precoSaida: preco,
      tamanho: totalSize, total: pnl, risco: p.risco, saida: i, lista: [], reentradas: 0,
      motivo: motivo };
    ctx.ciclos.push(q);
    tgAlert({ type: 'close', side: p.lado, entry: avgPrice, exit: preco, motivo: motivo, total: pnl, r: p.risco ? pnl / (p.risco * totalSize) : 0 });
    ctx.pos = null;
    ctx.marcadores.push({ i: i, preco: preco, lado: p.lado, tipo: motivo });
  }

  function passoGrid(mudo) {
    var ctx = S.teste;
    if (!ctx) return false;
    if (ctx.i >= S.velas.length - 1) { parar(); return false; }
    ctx.i++;
    var i = ctx.i, v = S.velas[i], p = ctx.pos;
    var atr = (S.ind.atr && S.ind.atr[i]) || v.close * 0.01;

    // ENTRADA INICIAL (camada 1)
    if (!p) {
      var s = sinalEm(i);
      if (s && passaFiltroBase(i, s) && passaFiltroClimax(i, s) && passaScore(i, s)) {
        var ent = v.close;
        var risco = CFG.stop * atr;
        var layer = { entrada: ent, tamanho: CFG.lote, i: i };
        ctx.pos = {
          lado: s, i: i, entrada: ent, risco: risco, tamanho: CFG.lote,
          layers: [layer], totalSize: CFG.lote, avgPrice: ent,
          lastEntry: ent, layerCount: 1,
          stop: ent - s * risco * CFG.gridMaxSlAtr,
          alvoBase: ent + s * CFG.gridTpAtrMul * risco,
          revRsi: s === 1 ? (S.ind.revRsi70 ? S.ind.revRsi70[i] : null) : (S.ind.revRsi30 ? S.ind.revRsi30[i] : null)
        };
        tgAlert({ type: 'entry', side: s, price: ent, gradient: 'grid' });
        return true;
      }
      return true;
    }

    // ESCALONAMENTO (camadas 2-4): recuo de step_atr * ATR da última entrada
    if (p.layerCount < CFG.gridMaxOrdens) {
      var pullback = p.lado === 1
        ? (p.lastEntry - v.low) / atr
        : (v.high - p.lastEntry) / atr;
      // precisa mostrar absorção (volume delta no sentido da operação)
      var volDelta = 0;
      if (v.volume && v.taker) volDelta = (v.taker * 2 - v.volume) / v.volume;
      var absorcao = p.lado === 1 ? volDelta > 0 : volDelta < 0;
      if (pullback >= CFG.gridStepAtr && absorcao) {
        var scaledQty = CFG.lote * Math.pow(CFG.gridLotMult, p.layerCount);
        var ent2 = v.close;
        p.layers.push({ entrada: ent2, tamanho: scaledQty, i: i });
        p.totalSize += scaledQty;
        // recalcular preço médio
        var sum = 0;
        p.layers.forEach(function (l) { sum += l.entrada * l.tamanho; });
        p.avgPrice = sum / p.totalSize;
        p.lastEntry = ent2;
        p.layerCount++;
        p.stop = p.avgPrice - p.lado * p.risco * CFG.gridMaxSlAtr;
      }
    }

    // SAÍDA COLETIVA
    var avgP = p.avgPrice;
    var tp = p.lado === 1
      ? avgP + CFG.gridTpAtrMul * p.risco
      : avgP - CFG.gridTpAtrMul * p.risco;
    // cap pelo RevRSI 70/30
    if (CFG.useRevTp && p.revRsi != null) {
      tp = p.lado === 1 ? Math.min(tp, p.revRsi) : Math.max(tp, p.revRsi);
    }
    // FVG: usar ímã magnético como alvo dinâmico (se mais próximo que TP calculado)
    if (CFG.fvgFiltro && S.ind && S.ind.fvg) {
      var f = S.ind.fvg;
      if (p.lado === 1 && f.nearestBear !== null && f.nearestBear < tp) tp = f.nearestBear;
      if (p.lado === -1 && f.nearestBull !== null && f.nearestBull > tp) tp = f.nearestBull;
    }
    var sl = p.lado === 1
      ? avgP - CFG.gridMaxSlAtr * p.risco
      : avgP + CFG.gridMaxSlAtr * p.risco;

    var saiu = false;
    if (p.lado === 1) {
      if (v.low <= sl) { fecharGrid(ctx, i, sl, 'stop global'); saiu = true; }
      else if (v.high >= tp) { fecharGrid(ctx, i, tp, 'alvo cesta'); saiu = true; }
    } else {
      if (v.high >= sl) { fecharGrid(ctx, i, sl, 'stop global'); saiu = true; }
      else if (v.low <= tp) { fecharGrid(ctx, i, tp, 'alvo cesta'); saiu = true; }
    }
    // reversão também fecha
    if (!saiu) {
      var rev = reversao(i);
      if (rev && rev === -p.lado) {
        fecharGrid(ctx, i, p.lado === 1 ? v.high : v.low, 'reversão');
        saiu = true;
      }
    }
    return true;
  }

  function passo(mudo) {
    if (CFG.modo === 'grid') return passoGrid(mudo);
    var ctx = S.teste;
    if (!ctx) return false;
    if (ctx.i >= S.velas.length - 1) { parar(); return false; }
    ctx.i++;
    var i = ctx.i, v = S.velas[i], p = ctx.pos;

    var abriuAgora = false;
    if (!p) {
      var s = sinalEm(i);
             if (s && passaFiltroBase(i, s) && passaFiltroClimax(i, s) && passaScore(i, s)) { abrir(ctx, i, s); abriuAgora = true; }
    }

    // a posicao nasce no fechamento desta vela: o range dela ja passou, entao
    // stop, alvo e travas so valem a partir da vela seguinte
    p = ctx.pos;
    if (p && !abriuAgora && p.hedge) {
      // ciclo travado: a contra-ordem é quem decide a saída. O alvo dela é 1R
      // além do stop (empata o prejuízo e começa a lucrar); se o preço voltar
      // ao preço da trava, ela sai no zero e o ciclo fecha no pior caso o stop.
      var h = p.hedge, saiuH = false, precoH = 0, rearmar = false;
      if (h.lado === -1) {
        if (v.low <= h.alvo) { h.resultado = (h.preco - h.alvo) * h.tamanho; saiuH = true; precoH = h.alvo; }
        else if (v.high >= h.preco) { h.resultado = 0; rearmar = true; }
      } else {
        if (v.high >= h.alvo) { h.resultado = (h.alvo - h.preco) * h.tamanho; saiuH = true; precoH = h.alvo; }
        else if (v.low <= h.preco) { h.resultado = 0; rearmar = true; }
      }
      if (saiuH) {
        fechar(ctx, i, precoH, h.resultado > 0 ? 'trava de proteção' : 'zero');
      } else if (rearmar && (p.reentradas || 0) >= CFG.rearmes) {
        // sem rearme disponível a operação tem de fechar: sem isto a posição
        // ficava presa esperando o alvo da trava e sumia do livro (o ciclo
        // nunca entrava no resultado), o que inflava qualquer comparação
        fechar(ctx, i, h.preco, 'zero');
      } else if (rearmar && (p.reentradas || 0) < CFG.rearmes) {
        // A operação NÃO MORRE NO RUÍDO: o preço voltou ao ponto da contra-ordem,
        // a trava sai no zero e o principal é rearmado no mesmo preço, com o
        // mesmo alvo. É o que faz a venda no topo persistir até o movimento.
        var dist = CFG.alvos === 'atr' ? CFG.alvo * p.risco : (p.unidade || CFG.alvo * p.risco);
        if (!(dist >= p.risco)) dist = p.risco;
        p.entrada = h.preco;
        p.i = i;
        p.legAberta = true;
        p.reentradas = (p.reentradas || 0) + 1;
        p.hedge = null;
        p.stop = h.preco - p.lado * p.risco;
        p.alvo = h.preco + p.lado * dist;
      }
    } else if (p && !abriuAgora) {
      var rev = reversao(i);
      if (rev && rev === -p.lado) {
        fechar(ctx, i, p.lado === 1 ? v.high : v.low, 'reversão');
      } else {
      var d = p.risco;
      // stop e alvo primeiro: e a ordem conservadora do relatorio
      var stopPego = (p.lado === 1 && v.low <= p.stop) || (p.lado === -1 && v.high >= p.stop);
      if (stopPego && CFG.hedge === 'auto') {
        // TRAVA DE PROTEÇÃO: o stop não encerra no prejuízo, ele VIRA contra-ordem
        // (numa venda do principal, a trava é uma compra) com o mesmo tamanho. O
        // principal fica travado no stop e o ciclo só fecha no zero ou acima —
        // a trava assume o risco e lucra se o preço continuar contra.
        var precoStop = p.lado === 1 ? Math.min(p.stop, v.open) : Math.max(p.stop, v.open);
        p.realizado = (p.realizado || 0) + (precoStop - p.entrada) * p.lado * p.tamanho;
        p.legAberta = false;   // a perna principal foi encerrada no stop
        p.entrada = precoStop;
        p.hedge = { lado: -p.lado, preco: precoStop, tamanho: p.tamanho, alvo: precoStop - p.lado * p.risco, resultado: 0 };
      } else if (stopPego) {
        fechar(ctx, i, p.lado === 1 ? Math.min(p.stop, v.open) : Math.max(p.stop, v.open), 'stop');
      }
      else if (p.lado === 1 && v.high >= p.alvo) fechar(ctx, i, p.alvo, 'alvo');
      else if (p.lado === -1 && v.low <= p.alvo) fechar(ctx, i, p.alvo, 'alvo');
      }
    }

    p = ctx.pos;
    if (p && !abriuAgora) {
      var d2 = p.unidade || p.risco;
      CFG.niveis.forEach(function (niv, k) {
        if (p.usados[k]) return;
        var nivel = p.entrada + p.lado * niv * d2;
        if ((p.lado === 1 && v.high >= nivel) || (p.lado === -1 && v.low <= nivel)) {
          p.usados[k] = 1;
          abrirTrava(p, nivel, niv, d2, i);
        }
      });
      // níveis recolocados: o livro é relido depois de uma perna anular.
      if (p.pendentes && p.pendentes.length) {
        p.pendentes.forEach(function (q) {
          if (q.usado) return;
          if (q.espera) {
            // 'mesmo' só rearma quando o preço volta para o lado da principal
            if (p.lado === 1 ? v.close > q.preco : v.close < q.preco) return;
            q.espera = false;
          }
          if ((p.lado === 1 && v.high >= q.preco) || (p.lado === -1 && v.low <= q.preco)) {
            q.usado = true;
            abrirTrava(p, q.preco, (q.preco - p.entrada) * p.lado / d2, d2, i);
          }
        });
        p.pendentes = p.pendentes.filter(function (q) { return !q.usado; });
      }
      p.travas.forEach(function (t) {
        // 'parcial' já foi realizada no nível. A trava também não sai na vela
        // em que nasceu: com corte no próprio preço (zero a zero) o pavio que
        // criou o nível fecharia a perna no mesmo instante.
        if (t.estado !== 'aberta' || t.aberta >= i) return;
        var anulou = false;
        if (p.lado === 1) {
          if (v.low <= t.alvo) { t.resultado = (t.preco - t.alvo) * t.tamanho; t.estado = 'alvo'; t.saida = i; p.pnlTravas += t.resultado; }
          else if (t.corte != null && v.high >= t.corte) { t.resultado = (t.preco - t.corte) * t.tamanho; t.estado = 'corte'; t.saida = i; p.pnlTravas += t.resultado; anulou = true; }
        } else {
          if (v.high >= t.alvo) { t.resultado = (t.alvo - t.preco) * t.tamanho; t.estado = 'alvo'; t.saida = i; p.pnlTravas += t.resultado; }
          else if (t.corte != null && v.low <= t.corte) { t.resultado = (t.corte - t.preco) * t.tamanho; t.estado = 'corte'; t.saida = i; p.pnlTravas += t.resultado; anulou = true; }
        }
        // STOP MÓVEL: depois de X R de lucro a perna vai para o zero a zero.
        // É o breakeven "depois de X pips" do dono: o stop inicial (1R, por
        // exemplo) segura o ruído, e só quando a perna já pagou X R o zero a
        // zero assume. Sem isto, o stop é fixo do começo ao fim.
        if (!anulou && CFG.protegeDepois > 0 && t.corte != null && t.corte !== t.preco) {
          var gatilho = t.preco - p.lado * CFG.protegeDepois * d2;
          if ((p.lado === 1 && v.low <= gatilho) || (p.lado === -1 && v.high >= gatilho)) t.corte = t.preco;
        }
        // anulou no zero: a perna volta para o livro, conforme CFG.rearmeModo
        if (anulou) rearmarTrava(p, t, d2, v.close);
      });
    }
    if (!mudo) pintarTeste();
    return true;
  }

  /* ── gráfico ────────────────────────────────────────────────────── */
  function criarGrafico() {
    if (S.chart || !window.LightweightCharts) return;
    // o cartao nasce escondido na gaveta: criar o grafico com 0 de largura
    // deixava os canvas presos em style.width:0px mesmo depois de abrir
    if (!el.graf || el.graf.clientWidth < 60) return;
    S.chart = LightweightCharts.createChart(el.graf, {
      layout: { background: { color: '#ffffff' }, textColor: '#5c6068', fontSize: 10 },
      grid: { vertLines: { color: '#f4f4f6' }, horzLines: { color: '#f4f4f6' } },
      rightPriceScale: { borderColor: C.linha, scaleMargins: { top: 0.14, bottom: 0.14 } },
      timeScale: { borderColor: C.linha, timeVisible: true, secondsVisible: false },
      handleScroll: false, handleScale: false
    });
    S.serie = S.chart.addCandlestickSeries({ upColor: C.verde, downColor: C.vermelho, borderVisible: false, wickUpColor: C.verde, wickDownColor: C.vermelho });
    S.ema8 = S.chart.addLineSeries({ color: '#2979FF', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title: 'EMA 8' });
    S.ema16 = S.chart.addLineSeries({ color: '#E91E63', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title: 'EMA 16' });
  }
  // Dimensiona o grafico pelo tamanho real da caixa e, se o v4 deixar o
  // conteudo no tamanho antigo, reaplica: era isso que fazia o grafico passar
  // por baixo do bloco da conta na gaveta estreita.
  function ajustarGrafico() {
    if (!S.chart || !el.graf) return;
    var larg = Math.floor(el.graf.clientWidth), alt = Math.floor(el.graf.clientHeight);
    if (!(larg > 0 && alt > 0)) return;
    try {
      if (typeof S.chart.resize === 'function') S.chart.resize(larg, alt);
      else S.chart.applyOptions({ width: larg, height: alt });
    } catch (e) { try { S.chart.applyOptions({ width: larg, height: alt }); } catch (e2) {} }
    var interno = el.graf.querySelector('div');
    if (interno && Math.abs(parseFloat(interno.style.width || '0') - larg) > 1) {
      try { S.chart.applyOptions({ width: larg, height: alt }); } catch (e) {}
    }
  }
  function limpar() { S.linhas.forEach(function (l) { try { S.serie.removePriceLine(l); } catch (e) {} }); S.linhas = []; }
  function linha(preco, cor, titulo, tracejado) {
    try {
      S.linhas.push(S.serie.createPriceLine({ price: preco, color: cor, lineWidth: 1, lineStyle: tracejado ? 2 : 0, axisLabelVisible: true, title: titulo }));
    } catch (e) {}
  }

  function desenhar() {
    // O cartao abre e fecha (e no celular ele nasce dentro da gaveta): o
    // observer entra antes de criar, senao a criacao adiada nunca seria
    // retomada quando o cartao ganhasse largura.
    var host = el.graf;
    if (typeof ResizeObserver !== 'undefined' && host && !el._rxObs) {
      el._rxObs = new ResizeObserver(function () {
        // a gaveta anima a largura: medir na hora do aviso pega um tamanho
        // intermediario e o grafico fica maior do que a coluna (visto: 330px
        // de canvas dentro de 261px de caixa). Mede depois do quadro assentar.
        requestAnimationFrame(function () { ajustarGrafico(); try { desenhar(); } catch (e) {} });
      });
      el._rxObs.observe(host);
    }
    criarGrafico();
    if (!S.serie) return;
    ajustarGrafico();
    var ctx = S.teste;
    var ate = ctx ? ctx.i : S.velas.length - 1;
    var de = Math.max(0, ate - 260);
    S.serie.setData(S.velas.slice(de, ate + 1).map(function (x) { return { time: x.time, open: x.open, high: x.high, low: x.low, close: x.close }; }));
    // EMAs 8 e 16 nas cores do painel
    if (S.ind && S.ema8 && S.ema16) {
      var fatia = S.velas.slice(de, ate + 1);
      var e8 = S.ind.e8, e16 = S.ind.e16;
      S.ema8.setData(fatia.map(function (x, k) {
        var i = de + k, v = (e8 && e8[i] != null) ? e8[i] : null;
        return v == null ? null : { time: x.time, value: v };
      }).filter(function (x) { return x != null; }));
      S.ema16.setData(fatia.map(function (x, k) {
        var i = de + k, v = (e16 && e16[i] != null) ? e16[i] : null;
        return v == null ? null : { time: x.time, value: v };
      }).filter(function (x) { return x != null; }));
    }
    limpar();
    var marcas = [];
    if (ctx) {
      ctx.ciclos.forEach(function (c) {
        if (c.i < de) return;
        marcas.push({ time: S.velas[c.i].time, position: c.lado === 1 ? 'belowBar' : 'aboveBar', color: C.tinta, shape: c.lado === 1 ? 'arrowUp' : 'arrowDown', text: (c.lado === 1 ? 'C ' : 'V ') + n(c.entrada, 0) });
        marcas.push({ time: S.velas[c.saida].time, position: 'aboveBar', color: c.total >= 0 ? C.verde : C.vermelho, shape: 'circle', text: c.motivo + ' ' + usd(c.total) });
        c.lista.forEach(function (t) {
          if (t.aberta >= de) marcas.push({ time: S.velas[t.aberta].time, position: t.lado === 1 ? 'belowBar' : 'aboveBar', color: C.ouro, shape: 'square', text: Math.round(t.nivel * 100) / 100 + 'R' });
        });
      });
      var p = ctx.pos;
      if (p) {
        marcas.push({ time: S.velas[p.i].time, position: p.lado === 1 ? 'belowBar' : 'aboveBar', color: C.vermelho, shape: p.lado === 1 ? 'arrowUp' : 'arrowDown', text: (p.lado === 1 ? 'COMPRA ' : 'VENDA ') + n(p.entrada, 0) });
        linha(p.entrada, '#5c6068', 'entrada', true);
        linha(p.stop, C.vermelho, 'stop');
        linha(p.alvo, C.verde, 'alvo 2R');
        p.travas.forEach(function (t) { linha(t.preco, C.ouro, Math.round(t.nivel * 100) / 100 + 'R', true); });
      }
    }
    try { S.serie.setMarkers(marcas.sort(function (a, b) { return a.time - b.time; })); } catch (e) {}
    S.chart.timeScale().fitContent();
  }

  /* ── painéis ────────────────────────────────────────────────────── */
  function pintarTeste() {
    var ctx = S.teste;
    if (!ctx) { el.estado.innerHTML = '<i>modo de teste parado</i><b>--</b>'; return; }
    var p = ctx.pos, v = S.velas[ctx.i];
    var aberto = 0;
    if (p) {
      aberto = (v.close - p.entrada) * p.lado * p.tamanho;
      p.travas.forEach(function (t) { if (t.estado === 'aberta') aberto += (v.close - t.preco) * t.lado * t.tamanho; });
    }
    var acertos = ctx.ciclos.filter(function (c) { return c.total > 0; }).length;
    var custos = ctx.ciclos.reduce(function (s, q) { return s + custoCiclo(q); }, 0);
    var cls = function (x) { return x >= 0 ? 'rc-pos' : 'rc-neg'; };
    el.estado.innerHTML = [
      ['estado', p ? '<span class="' + (p.lado === 1 ? 'rc-pos' : 'rc-neg') + '">' + (p.lado === 1 ? 'COMPRADO' : 'VENDIDO') + '</span>' : 'fora do mercado'],
      ['vela', hhmm(v.time) + ' · ' + n(v.close, 1)],
      ['entrada', p ? n(p.entrada, 1) : '--'],
      ['stop / alvo', p ? n(p.stop, 1) + ' / ' + n(p.alvo, 1) + (p.alvoNome ? ' · ' + p.alvoNome : '') : '--'],
      ['travas abertas', p ? String(p.travas.filter(function (t) { return t.estado === 'aberta'; }).length) : '0'],
      ['resultado aberto', '<span class="' + cls(aberto) + '">' + usd(aberto) + '</span>'],
      ['ciclos fechados', String(ctx.ciclos.length)],
      ['acerto', ctx.ciclos.length ? Math.round(acertos / ctx.ciclos.length * 100) + '%' : '--'],
      ['resultado acumulado', '<span class="' + cls(ctx.equity + aberto) + '">' + usd(ctx.equity + aberto) + '</span>'],
      // sem a linha de custo o painel mostrava um lucro que a corretora leva:
      // taxa por fill + 1 tick, contando travas e rearmes
      ['custos', '<span class="rc-neg">−' + n(custos, 2) + '</span>'],
      ['líquido', '<span class="' + cls(ctx.equity + aberto - custos) + '">' + usd(ctx.equity + aberto - custos) + '</span>']
    ].map(function (l) { return '<i>' + l[0] + '</i><b>' + l[1] + '</b>'; }).join('');

    // livro de ordens vivo
    var linhas = ['<tr><th>ordem</th><th>lado</th><th class="n">preço</th><th class="n">tamanho</th><th>estado</th><th class="n">resultado</th></tr>'];
    if (p) {
      linhas.push('<tr class="principal"><td>principal</td><td>' + (p.lado === 1 ? 'compra' : 'venda') + '</td><td class="n">' + n(p.entrada, 1) + '</td><td class="n">' + n(p.tamanho, 2) + '</td><td><span class="rc-pill aberta">aberta</span></td><td class="n ' + cls(aberto) + '">' + usd(aberto) + '</td></tr>');
      if (p.hedge) {
        linhas.push('<tr class="principal"><td>trava de proteção</td><td>' + (p.hedge.lado === 1 ? 'compra' : 'venda') +
          '</td><td class="n">' + n(p.hedge.preco, 1) + '</td><td class="n">' + n(p.hedge.tamanho, 2) +
          '</td><td><span class="rc-pill aberta">aberta</span></td><td class="n">' + usd(p.hedge.resultado || 0) + '</td></tr>');
      }
      p.travas.forEach(function (t, k) {
        linhas.push('<tr><td>trava ' + (k + 1) + ' · ' + (Math.round(t.nivel * 100) / 100) + 'R</td><td>' + (t.lado === 1 ? 'compra' : 'venda') + '</td><td class="n">' + n(t.preco, 1) + '</td><td class="n">' + n(t.tamanho, 3) + '</td><td><span class="rc-pill ' + t.estado + '">' + t.estado + '</span></td><td class="n ' + cls(t.resultado) + '">' + usd(t.resultado) + '</td></tr>');
      });
    } else {
      var ult = ctx.ciclos[ctx.ciclos.length - 1];
      if (ult) {
        linhas.push('<tr class="principal"><td>último ciclo</td><td>' + (ult.lado === 1 ? 'compra' : 'venda') + '</td><td class="n">' + n(ult.entrada, 1) + '</td><td class="n">' + n(CFG.lote, 2) + '</td><td><span class="rc-pill ' + (ult.motivo === 'alvo' ? 'alvo' : 'corte') + '">' + ult.motivo + '</span></td><td class="n ' + cls(ult.total) + '">' + usd(ult.total) + '</td></tr>');
        ult.lista.forEach(function (t, k) {
          linhas.push('<tr><td>trava ' + (k + 1) + ' · ' + (Math.round(t.nivel * 100) / 100) + 'R</td><td>' + (t.lado === 1 ? 'compra' : 'venda') + '</td><td class="n">' + n(t.preco, 1) + '</td><td class="n">' + n(t.tamanho, 3) + '</td><td><span class="rc-pill ' + t.estado + '">' + t.estado + '</span></td><td class="n ' + cls(t.resultado) + '">' + usd(t.resultado) + '</td></tr>');
        });
      } else linhas.push('<tr><td colspan="6" style="color:#8a8f98">aguardando o próximo cruzamento</td></tr>');
    }
    el.livro.innerHTML = linhas.join('');

    // proximo disparo
    var i = ctx.i, m = S.ind;
    if (m && m.atr[i] != null) {
      var r = m.rsi[i], at = m.atr[i], preco = v.close;
      var ladoPrev = m.e8[i] > m.e16[i] ? 1 : -1;
      var alvoPrev = alvoPorMedias(i, preco, ladoPrev);
      var baseTxt = m.base.map(function (b) {
        return b.nome.replace('EMA ', 'e').replace('MA ', 'm') + ' ' + (b.s[i] != null ? n(b.s[i], 0) : '--');
      }).join(' · ');
      el.disparo.innerHTML = [
        ['cruzamento', m.e8[i] > m.e16[i] ? 'EMA8 acima' : 'EMA8 abaixo'],
        ['RSI 14', n(r, 1) + (r > 55 ? ' · força de compra' : r < 45 ? ' · força de venda' : ' · sem força')],
        ['ATR 14', n(at, 1)],
        ['base de médias', baseTxt],
        ['alvo pela base', n(alvoPrev.nivel, 1) + ' · ' + alvoPrev.nome],
        ['se entrar agora', 'stop ' + n(preco - ladoPrev * at, 1) + ' · risco 1 ATR']
      ].map(function (l) { return '<i>' + l[0] + '</i><b>' + l[1] + '</b>'; }).join('');
    }
    desenhar();
  }

  /* ── controles ──────────────────────────────────────────────────── */
  function serieDoPainel() {
    try {
      if (typeof candles !== 'undefined' && Array.isArray(candles) && candles.length > 80) {
        if (typeof currentSym !== 'undefined' && currentSym) CFG.ativo = currentSym;
        if (typeof currentTF !== 'undefined' && currentTF) CFG.tf = currentTF;
        return norm(candles);
      }
    } catch (e) {}
    return null;
  }

  async function carregarVelas() {
    // 1) a serie do proprio grafico: mesma fonte e mesma abertura de vela, sem deslocamento
    var p = serieDoPainel();
    if (p && p.length > 80) return p;
    try {
      if (typeof window.fetchCandles === 'function') {
        var v = await window.fetchCandles(CFG.ativo, CFG.tf, 1500);
        if (Array.isArray(v) && v.length > 80) return norm(v);
      }
    } catch (e) {}
    // 2) o deposito do impressor: o historico ja lido fica guardado no navegador
    // e vale mais que uma nova chamada de rede (funciona mesmo offline)
    try {
      if (window.ImpressorAtlas) {
        var dep = await window.ImpressorAtlas.serie(CFG.ativo, CFG.tf);
        if (Array.isArray(dep) && dep.length > 80) return norm(dep);
      }
    } catch (e) {}
    try {
      var r = await fetch(PONTE + '/velas?sym=' + encodeURIComponent(CFG.ativo) + '&tf=' + encodeURIComponent(CFG.tf) + '&alvo=1500', { cache: 'no-store' });
      var d = await r.json();
      if (d && d.velas && d.velas.length > 80) return norm(d.velas);
    } catch (e) {}
    // espelho: so segura a tela quando o principal nao responde
    try {
      var r2 = await fetch(PONTE + '/pacote?sym=' + encodeURIComponent(CFG.ativo) + '&tf=' + encodeURIComponent(CFG.tf) + '&alvo=1500', { cache: 'no-store' });
      var d2 = await r2.json();
      return norm(d2.velas || []);
    } catch (e) {
      try {
        var dep2 = window.ImpressorAtlas ? await window.ImpressorAtlas.serie(CFG.ativo, CFG.tf) : null;
        if (Array.isArray(dep2)) return norm(dep2);
      } catch (e2) {}
      return [];
    }
  }
  function norm(l) {
    var out = [], vistos = {};
    (l || []).forEach(function (c) {
      var o = Array.isArray(c)
        ? { time: Number(c[0]), open: Number(c[1]), close: Number(c[2]), high: Number(c[3]), low: Number(c[4]), volume: +c[5], taker: +c[9] }
        : { time: Number(c.time), open: Number(c.open), close: Number(c.close), high: Number(c.high), low: Number(c.low), volume: +(c.volume || c[5] || 0), taker: +(c.taker || c[9] || 0) };
      if (o.time > 1e11) o.time = Math.floor(o.time / 1000);
      if (!isFinite(o.time) || !isFinite(o.close) || o.high < o.low) return;
      if (vistos[o.time]) return;
      vistos[o.time] = 1; out.push(o);
    });
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
  }

  // velasExternas: serie pronta (ex.: core/dados/m15_btcusdt_15m.json) para
  // estudar o robo em papel sem depender da ponte nem do modo ao vivo.
  async function preparar(velasExternas) {
    el.rodar.textContent = 'lendo...'; el.rodar.disabled = true;
    var externa = Array.isArray(velasExternas) && velasExternas.length > 80;
    try {
      S.velas = externa ? norm(velasExternas) : await carregarVelas();
      if (S.velas.length < 80) throw new Error('série curta');
      S.ind = indicadores(S.velas);
      S.dir = await construirDirecao(S.velas);
      // serie externa e a serie inteira do estudo: o teste comeca no primeiro
      // ponto valido para estudar todos os ciclos, e nao na janela dos ultimos
      // 900 que o acompanhamento ao vivo usa
      S.teste = novoTeste(externa ? 20 : Math.max(20, S.velas.length - 900));
      pintarTeste();
      el.aviso.textContent = externa
        ? 'Série do estudo · ' + S.velas.length + ' velas de ' + CFG.tf + ' em ' + CFG.ativo + '. O robô opera vela por vela sobre ela: ▶ testar segue de onde parou.'
        : 'Série real de ' + S.velas.length + ' velas de ' + CFG.tf + ' em ' + CFG.ativo + '. Teste posicionado no início da janela: toque em ▶ para o robô operar vela por vela, como se fosse ao vivo.';
    } catch (e) {
      el.aviso.textContent = 'Não consegui ler a série agora. Toque em Rodar de novo em alguns segundos.';
    } finally { el.rodar.textContent = 'Rodar'; el.rodar.disabled = false; }
  }

  function tocar() {
    if (S.timer) { parar(); return; }
    if (!S.teste) { preparar().then(tocar); return; }
    el.play.classList.add('on'); el.play.textContent = '❚❚';
    S.timer = setInterval(function () { if (!passo()) parar(); }, S.ms);
  }
  function parar() {
    if (S.timer) clearInterval(S.timer);
    S.timer = null;
    if (el.play) { el.play.classList.remove('on'); el.play.textContent = '▶'; }
  }
  function avancar(k) {
    parar();
    if (!S.teste) { preparar().then(function () { avancar(k); }); return; }
    for (var i = 0; i < (k || 1); i++) { if (!passo()) break; }
  }
  /* ── modo ao vivo: o robo acompanha a vela que esta formando ─────── */
  var CHAVE = 'vx.robo.vivo.v1';
  function lerPref() { try { return JSON.parse(localStorage.getItem(CHAVE) || '{}'); } catch (e) { return {}; } }
  function gravarPref(o) { try { localStorage.setItem(CHAVE, JSON.stringify(o)); } catch (e) {} }
  function chaveInicio() { return CFG.ativo + '|' + CFG.tf; }

  function inicioDoTeste(v) {
    var p = lerPref(), ts = p[chaveInicio()];
    if (!ts) {
      ts = v[Math.max(20, v.length - 1200)].time;
      p[chaveInicio()] = ts; gravarPref(p);
    }
    for (var i = 0; i < v.length; i++) if (v[i].time >= ts) return Math.max(20, i);
    return Math.max(20, v.length - 1200);
  }

  async function vivoRodar() {
    if (!S.vivo) return;
    try {
      el.vivoLinha.textContent = 'lendo a série...';
      var v = await carregarVelas();
      if (!Array.isArray(v) || v.length < 80) throw new Error('serie curta');
      S.velas = v; S.ind = indicadores(v);
      S.dir = await construirDirecao(v);
      S.teste = novoTeste(inicioDoTeste(v));
      S.silencioso = true;
      var guarda = 0;
      while (S.teste.i < v.length - 1 && guarda++ < 6000) passo(true);
      S.silencioso = false;
      pintarTeste();
      var ult = v[v.length - 1], ctx = S.teste;
      var aberto = 0;
      if (ctx.pos) {
        aberto = (ult.close - ctx.pos.entrada) * ctx.pos.lado * ctx.pos.tamanho;
        ctx.pos.travas.forEach(function (t) { if (t.estado === 'aberta') aberto += (ult.close - t.preco) * t.lado * t.tamanho; });
      }
      el.vivoLinha.innerHTML = '<b>● AO VIVO</b> · vela ' + hhmm(ult.time) + ' · ' + n(ult.close, 1) +
        ' · ciclos ' + ctx.ciclos.length + ' · acumulado <span class="' + ((ctx.equity + aberto) >= 0 ? 'rc-pos' : 'rc-neg') + '">' + usd(ctx.equity + aberto) + '</span>' +
        ' · atualizado ' + hhmm(Math.floor(Date.now() / 1000));
    } catch (e) {
      el.vivoLinha.textContent = 'sem leitura agora, tento de novo em 20s';
    }
  }

  function vivoLigar() {
    S.vivo = true;
    el.vivo.classList.add('on'); el.vivo.textContent = '● ao vivo';
    if (S.timer) parar();
    vivoRodar();
    S.vivoTimer = setInterval(vivoRodar, 20000);
  }
  function vivoDesligar() {
    S.vivo = false;
    if (S.vivoTimer) clearInterval(S.vivoTimer);
    S.vivoTimer = null;
    el.vivo.classList.remove('on'); el.vivo.textContent = '● ao vivo';
    el.vivoLinha.textContent = 'modo ao vivo desligado';
  }
  function alternarVivo() { if (S.vivo) vivoDesligar(); else vivoLigar(); }

  function reiniciar() {
    parar();
    if (!S.velas.length) { preparar(); return; }
    S.teste = novoTeste(Math.max(20, S.velas.length - 900));
    pintarTeste();
  }

  /* ── interface ──────────────────────────────────────────────────── */
  function estilo() {
    if (document.getElementById('rc-estilo')) return;
    var s = document.createElement('style'); s.id = 'rc-estilo';
    s.textContent = [
      // a media query olha a janela, mas o cartao vive numa gaveta de ~300px:
      // sem container query ele continuava em duas colunas e o grafico ficava
      // com 128px de largura
      '#robo-ciclos-card{background:#fff;border:1px solid ' + C.linha + ';border-radius:12px;padding:10px 11px;font-family:Inter,system-ui,sans-serif;color:' + C.tinta + ';font-size:11px;container-type:inline-size}',
      '#robo-ciclos-card *{box-sizing:border-box}',
      '.rc-topo{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-end;margin-bottom:8px}',
      '.rc-campo{display:flex;flex-direction:column;gap:2px}',
      '.rc-campo span{font-size:8px;letter-spacing:.6px;text-transform:uppercase;color:' + C.fraco + '}',
      'select.rc-sel{border:1px solid ' + C.linha + ';border-radius:7px;padding:4px 6px;font-size:11px;font-family:inherit;background:#fff;color:' + C.tinta + '}',
      '.rc-btn{border:1px solid ' + C.linha + ';background:#fff;border-radius:8px;padding:6px 10px;font-size:11px;font-weight:600;cursor:pointer;color:' + C.tinta + ';min-height:32px;font-family:inherit}',
      '.rc-btn.on{background:' + C.vermelho + ';border-color:' + C.vermelho + ';color:#fff}',
      // minmax(0,..) e min-width:0 nas colunas: sem isso a coluna da conta
      // não encolhe abaixo do próprio conteúdo e passa por cima do gráfico,
      // cobrindo os sinais e os rótulos de preço na gaveta estreita
      '.rc-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:8px}',
      '.rc-grid > *{min-width:0}',
      '@media(max-width:820px){.rc-grid{grid-template-columns:minmax(0,1fr)}}',
      '@container (max-width:640px){.rc-grid{grid-template-columns:minmax(0,1fr)}.rc-graf{height:220px}}',
      '.rc-bloco{border:1px solid ' + C.linha + ';border-radius:10px;padding:8px;background:#fff;overflow:hidden;min-width:0}',
      '.rc-bloco h4{margin:0 0 6px;font-size:8.5px;letter-spacing:1px;text-transform:uppercase;color:' + C.fraco + ';font-weight:700}',
      '.rc-graf{height:250px;width:100%;border-radius:8px;overflow:hidden}',
      '@media(max-width:820px){.rc-graf{height:200px}}',
      '.rc-kv{display:grid;grid-template-columns:1fr auto;gap:3px 8px;font-size:11px;font-variant-numeric:tabular-nums}',
      '.rc-kv i{font-style:normal;color:' + C.fraco + '}',
      '.rc-kv b{font-weight:600;text-align:right}',
      '.rc-livro{width:100%;border-collapse:collapse;font-size:10.5px;font-variant-numeric:tabular-nums}',
      '.rc-livro th{text-align:left;font-size:8px;letter-spacing:.5px;text-transform:uppercase;color:' + C.fraco + ';border-bottom:1px solid ' + C.linha + ';padding:3px 2px;font-weight:700}',
      '.rc-livro td{border-bottom:1px solid #f2f2f4;padding:3px 2px;white-space:nowrap}',
      '.rc-livro td.n,.rc-livro th.n{text-align:right}',
      '.rc-livro tr.principal td{background:#fbfbfc;font-weight:600}',
      '.rc-pos{color:' + C.verde + ';font-weight:700}', '.rc-neg{color:' + C.vermelho + ';font-weight:700}',
      '.rc-pill{display:inline-block;padding:1px 6px;border-radius:99px;font-size:8.5px;font-weight:700;text-transform:uppercase;letter-spacing:.4px}',
      '.rc-pill.alvo{background:#eaf6ef;color:' + C.verde + '}', '.rc-pill.corte{background:#fdecec;color:' + C.vermelho + '}',
      '.rc-pill.aberta{background:#fff4e0;color:#8a6200}', '.rc-pill.encerrada{background:#f0f0f2;color:' + C.fraco + '}',
      '.rc-pill.parcial{background:#eaf0fd;color:#2962ff}',
      '.rc-vivo-linha{font-size:10px;color:' + C.fraco + ';margin:0 0 8px;font-variant-numeric:tabular-nums}',
      '.rc-vivo-linha b{color:' + C.vermelho + ';letter-spacing:.5px}',
      '.rc-tg{display:flex;align-items:center;gap:6px;margin:0 0 8px;font-size:10px;flex-wrap:wrap}',
      '.rc-tg input[type=text]{flex:1;min-width:180px;padding:3px 6px;border:1px solid ' + C.linha + ';border-radius:6px;font-size:10px}',
      '.rc-tg label{display:flex;align-items:center;gap:4px}',
      '.rc-btn-sm{padding:2px 8px;font-size:10px}',
      '.rc-tg-st{color:' + C.azul + ';font-size:10px}',
      '.rc-aviso{font-size:9.5px;color:' + C.fraco + ';line-height:1.45;margin-top:7px}'
    ].join('\n');
    document.head.appendChild(s);
  }

  function montar() {
    estilo();
    var card = document.createElement('div');
    card.id = 'robo-ciclos-card'; card.style.display = 'none';
    card.innerHTML = [
      '<div class="rc-topo">',
      ' <label class="rc-campo"><span>ativo</span><select class="rc-sel" id="rc-ativo"><option value="BTCUSDT">BTC</option><option value="ETHUSDT">ETH</option><option value="ZECUSDT">ZEC</option></select></label>',
      ' <label class="rc-campo"><span>tempo</span><select class="rc-sel" id="rc-tf"><option>1m</option><option>3m</option><option>5m</option><option selected>15m</option><option>1h</option><option>4h</option></select></label>',
      ' <label class="rc-campo"><span>lote</span><select class="rc-sel" id="rc-lote"><option value="0.01">0,01</option><option value="0.03">0,03</option><option value="0.06">0,06</option></select></label>',
      ' <label class="rc-campo"><span>sinal</span><select class="rc-sel" id="rc-sinal"><option value="ciclos">Ciclos (EMA 8×16 + RSI)</option><option value="emasmtf">EMAs MTF (pilha 8/16/55/56/89/98/200)</option><option value="supertrend2">SuperTrend ATR ×2</option><option value="supertrend3">SuperTrend ATR ×3</option><option value="imperial">Imperial (ZEMA+KAMA)</option><option value="confluencia">Confluência (9 votos)</option><option value="quantum">Quantum Tri-TF (Stoch-RSI + CVD)</option><option value="cascata">Cascata EMA 8×16 + tempo maior</option></select></label>',
      ' <label class="rc-campo"><span>limiar MTF</span><select class="rc-sel" id="rc-limiar"><option value="0.5">0,5</option><option value="0.6" selected>0,6</option><option value="0.7">0,7</option></select></label>',
      ' <label class="rc-campo"><span>alvos</span><select class="rc-sel" id="rc-alvos"><option value="atr" selected>ATR 2R (relatório)</option><option value="fibo">Fibo (alvo da perna)</option><option value="medias">Base: meia pilha</option><option value="pilha">Base: pilha inteira</option></select></label>',
      ' <label class="rc-campo"><span>filtro</span><select class="rc-sel" id="rc-filtro"><option value="base">Base a favor</option><option value="livre">Livre</option></select></label>',
      ' <label class="rc-campo"><span>proteção</span><select class="rc-sel" id="rc-hedge"><option value="auto">Stop vira trava</option><option value="nada">Stop normal</option></select></label>',
      ' <label class="rc-campo"><span>alvo trava</span><select class="rc-sel" id="rc-alvotrava"><option value="0.5">0,5R</option><option value="0.75" selected>0,75R</option><option value="1">1R</option></select></label>',
      ' <label class="rc-campo"><span>ritmo</span><select class="rc-sel" id="rc-ms"><option value="500">lento</option><option value="220" selected>normal</option><option value="80">rápido</option></select></label>',
      ' <button type="button" class="rc-btn" id="rc-rodar">Rodar</button>',
      ' <button type="button" class="rc-btn" id="rc-play">▶ testar</button>',
      ' <button type="button" class="rc-btn" id="rc-prox">+1 vela</button>',
      ' <button type="button" class="rc-btn" id="rc-ciclo">+1 ciclo</button>',
      ' <button type="button" class="rc-btn" id="rc-reset">reiniciar</button>',
      ' <button type="button" class="rc-btn" id="rc-vivo">● ao vivo</button>',
      ' <button type="button" class="rc-btn" id="rc-abrir-vivo">abrir ao vivo ›</button>',
      '</div>',
      '<div class="rc-vivo-linha" id="rc-vivo-linha">modo ao vivo desligado</div>',
      '<div class="rc-tg"><label><input type="checkbox" id="rc-tg-on"> alertas Telegram</label><input type="text" id="rc-tg-url" class="rc-tg-url" placeholder="http://127.0.0.1:8799"><button type="button" class="rc-btn rc-btn-sm" id="rc-tg-sync">sync config</button><span id="rc-tg-st" class="rc-tg-st"></span></div>',
      '<div class="rc-grid">',
      ' <div class="rc-bloco"><h4>Operação em papel · vela por vela</h4><div class="rc-graf" id="rc-graf"></div></div>',
      ' <div class="rc-bloco"><h4>Conta do teste</h4><div class="rc-kv" id="rc-estado"></div>',
      '  <h4 style="margin-top:10px">Próximo disparo</h4><div class="rc-kv" id="rc-disparo"></div></div>',
      '</div>',
      '<div class="rc-bloco" style="margin-top:8px"><h4>Livro de ordens</h4><div style="max-height:200px;overflow:auto"><table class="rc-livro" id="rc-livro"></table></div></div>',
      '<div class="rc-aviso" id="rc-aviso">Toque em Rodar para carregar a série real. Depois ▶ testar: o robô entra no cruzamento com RSI, coloca stop de 1,0 ATR, alvo de 2R e as travas da escada em 1/3, 2/3, 3/3, 4/3 e 5/3 de R, mostrando cada ordem no livro e cada giro no gráfico.</div>'
    ].join('');
    document.body.appendChild(card);

    el.card = card;
    el.ativo = card.querySelector('#rc-ativo'); el.tf = card.querySelector('#rc-tf');
    el.lote = card.querySelector('#rc-lote'); el.ms = card.querySelector('#rc-ms');
    el.sinal = card.querySelector('#rc-sinal');
    el.sinal.value = CFG.sinal;
    el.limiar = card.querySelector('#rc-limiar');
    el.limiar.value = String(CFG.limiar);
    el.alvotrava = card.querySelector('#rc-alvotrava');
    el.alvotrava.value = String(CFG.alvoTrava);
    el.alvotrava.addEventListener('change', function () {
      CFG.alvoTrava = Number(el.alvotrava.value);
      var velas = S.velas.slice();
      parar();
      if (velas.length > 80) preparar(velas); else preparar();
    });
    el.alvos = card.querySelector('#rc-alvos');
    el.alvos.value = CFG.alvos;
    el.filtro = card.querySelector('#rc-filtro');
    el.filtro.value = CFG.filtro;
    el.hedge = card.querySelector('#rc-hedge');
    el.hedge.value = CFG.hedge;
    el.hedge.addEventListener('change', function () {
      CFG.hedge = el.hedge.value;
      var velas = S.velas.slice();
      parar();
      if (velas.length > 80) preparar(velas); else preparar();
    });
    el.filtro.addEventListener('change', function () {
      CFG.filtro = el.filtro.value;
      var velas = S.velas.slice();
      parar();
      if (velas.length > 80) preparar(velas); else preparar();
    });
    el.alvos.addEventListener('change', function () {
      CFG.alvos = el.alvos.value;
      var velas = S.velas.slice();
      parar();
      if (velas.length > 80) preparar(velas); else preparar();
    });
    el.limiar.addEventListener('change', function () {
      CFG.limiar = Number(el.limiar.value);
      var velas = S.velas.slice();
      parar();
      if (velas.length > 80) preparar(velas); else preparar();
    });
    el.sinal.addEventListener('change', function () {
      CFG.sinal = el.sinal.value;
      var velas = S.velas.slice();
      parar();
      if (velas.length > 80) preparar(velas); else preparar();
    });
    el.rodar = card.querySelector('#rc-rodar'); el.play = card.querySelector('#rc-play');
    el.prox = card.querySelector('#rc-prox'); el.ciclo = card.querySelector('#rc-ciclo');
    el.reset = card.querySelector('#rc-reset');
    el.vivo = card.querySelector('#rc-vivo');
    el.vivoLinha = card.querySelector('#rc-vivo-linha');
    el.graf = card.querySelector('#rc-graf'); el.estado = card.querySelector('#rc-estado');
    el.disparo = card.querySelector('#rc-disparo'); el.livro = card.querySelector('#rc-livro');
    el.aviso = card.querySelector('#rc-aviso');
    el.tgOn = card.querySelector('#rc-tg-on'); el.tgUrl = card.querySelector('#rc-tg-url'); el.tgSync = card.querySelector('#rc-tg-sync'); el.tgSt = card.querySelector('#rc-tg-st');
    if (el.tgOn) { el.tgOn.checked = !!CFG.telegramAlerts; el.tgOn.addEventListener('change', function () { CFG.telegramAlerts = el.tgOn.checked; }); }
    if (el.tgUrl) { el.tgUrl.value = CFG.telegramBridgeUrl || ''; el.tgUrl.addEventListener('change', function () { CFG.telegramBridgeUrl = el.tgUrl.value.trim(); tgSyncConfig(); }); }
    if (el.tgSync) { el.tgSync.addEventListener('click', function () { CFG.telegramBridgeUrl = (el.tgUrl && el.tgUrl.value.trim()) || CFG.telegramBridgeUrl; tgSyncConfig(); if (el.tgSt) el.tgSt.textContent = 'sync...'; setTimeout(function () { if (el.tgSt) el.tgSt.textContent = ''; }, 1500); }); }
    // API curta para conferir o gráfico de fora (tamanho e redesenho)
    window.AtlasRoboCiclos = { desenhar: desenhar, ajustar: ajustarGrafico };

    el.rodar.addEventListener('click', preparar);
    el.play.addEventListener('click', tocar);
    el.prox.addEventListener('click', function () { avancar(1); });
    el.ciclo.addEventListener('click', function () { avancar(40); });
    el.reset.addEventListener('click', reiniciar);
    el.vivo.addEventListener('click', alternarVivo);
    var bv = card.querySelector('#rc-abrir-vivo');
    if (bv) bv.addEventListener('click', function () { var b = document.querySelector('.vx-aba[data-aba="robo-vivo-card"]'); if (b) b.click(); });
    el.ms.addEventListener('change', function () { S.ms = Number(el.ms.value); if (S.timer) { parar(); tocar(); } });
    el.ativo.addEventListener('change', function () { CFG.ativo = el.ativo.value; preparar(); });
    el.tf.addEventListener('change', function () { CFG.tf = el.tf.value; preparar(); });
    el.lote.addEventListener('change', function () { CFG.lote = Number(el.lote.value); });
  }

  function iniciar() { if (!document.getElementById('robo-ciclos-card')) montar(); try { tgSyncConfig(); } catch (e) {} }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else setTimeout(iniciar, 60);

  // pintar/desenhar expostos para quem conduz o teste por fora (painel da
  // escada), que avanca as velas em silencio e repinta uma vez no fim
  window.RoboCiclos = { preparar: preparar, passo: passo, estado: S, config: CFG, pintar: pintarTeste, desenhar: desenhar,
    direcao: function () { return S.dir; }, definirSinal: function (s) { CFG.sinal = s; }, construirDirecao: construirDirecao,
    diagnostico: function (janela) { return diagnostico(S.teste, janela); },
    mtf: mtf, contra: contra, carteiras: carteiras, custoCiclo: custoCiclo };
})();
