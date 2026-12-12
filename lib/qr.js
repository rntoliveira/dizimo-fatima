// Gerador de QR code sem dependências: texto em bytes, correção de erro M, versões 1 a 10 (até 213 bytes).
const ECC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];          // bytes de correção por bloco
const BLOCOS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346]; // bytes no símbolo
const ALINH = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z; };
function divisor(grau) {
  const r = Array(grau).fill(0); r[grau - 1] = 1; let raiz = 1;
  for (let i = 0; i < grau; i++) { for (let j = 0; j < grau; j++) { r[j] = mul(r[j], raiz); if (j + 1 < grau) r[j] ^= r[j + 1]; } raiz = mul(raiz, 2); }
  return r;
}
function resto(dados, div) {
  const r = div.map(() => 0);
  for (const b of dados) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= mul(c, f); }); }
  return r;
}
const MASCARAS = [(x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2,
  (x, y) => ((x * y) % 2) + ((x * y) % 3), (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2];

function penalidade(m) {
  const n = m.length; let p = 0, escuros = 0;
  const linha = (get) => {
    let run = 0, cor = null, s = '';
    for (let i = 0; i < n; i++) { const c = get(i); s += c ? 1 : 0; if (c === cor) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else { cor = c; run = 1; } }
    for (let i = 0; i + 11 <= n; i++) { const t = s.slice(i, i + 11); if (t === '10111010000' || t === '00001011101') p += 40; }
  };
  for (let a = 0; a < n; a++) { linha((i) => m[a][i]); linha((i) => m[i][a]); }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (m[y][x]) escuros++;
    if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) p += 3;
  }
  return p + Math.floor(Math.abs((escuros * 100) / (n * n) - 50) / 5) * 10;
}

/** Devolve a matriz do QR (true = escuro), sem a margem branca. */
export function qrMatrix(texto) {
  const bytes = [...new TextEncoder().encode(texto)];
  const v = TOTAL.findIndex((t, i) => t - ECC[i] * BLOCOS[i] >= bytes.length + (i < 9 ? 2 : 3)) + 1;
  if (!v) throw new Error('Texto longo demais para o QR');
  const nb = BLOCOS[v - 1], ne = ECC[v - 1], total = TOTAL[v - 1], cap = total - nb * ne;

  // dados -> bits -> bytes
  const bits = []; const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, cap * 8 - bits.length)); put(0, (8 - (bits.length % 8)) % 8);
  const dados = []; for (let i = 0; i < bits.length; i += 8) dados.push(bits.slice(i, i + 8).reduce((a, b) => a * 2 + b, 0));
  for (let p = 0xec; dados.length < cap; p ^= 0xec ^ 0x11) dados.push(p);

  // blocos com correção de erro, intercalados
  const div = divisor(ne), curto = Math.floor(total / nb) - ne, curtos = nb - (total % nb), blocos = [];
  for (let i = 0, k = 0; i < nb; i++) { const d = dados.slice(k, k += curto + (i < curtos ? 0 : 1)); blocos.push({ d, e: resto(d, div) }); }
  const fluxo = [];
  for (let i = 0; i <= curto; i++) for (const b of blocos) if (i < b.d.length) fluxo.push(b.d[i]);
  for (let i = 0; i < ne; i++) for (const b of blocos) fluxo.push(b.e[i]);

  // desenho fixo
  const n = v * 4 + 17, m = Array.from({ length: n }, () => Array(n).fill(false)), fixo = Array.from({ length: n }, () => Array(n).fill(false));
  const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < n && y < n) { m[y][x] = !!c; fixo[y][x] = true; } };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); }
  const al = ALINH[v - 1], u = al.length - 1;
  al.forEach((cx, i) => al.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === u) || (i === u && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  if (v >= 7) {
    let r = v; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    const b = (v << 12) | r; for (let i = 0; i < 18; i++) { const c = (b >>> i) & 1, p = n - 11 + (i % 3), q = Math.floor(i / 3); set(p, q, c); set(q, p, c); }
  }
  const formato = (masc) => { // nível M = 00
    let r = masc; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    const b = ((masc << 10) | r) ^ 0x5412, bit = (i) => (b >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, 1);
  };
  formato(0);

  // dados em zigue-zague
  let k = 0;
  for (let dir = n - 1; dir >= 1; dir -= 2) {
    if (dir === 6) dir = 5;
    for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
      const x = dir - j, y = ((dir + 1) & 2) === 0 ? n - 1 - vert : vert;
      if (!fixo[y][x] && k < fluxo.length * 8) { m[y][x] = !!((fluxo[k >>> 3] >>> (7 - (k & 7))) & 1); k++; }
    }
  }
  const aplica = (masc) => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixo[y][x] && MASCARAS[masc](x, y) === 0) m[y][x] = !m[y][x]; };
  let melhor = 0, menor = Infinity;
  for (let i = 0; i < 8; i++) { aplica(i); formato(i); const p = penalidade(m); if (p < menor) { menor = p; melhor = i; } aplica(i); }
  aplica(melhor); formato(melhor);
  return m;
}

/** QR em SVG, com a margem branca exigida. */
export function qrSvg(texto, rotulo) {
  const m = qrMatrix(texto), n = m.length + 8; let d = '';
  m.forEach((l, y) => l.forEach((c, x) => { if (c) d += `M${x + 4} ${y + 4}h1v1h-1z`; }));
  return `<svg class="qr" role="img" aria-label="${rotulo}" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
