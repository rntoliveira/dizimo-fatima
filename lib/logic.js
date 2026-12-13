// Regras de negócio puras (sem DOM): fáceis de testar.
export const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez', '13º'];

export const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).slice(0, 8);

// Limites iguais aos do apps-script/Code.gs: o que o app aceita, o envio também aceita.
export const LIM = { nome: 120, recebidoPor: 80, pagador: 120, obs: 200, lancs: 500, cents: 100000000 };

/** "1.234,56" | "100" | "100,5" | "100.50" -> centavos inteiros (ou null se inválido).
 *  Ponto seguido de 3 números é milhar; seguido de 1 ou 2 no fim é decimal. */
export function parseMoney(str) {
  if (typeof str === 'number') return Number.isFinite(str) ? Math.round(str * 100) : null;
  let s = String(str ?? '').trim().replace(/^R\$\s*/i, '');
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, '');
  s = s.replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100);
}

export const money = (cents) =>
  'R$ ' + (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Divide um total em n parcelas; a diferença de centavos vai para a última. */
export function splitCents(total, n) {
  if (!Number.isInteger(total) || total < 0 || !Number.isInteger(n) || n < 1) return [];
  const base = Math.floor(total / n);
  const out = Array(n).fill(base);
  out[n - 1] += total - base * n;
  return out;
}

/** Ordena meses de referência: Jan..Dez e depois 13º. */
export const sortMeses = (meses) => [...meses].sort((a, b) => MESES.indexOf(a) - MESES.indexOf(b));

export function totals(lancs) {
  let dinheiro = 0, pix = 0;
  for (const l of lancs) (l.forma === 'Pix' ? (pix += l.cents) : (dinheiro += l.cents));
  return { dinheiro, pix, total: dinheiro + pix, n: new Set(lancs.map((l, i) => l.pagId ?? i)).size }; // n = pagamentos
}

/** Como mostrar quem foi lançado sem código (ficha nova) ou só com o código. */
export const exibe = (l) => ({ codigo: l.codigo || 'S/C', nome: l.nome || '(nome não informado)' });

/** Minúsculas, sem acento e sem espaço sobrando: "José  Lima" e "jose lima" são a mesma busca. */
export const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Confere quem foi escrito à mão: nome, código ou os dois; só com o código, pede observação. Retorna erro ou ''. */
export function validateAvulso(nome, codigo, obs) {
  if (!nome && !codigo) return 'Escreva o nome ou o código da pessoa.';
  if (nome && (nome.length < 3 || nome.length > LIM.nome)) return `O nome precisa ter de 3 a ${LIM.nome} letras.`;
  if (codigo && !/^[0-9A-Za-z/.\- ]{1,20}$/.test(codigo)) return 'O código pode ter só letras, números, barra, ponto e hífen (ex.: 03/404).';
  if (!nome && obs.trim().length < 3) return 'Sem o nome, escreva uma observação que ajude a secretaria a identificar a pessoa.';
  return '';
}

/** Junta as parcelas de cada pagamento: uma entrada por valor realmente recebido. */
export function groupPagamentos(lancs) {
  const g = new Map();
  for (const l of lancs) {
    if (!g.has(l.pagId)) g.set(l.pagId, { pagId: l.pagId, codigo: l.codigo, nome: l.nome, forma: l.forma, pagador: l.pagador || '', obs: l.obs || '', conferir: !!l.conferir, cents: 0, itens: [] });
    const p = g.get(l.pagId);
    p.cents += l.cents; p.itens.push({ mes: l.mes, ano: l.ano, cents: l.cents });
  }
  return [...g.values()];
}

/** Meses cobertos: "Dez/2026" | "Out, Nov, Dez/2026 (3 × R$ 100,00)" | "Dez/2026 R$ 100,00 + 13º/2026 R$ 300,00". */
export function refText(itens) {
  const a = itens[0];
  if (itens.length === 1) return `${a.mes}/${a.ano}`;
  if (itens.every((i) => i.cents === a.cents && i.ano === a.ano)) return `${itens.map((i) => i.mes).join(', ')}/${a.ano} (${itens.length} × ${money(a.cents)})`;
  return itens.map((i) => `${i.mes}/${i.ano} ${money(i.cents)}`).join(' + ');
}

/** Procura lançamentos que já cobrem o mesmo dizimista/mês/ano: em qualquer missa do aparelho e no
 *  registro das missas já apagadas (historico). Compara também pelo código, caso a pessoa tenha sido recadastrada. */
export function findDuplicates(missas, dizId, ano, meses, ignoreMissaId, codigo = '', historico = [], nome = '') {
  const found = [];
  const cod = codigo.trim().toLowerCase();
  const nm = semAcento(nome); // sem código dos dois lados, só o nome pode indicar repetição
  const mesmaPessoa = (l) => l.dizimistaId === dizId || (cod ? String(l.codigo || '').trim().toLowerCase() === cod : !!nm && !l.codigo && semAcento(l.nome) === nm);
  for (const l of historico) if (mesmaPessoa(l) && l.ano === ano && meses.includes(l.mes)) found.push({ mes: l.mes, ano, data: l.data, missaId: null, mesma: false });
  for (const m of missas) {
    for (const l of m.lancs) {
      if (mesmaPessoa(l) && l.ano === ano && meses.includes(l.mes)) {
        found.push({ mes: l.mes, ano, data: m.data, missaId: m.id, mesma: m.id === ignoreMissaId });
      }
    }
  }
  return found;
}

export const isoToBr = (iso) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('/') : iso || '');
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Valida o cadastro de um dizimista. Retorna mensagem de erro ou ''. */
export function validateDizimista(d, existentes, idAtual) {
  if (!d.nome || d.nome.trim().length < 3) return 'Informe o nome completo.';
  if (d.nome.trim().length > LIM.nome) return `O nome pode ter no máximo ${LIM.nome} letras.`;
  if (!d.codigo || !/^[0-9A-Za-z/.\- ]{1,20}$/.test(d.codigo.trim())) return 'Informe o código (ex.: 03/404).';
  if (existentes.some((x) => x.id !== idAtual && x.codigo.trim().toLowerCase() === d.codigo.trim().toLowerCase()))
    return 'Já existe um dizimista com esse código.';
  return '';
}

/** Código de acesso como o envio espera. Aceita também o texto do ACCESS_CODES colado inteiro: {"CODIGO":"Nome"}. */
export function cleanCode(str) {
  const s = String(str ?? '').trim();
  if (s.startsWith('{')) {
    try { const ks = Object.keys(JSON.parse(s)); if (ks.length === 1) return ks[0].trim(); } catch { /* não é JSON: usa como está */ }
  }
  return s.replace(/^["']+|["']+$/g, '');
}

/** Confere a missa antes de finalizar (depois não dá mais para editar). Retorna mensagem de erro ou ''. */
export function validateMissa(m) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(m.data) || !/^\d{2}:\d{2}$/.test(m.horario) || !String(m.recebidoPor || '').trim())
    return 'Preencha data, horário e quem recebeu.';
  if (m.recebidoPor.length > LIM.recebidoPor) return `"Recebido por" pode ter no máximo ${LIM.recebidoPor} letras.`;
  if (!m.lancs.length && !m.vazia) return 'A missa não tem lançamentos.'; // vazia: a pessoa confirmou que não houve contribuição
  if (m.lancs.length > LIM.lancs) return `A missa passou do limite de ${LIM.lancs} lançamentos.`;
  for (const l of m.lancs) {
    const quem = `${l.nome} (${l.mes}/${l.ano})`.slice(0, 140);
    if (!Number.isInteger(l.cents) || l.cents < 1 || l.cents > LIM.cents) return `Valor inválido em ${quem}. Exclua e lance de novo.`;
    if (l.nome.length > LIM.nome || (l.pagador || '').length > LIM.pagador || (l.obs || '').length > LIM.obs)
      return `Texto longo demais em ${quem}. Exclua e lance de novo.`;
  }
  return '';
}

/** Importa linhas "codigo;nome;fone" (ou separadas por tab/vírgula). */
export function parseImport(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split(/[;\t]/).map((p) => p.trim());
    if (parts.length < 2) continue;
    if (/^c[óo]digo$/i.test(parts[0])) continue; // cabeçalho
    out.push({ codigo: parts[0], nome: parts[1], fone: parts[2] || '' });
  }
  return out;
}

/** Junta a lista da secretaria ([[codigo, nome]]) com a do aparelho, pelo código.
 *  A secretaria manda no nome; telefone e cadastros feitos à mão ficam; sai quem veio da lista e não está mais nela. */
export function mergeLista(atuais, lista) {
  if (!Array.isArray(lista) || !lista.length) return null;
  const chave = (c) => c.trim().toLowerCase(), nova = new Map();
  for (const x of lista) {
    if (!Array.isArray(x) || typeof x[0] !== 'string' || typeof x[1] !== 'string') return null;
    const d = { codigo: x[0].trim(), nome: x[1].trim() };
    if (validateDizimista(d, [], '') || nova.has(chave(d.codigo))) return null;
    nova.set(chave(d.codigo), d);
  }
  const r = { dizimistas: [], novos: 0, mudaram: 0, sairam: [] };
  for (const d of atuais) {
    const n = nova.get(chave(d.codigo));
    if (n) { nova.delete(chave(d.codigo)); if (n.nome !== d.nome) r.mudaram++; r.dizimistas.push({ ...d, nome: n.nome, lista: true }); }
    else if (d.lista) r.sairam.push(d.nome);
    else r.dizimistas.push(d);
  }
  for (const n of nova.values()) { r.novos++; r.dizimistas.push({ id: uid(), ...n, fone: '', lista: true }); }
  return r;
}

/** Monta as estruturas do relatório de uma missa. */
export function buildReport(missa) {
  // quem foi escrito à mão é separado também pelo nome: duas fichas novas sem código não viram uma pessoa só
  const lancs = missa.lancs.map((l, i) => ({ n: i + 1, ...l, ...exibe(l), chave: l.conferir ? `c|${semAcento(l.codigo)}|${semAcento(l.nome)}` : `l|${l.codigo}` }));
  const tot = totals(lancs);
  const anos = [...new Set(lancs.map((l) => l.ano))].sort();
  // uma grade por ano de referência, só com quem tem lançamento naquele ano
  const grades = anos.map((ano) => {
    const people = new Map();
    for (const l of lancs) if (l.ano === ano && !people.has(l.chave)) people.set(l.chave, { chave: l.chave, codigo: l.codigo, nome: l.nome });
    const pessoas = [...people.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    return { ano, pessoas };
  });
  return { missa, lancs, pagamentos: groupPagamentos(lancs), tot, grades };
}

export const fileNameFor = (missa) => `Dizimo missa ${missa.data} ${String(missa.horario).replace(':', 'h')}.xlsx`;

/** Confere um arquivo de backup. Devolve { dizimistas, missas, historico } ou null se algo estiver fora do formato. */
export function parseBackup(text) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  const str = (v, max = 300) => typeof v === 'string' && v.length <= max;
  const id = (v) => typeof v === 'string' && /^[\w-]{1,40}$/.test(v);
  const mesAno = (l) => MESES.includes(l.mes) && Number.isInteger(l.ano);
  const data = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const lanc = (l) => l && /^P\d{3,6}$/.test(l.pagId) && id(l.dizimistaId) && str(l.codigo) && str(l.nome) && mesAno(l) && Number.isInteger(l.cents)
    && (l.forma === 'Dinheiro' || l.forma === 'Pix') && str(l.pagador ?? '') && str(l.obs ?? '');
  const missa = (m) => m && id(m.id) && ['aberta', 'pendente', 'enviada'].includes(m.status) && str(m.recebidoPor) && Array.isArray(m.lancs) && m.lancs.every(lanc)
    && (m.status === 'aberta' ? str(m.data) && str(m.horario) : data(m.data) && /^\d{2}:\d{2}$/.test(m.horario));
  if (!j || j.app !== 'dizimo' || !Array.isArray(j.dizimistas) || !Array.isArray(j.missas)) return null;
  const historico = j.historico ?? [];
  if (!j.dizimistas.every((d) => d && id(d.id) && str(d.nome) && str(d.codigo) && str(d.fone ?? ''))) return null;
  if (!j.missas.every(missa) || j.missas.filter((m) => m.status === 'aberta').length > 1) return null;
  if (!Array.isArray(historico) || !historico.every((l) => l && id(l.dizimistaId) && str(l.codigo) && mesAno(l) && data(l.data))) return null;
  return { dizimistas: j.dizimistas, missas: j.missas, historico };
}

/** Telefone só com números, com DDD: "(65) 99999-0001" -> "65999990001". Devolve '' se inválido. */
export function normFone(str) {
  const d = String(str ?? '').replace(/\D/g, '').replace(/^0+/, '');
  return d.length >= 10 && d.length <= 13 ? d : '';
}
