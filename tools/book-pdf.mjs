// Gera o PDF do livro de ordens do robô de papel.
//
// Roda o MESMO motor da aba Ciclos (atlas-ui/robo-ciclos.js) fora do navegador,
// com um DOM falso só para o módulo carregar sem montar a interface, e escreve
// um PDF com o resumo do período, todas as operações e o resumo por motivo.
//
// Uso: node tools/book-pdf.mjs [saida.pdf]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SAIDA = resolve(RAIZ, process.argv[2] || 'relatorios/vectra-livro-15m-BTC.pdf');

// ── janela medida: a que reproduz o painel (90 ciclos, 43,3%, +138,27) ──
const JANELA = Number(process.env.JANELA || 3600);
const CFG = { ativo: 'BTCUSDT', tf: '15m', alvos: 'atr', filtro: 'livre', hedge: 'nada', sinal: 'ciclos', lote: 0.01 };

/* ── DOM falso: o motor só precisa que os elementos existam ───────────── */
function noFalso() {
  const alvo = function () {};
  return new Proxy(alvo, {
    get(_, p) {
      if (p === 'style') return new Proxy({}, { get: () => '', set: () => true });
      if (p === 'classList') return { add() {}, remove() {}, toggle() {}, contains: () => false };
      if (p === 'dataset') return {};
      if (p === Symbol.toPrimitive) return () => '';
      if (p === 'value') return '';
      if (p === 'textContent' || p === 'innerHTML') return '';
      return alvo.proxy || (alvo.proxy = noFalso());
    },
    set() { return true; },
    apply() { return alvo.proxy || (alvo.proxy = noFalso()); }
  });
}
const documentoFalso = {
  // 'complete' faz o motor montar o cartão no DOM falso; sem isso ele não
  // preenche `el`, e o preparar() da série escreve em el.rodar
  readyState: 'complete',
  addEventListener() {},
  // o motor sai cedo se o cartão já existir: aqui ele nunca existe
  getElementById: (id) => (id === 'robo-ciclos-card' ? null : noFalso()),
  querySelector: () => noFalso(),
  querySelectorAll: () => [],
  createElement: () => noFalso(),
  head: { appendChild() {} },
  body: { appendChild() {} }
};
const janelaFalsa = {
  document: documentoFalso,
  setTimeout, setInterval, clearInterval, clearTimeout,
  fetch: (...a) => fetch(...a)
};

/* ── velas: mesma ponte que o painel usa ──────────────────────────────── */
async function velas(tf, alvo) {
  const r = await fetch(`https://vectra-velas.onrender.com/pacote?sym=BTCUSDT&tf=${tf}&alvo=${alvo}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('ponte respondeu ' + r.status);
  const d = await r.json();
  return (d.velas || []).map(c => Array.isArray(c)
    ? { time: Number(c[0]), open: +c[1], close: +c[2], high: +c[3], low: +c[4] }
    : { time: Number(c.time), open: +c.open, close: +c.close, high: +c.high, low: +c.low });
}

/* ── motor ────────────────────────────────────────────────────────────── */
async function rodarMotor(v) {
  const src = await readFile(resolve(RAIZ, 'atlas-ui/robo-ciclos.js'), 'utf8');
  // o módulo é um IIFE que publica window.RoboCiclos; damos-lhe o DOM falso
  new Function('window', 'document', 'localStorage', 'LightweightCharts', 'fetch', src)(
    janelaFalsa, documentoFalso, undefined, undefined, (...a) => fetch(...a));
  const R = janelaFalsa.RoboCiclos;
  if (!R) throw new Error('RoboCiclos não carregou');
  // o módulo monta a interface num setTimeout(60) — espera ele terminar
  await new Promise(r => setTimeout(r, 150));
  Object.assign(R.config, CFG);
  await R.preparar(v);
  const n = R.estado.velas.length;
  for (let i = 0; i < n; i++) R.passo(true);
  return { R, ciclos: R.estado.teste.ciclos, velas: R.estado.velas };
}

// mesmo custo do motor: 0,04% do nocional + 1 tick, por fill
function custoCiclo(q, lote) {
  const t = q.tamanho || lote;
  const fills = 2 * (1 + (q.reentradas || 0)) + 2 * ((q.lista || []).length) + (q.motivo === 'trava de proteção' ? 2 : 0);
  const precoMedio = (q.entrada + q.precoSaida) / 2;
  return fills * (0.0004 * precoMedio * t + 0.01 * t);
}

/* ── PDF mínimo: A4, Helvetica, tabela em páginas ─────────────────────── */
const L = 595, A = 842, M = 36;
class Pdf {
  constructor() { this.paginas = []; this.ops = []; this.nova(); }
  nova() { this.ops = []; this.paginas.push(this.ops); this.y = A - M; }
  garante(h) { if (this.y - h < M) this.nova(); }
  texto(x, y, t, { size = 9, bold = false, cor = [0.12, 0.13, 0.15], dir = 'left' } = {}) {
    const s = String(t ?? '');
    const w = s.length * size * 0.52;
    const px = dir === 'right' ? x - w : dir === 'center' ? x - w / 2 : x;
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${cor[0]} ${cor[1]} ${cor[2]} rg ${px.toFixed(2)} ${y.toFixed(2)} Td (${esc(s)}) Tj ET`);
  }
  linha(x1, y1, x2, y2, cor = 0.88, w = 0.5) {
    this.ops.push(`${cor} ${cor} ${cor} RG ${w} w ${x1} ${y1.toFixed(2)} m ${x2} ${y2.toFixed(2)} l S`);
  }
  retangulo(x, y, w, h, cor) {
    this.ops.push(`${cor[0]} ${cor[1]} ${cor[2]} rg ${x} ${y.toFixed(2)} ${w} ${h} re f`);
  }
  rodape(n, total) {
    this.texto(M, 22, `VECTRA · livro do robô em papel · página ${n} de ${total}`, { size: 7.5, cor: [0.55, 0.57, 0.6] });
    this.texto(L - M, 22, new Date().toLocaleString('pt-BR'), { size: 7.5, cor: [0.55, 0.57, 0.6], dir: 'right' });
  }
  bytes() {
    const objs = [];
    const paginas = this.paginas;
    const idCatalogo = 1, idPaginas = 2, idF1 = 3, idF2 = 4;
    let proximo = 5;
    const idsPagina = [], idsConteudo = [];
    for (let i = 0; i < paginas.length; i++) { idsPagina.push(proximo++); idsConteudo.push(proximo++); }
    objs[idCatalogo] = `<< /Type /Catalog /Pages ${idPaginas} 0 R >>`;
    objs[idPaginas] = `<< /Type /Pages /Kids [${idsPagina.map(i => i + ' 0 R').join(' ')}] /Count ${paginas.length} >>`;
    objs[idF1] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
    objs[idF2] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`;
    paginas.forEach((ops, i) => {
      this.paginas[i] = ops; // já é a referência usada
    });
    paginas.forEach((ops, i) => {
      const conteudo = ops.join('\n');
      objs[idsConteudo[i]] = `<< /Length ${Buffer.byteLength(conteudo, 'latin1')} >>\nstream\n${conteudo}\nendstream`;
      objs[idsPagina[i]] = `<< /Type /Page /Parent ${idPaginas} 0 R /MediaBox [0 0 ${L} ${A}] ` +
        `/Resources << /Font << /F1 ${idF1} 0 R /F2 ${idF2} 0 R >> >> /Contents ${idsConteudo[i]} 0 R >>`;
    });
    let saida = '%PDF-1.4\n';
    const offsets = [];
    for (let i = 1; i < objs.length; i++) {
      offsets[i] = Buffer.byteLength(saida, 'latin1');
      saida += `${i} 0 obj\n${objs[i]}\nendobj\n`;
    }
    const inicioXref = Buffer.byteLength(saida, 'latin1');
    saida += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < objs.length; i++) saida += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    saida += `trailer\n<< /Size ${objs.length} /Root ${idCatalogo} 0 R >>\nstartxref\n${inicioXref}\n%%EOF\n`;
    return Buffer.from(saida, 'latin1');
  }
}
// WinAnsi não tem −, → nem ≥: troca por equivalentes antes de escrever,
// senão o glifo sai como caractere de controle
const TROCAS = { '\u2212': '-', '\u2192': '>', '\u2265': '>=', '\u2264': '<=', '\u00b7': '\u00b7' };
function esc(s) {
  return String(s)
    .replace(/[^\x00-\xFF]/g, ch => TROCAS[ch] || '?')
    .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
const brl = v => (v >= 0 ? '+' : '-') + Math.abs(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v, c = 2) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: c, maximumFractionDigits: c });
const dataHora = t => {
  const d = new Date(t * 1000);
  return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + ' ' +
    ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
};

/* ── montagem do relatório ────────────────────────────────────────────── */
const todas = await velas(CFG.tf, 4000);
const v = todas.slice(Math.max(0, todas.length - JANELA));
const { ciclos, velas: serie } = await rodarMotor(v);

const custos = ciclos.map(q => custoCiclo(q, CFG.lote));
const custoTotal = custos.reduce((s, x) => s + x, 0);
const bruto = ciclos.reduce((s, q) => s + q.total, 0);
const ganhos = ciclos.filter(q => q.total > 0);
const perdas = ciclos.filter(q => q.total <= 0);
const acerto = ciclos.length ? ganhos.length / ciclos.length * 100 : 0;
const somaG = ganhos.reduce((s, q) => s + q.total, 0);
const somaP = perdas.reduce((s, q) => s + q.total, 0);
let pico = 0, acum = 0, queda = 0;
ciclos.forEach(q => { acum += q.total; if (acum > pico) pico = acum; queda = Math.max(queda, pico - acum); });
const rearmes = ciclos.reduce((s, q) => s + (q.reentradas || 0), 0);
const travas = ciclos.reduce((s, q) => s + (q.lista || []).length, 0);
const porMotivo = {};
ciclos.forEach(q => {
  const m = (porMotivo[q.motivo] = porMotivo[q.motivo] || { n: 0, total: 0 });
  m.n++; m.total += q.total;
});

const pdf = new Pdf();
const W = L - M * 2;

// cabeçalho
pdf.texto(M, A - M - 6, 'VECTRA · LIVRO DO ROBÔ EM PAPEL', { size: 16, bold: true, cor: [0.78, 0.63, 0.0] });
pdf.texto(M, A - M - 26, `${CFG.ativo.replace('USDT', '/USDT')} · ${CFG.tf} · alvo ${CFG.alvos.toUpperCase()} · filtro ${CFG.filtro === 'base' ? 'base a favor' : 'livre'} · proteção ${CFG.hedge === 'auto' ? 'stop vira trava' : 'stop normal'} · sinal ${CFG.sinal}`, { size: 8.5, cor: [0.35, 0.37, 0.4] });
const dias = serie.length * 15 / 60 / 24;
pdf.texto(M, A - M - 40, `período ${dataHora(serie[0].time)} a ${dataHora(serie[serie.length - 1].time)} · ${serie.length} velas · ${num(dias, 1)} dias · fechamento ${num(serie[serie.length - 1].close)}`, { size: 8.5, cor: [0.35, 0.37, 0.4] });
pdf.linha(M, A - M - 50, L - M, A - M - 50, 0.8, 0.8);

// resumo em cartões
let y = A - M - 74;
const cartoes = [
  ['ciclos', String(ciclos.length)],
  ['acerto', num(acerto, 1) + '%'],
  ['acumulado', brl(bruto)],
  ['custos', '-' + num(custoTotal)],
  ['líquido', brl(bruto - custoTotal)],
  ['queda máx.', '-' + num(queda)]
];
const cw = W / cartoes.length;
cartoes.forEach(([rot, val], i) => {
  pdf.retangulo(M + i * cw, y - 34, cw - 6, 34, [0.965, 0.968, 0.973]);
  pdf.texto(M + i * cw + 8, y - 12, rot.toUpperCase(), { size: 6.5, cor: [0.45, 0.47, 0.5] });
  pdf.texto(M + i * cw + 8, y - 27, val, { size: 12, bold: true });
});
y -= 52;

// distribuição
const linhas2 = [
  ['ganhos / perdas', `${ganhos.length} / ${perdas.length}`],
  ['soma dos ganhos', brl(somaG)],
  ['soma das perdas', brl(somaP)],
  ['travas abertas na escada', String(travas)],
  ['rearmes (até 4 por ciclo)', String(rearmes)],
  ['maior ganho / maior perda', brl(Math.max(...ciclos.map(q => q.total))) + ' / ' + brl(Math.min(...ciclos.map(q => q.total)))]
];
pdf.texto(M, y, 'DISTRIBUIÇÃO', { size: 7.5, bold: true, cor: [0.45, 0.47, 0.5] });
y -= 12;
linhas2.forEach(([k, val], i) => {
  const col = i % 2, linha = Math.floor(i / 2);
  const x = M + col * (W / 2);
  pdf.texto(x, y - linha * 12, k, { size: 8, cor: [0.35, 0.37, 0.4] });
  pdf.texto(x + W / 2 - 12, y - linha * 12, val, { size: 8, bold: true, dir: 'right' });
});
y -= Math.ceil(linhas2.length / 2) * 12 + 14;

// tabela de operações
const cols = [
  { t: '#', w: 20, dir: 'left' },
  { t: 'entrada', w: 74, dir: 'left' },
  { t: 'lado', w: 30, dir: 'left' },
  { t: 'entrada US$', w: 56, dir: 'right' },
  { t: 'saída US$', w: 56, dir: 'right' },
  { t: 'motivo', w: 70, dir: 'left' },
  { t: 'R', w: 30, dir: 'right' },
  { t: 'resultado', w: 46, dir: 'right' },
  { t: 'acum.', w: 50, dir: 'right' },
  { t: 'trv', w: 22, dir: 'right' },
  { t: 'rearm', w: 30, dir: 'right' }
];
const xCols = [];
let acc = M;
cols.forEach(c => { xCols.push(c.dir === 'right' ? acc + c.w : acc); acc += c.w; });

function cabecalhoTabela() {
  pdf.garante(46);
  pdf.texto(M, pdf.y, 'TODAS AS OPERAÇÕES', { size: 7.5, bold: true, cor: [0.45, 0.47, 0.5] });
  pdf.y -= 14;
  cols.forEach((c, i) => pdf.texto(xCols[i], pdf.y, c.t.toUpperCase(), { size: 6.5, bold: true, cor: [0.45, 0.47, 0.5], dir: c.dir }));
  pdf.linha(M, pdf.y - 4, L - M, pdf.y - 4, 0.7, 0.6);
  pdf.y -= 14;
}
cabecalhoTabela();

let corrido = 0;
ciclos.forEach((q, k) => {
  if (pdf.y < M + 30) { pdf.nova(); cabecalhoTabela(); }
  corrido += q.total;
  const tEntrada = serie[q.i] ? serie[q.i].time : serie[serie.length - 1].time;
  const vals = [
    String(k + 1), dataHora(tEntrada), q.lado === 1 ? 'compra' : 'venda',
    num(q.entrada), num(q.precoSaida), q.motivo,
    num(q.r, 2), brl(q.total), brl(corrido),
    String((q.lista || []).length), String(q.reentradas || 0)
  ];
  if (k % 2 === 1) pdf.retangulo(M - 4, pdf.y - 4, W + 8, 13, [0.972, 0.975, 0.98]);
  vals.forEach((val, i) => pdf.texto(xCols[i], pdf.y, val, {
    size: 7.8, dir: cols[i].dir,
    cor: i === 7 ? (q.total >= 0 ? [0.12, 0.48, 0.3] : [0.78, 0.16, 0.18]) : [0.12, 0.13, 0.15]
  }));
  pdf.y -= 13;
});
pdf.linha(M, pdf.y + 2, L - M, pdf.y + 2, 0.7, 0.6);

// resumo por motivo
pdf.garante(90);
pdf.y -= 18;
pdf.texto(M, pdf.y, 'POR QUE CADA OPERAÇÃO FECHOU', { size: 7.5, bold: true, cor: [0.45, 0.47, 0.5] });
pdf.y -= 14;
['motivo', 'operações', 'resultado', '% do total'].forEach((t, i) => {
  pdf.texto(i === 0 ? M : L - M - (3 - i) * 90, pdf.y, t.toUpperCase(), { size: 6.5, bold: true, cor: [0.45, 0.47, 0.5], dir: i === 0 ? 'left' : 'right' });
});
pdf.y -= 12;
Object.entries(porMotivo).sort((a, b) => b[1].total - a[1].total).forEach(([m, d]) => {
  pdf.texto(M, pdf.y, m, { size: 8 });
  pdf.texto(L - M - 180, pdf.y, String(d.n), { size: 8, dir: 'right' });
  pdf.texto(L - M - 90, pdf.y, brl(d.total), { size: 8, dir: 'right', bold: true, cor: d.total >= 0 ? [0.12, 0.48, 0.3] : [0.78, 0.16, 0.18] });
  pdf.texto(L - M, pdf.y, num(d.total / bruto * 100, 1) + '%', { size: 8, dir: 'right' });
  pdf.y -= 12;
});

// nota
pdf.garante(60);
pdf.y -= 6;
pdf.texto(M, pdf.y, `Custo aplicado: 0,04% do nocional + 1 tick por fill (${num(custoTotal)} no período). ` +
  'Resultado do ciclo inclui principal, escada de travas e a contra-ordem de proteção.', { size: 7, cor: [0.45, 0.47, 0.5] });
pdf.texto(M, pdf.y - 10, 'Execução em papel: entrada no fechamento da vela, stop/alvo no preço da ordem, sem gap nem slippage além de 1 tick.', { size: 7, cor: [0.45, 0.47, 0.5] });

// rodapés
pdf.paginas.forEach((_, i) => { pdf.ops = pdf.paginas[i]; pdf.rodape(i + 1, pdf.paginas.length); });

await mkdir(dirname(SAIDA), { recursive: true });
const bytes = pdf.bytes();
await writeFile(SAIDA, bytes);
console.log(JSON.stringify({
  arquivo: SAIDA, paginas: pdf.paginas.length, bytes: bytes.length,
  ciclos: ciclos.length, acerto: +acerto.toFixed(1), acumulado: +bruto.toFixed(2),
  custos: +custoTotal.toFixed(2), liquido: +(bruto - custoTotal).toFixed(2), queda: +queda.toFixed(2)
}, null, 1));
