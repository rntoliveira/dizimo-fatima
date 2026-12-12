import { MESES, uid, parseMoney, money, splitCents, sortMeses, totals, findDuplicates, parseBackup, isoToBr, todayIso, validateDizimista, validateMissa, parseImport, fileNameFor, cleanCode, normFone, LIM } from './lib/logic.js';
import { buildXlsx, XLSX_MIME } from './lib/xlsx.js';
import { qrMatrix, qrSvg } from './lib/qr.js';
import { ENVIO_URL } from './config.js';

/* ============ Estado e armazenamento ============ */
const KEY = 'dizimo.v1';
const blank = () => ({ config: { coletor: '', fone: '', scriptUrl: '', code: '', token: '', conf: '', acesso: '', lockMin: 5, pinSalt: '', pinHash: '', demo: false, ready: false }, dizimistas: [], missas: [], historico: [] });
let S = load();
function load() { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.config) return { ...blank(), ...s, config: { ...blank().config, ...s.config } }; } catch { /* dados corrompidos: começa limpo */ } return blank(); }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); return true; } catch { toast('NÃO FOI SALVO: o aparelho recusou a gravação (memória cheia?). Libere espaço e tente de novo.', true); return false; } };
/** Altera os dados e salva. Se não conseguir salvar, desfaz e devolve false: nunca mostrar sucesso sem ter gravado. */
const commit = (fn) => { const antes = JSON.stringify(S); fn(); if (save()) return true; S = JSON.parse(antes); return false; };

const ui = { locked: !!S.config.pinHash, msg: null, modal: null, draft: null, q: '', fails: 0, until: 0, last: Date.now(), result: null, sending: null, installEvt: null };
const $ = (s) => document.querySelector(s);
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const openMissa = () => S.missas.find((m) => m.status === 'aberta');
const pendentes = () => S.missas.filter((m) => m.status === 'pendente').length;
const byId = (id) => S.missas.find((m) => m.id === id);
let toastTimer;
function toast(text, bad = false) { ui.msg = { text, bad }; clearTimeout(toastTimer); toastTimer = setTimeout(() => { ui.msg = null; drawToast(); }, 6000); drawToast(); }
// só o aviso é redesenhado: redesenhar a tela apagaria o que a pessoa está digitando
const drawToast = () => { const el = $('#toast'); if (el) el.innerHTML = toastHtml(); };

/* ============ PIN ============ */
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: 150000 }, key, 256)));
}
const newSalt = () => b64(crypto.getRandomValues(new Uint8Array(16)));
const lock = () => { if (S.config.pinHash) { ui.locked = true; ui.modal = null; render(); } };
const touch = () => { ui.last = Date.now(); };
addEventListener('pointerdown', touch); addEventListener('keydown', touch);
setInterval(() => { if (!ui.locked && S.config.pinHash && Date.now() - ui.last > S.config.lockMin * 60000) lock(); }, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !ui.locked && S.config.pinHash && Date.now() - ui.last > S.config.lockMin * 60000) lock(); });

/* ============ Acesso ao envio ============ */
// Cada celular cria a própria chave (token) e pede aprovação. O servidor guarda só o resumo dela.
// config.acesso: '' (nunca pediu) | 'pedir' (pedido ainda não chegou) | 'pendente' | 'ativo' | 'recusado'
const urlEnvio = () => S.config.scriptUrl || ENVIO_URL;
const codigoAtual = () => (S.config.acesso === 'ativo' ? S.config.token : cleanCode(S.config.code) || S.config.token);
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
async function api(body, ms = 30000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await (await fetch(urlEnvio(), { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: ctl.signal, redirect: 'follow' })).json(); } finally { clearTimeout(t); }
}
async function pedirAcesso() {
  const token = 'd1_' + b64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const conf = (await sha256(token)).slice(0, 4).toUpperCase();
  if (commit(() => Object.assign(S.config, { token, conf, acesso: 'pedir' }))) { ui.acessoErr = ''; drawAcesso(); await verAcesso(); }
}
/** Envia o pedido ou pergunta se já foi aprovado. Só redesenha o cartão de acesso, nunca a tela toda. */
async function verAcesso() {
  const { token, acesso, coletor, fone } = S.config;
  if (ui.vendoAcesso || !token || !['pedir', 'pendente'].includes(acesso)) return;
  ui.vendoAcesso = true; let novo = '';
  try {
    if (acesso === 'pedir') {
      const r = await api({ pedir: true, nome: coletor.trim(), fone: normFone(fone), th: await sha256(token) });
      if (r.ok) novo = r.st;
      ui.acessoErr = r.ok ? '' : { limite: 'Há pedidos demais hoje. Tente amanhã ou fale com o administrador.', invalido: 'Confira seu nome e telefone em Ajustes.' }[r.error] || 'O pedido não foi aceito. Fale com o administrador.';
    } else {
      const r = await api({ ping: true, code: token });
      novo = r.ok ? 'ativo' : r.error === 'codigo' ? 'recusado' : ''; ui.acessoErr = '';
    }
  } catch { ui.acessoErr = 'Sem conexão. O app tenta de novo sozinho.'; }
  ui.vendoAcesso = false;
  if (S.config.token !== token) return;
  if (novo && novo !== S.config.acesso) { S.config.acesso = novo; save(); if (novo === 'ativo') toast('Acesso aprovado ✓ Você já pode enviar relatórios.'); }
  drawAcesso();
}
function acessoHtml() {
  const c = S.config, err = ui.acessoErr ? `<span class="err">${h(ui.acessoErr)}</span>` : '';
  const corpo = {
    pedir: `<b>Pedido de acesso ainda não enviado</b>${err}<button class="sec" data-a="acesso-ver">Tentar agora</button>`,
    pendente: `<b>Aguardando aprovação do administrador</b><span class="hint">Código de conferência: <b>${h(c.conf)}</b>. Informe-o se pedirem. Você já pode fazer lançamentos; o envio é liberado depois da aprovação.</span>${err}<button class="sec" data-a="acesso-ver">Verificar agora</button>`,
    recusado: `<b>Este celular não está liberado para enviar</b><span class="hint">O pedido foi recusado, venceu ou o acesso foi cancelado. Seus dados continuam salvos aqui.</span><button class="sec" data-a="acesso-pedir">Pedir acesso de novo</button>`,
  }[c.acesso];
  return corpo ? `<div class="card col">${corpo}</div>` : '';
}
const acessoCfg = () => (S.config.acesso === 'ativo' ? '<span class="hint">✓ Este celular está aprovado para enviar relatórios.</span>'
  : S.config.acesso ? '' : `<span class="hint">${S.config.code ? 'Usando código manual. ' : ''}Peça a aprovação do administrador para este celular enviar relatórios.</span><button class="sec" data-a="acesso-pedir">Pedir acesso</button>`);
function drawAcesso() { const a = $('#acesso'), b = $('#acesso-cfg'); if (a) a.innerHTML = acessoHtml(); if (b) b.innerHTML = acessoCfg(); }
setInterval(() => { if (!document.hidden) verAcesso(); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) verAcesso(); });
addEventListener('online', () => verAcesso());

/* ============ Roteamento ============ */
const route = () => (location.hash.replace(/^#\/?/, '') || 'missa').split('/');
addEventListener('hashchange', () => { ui.modal = null; ui.q = ''; render(); scrollTo(0, 0); });

/* ============ Peças de interface ============ */
const ICON = {
  missa: '<path d="M12 5v14M5 12h14"/>', diz: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M16 5a3.5 3.5 0 0 1 0 7M18 14c2.2.6 3.5 2.6 3.5 6"/>',
  rel: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>', cfg: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
};
const header = (title, sub) => `<div class="top"><img class="logo" src="assets/logo.png" alt="Paróquia Nossa Senhora do Rosário de Fátima, Lucas do Rio Verde - MT"></div><div class="band">${sub ? `<div class="sub">${h(sub)}</div>` : ''}<h1>${h(title)}</h1></div>`;
function nav(cur) {
  const it = [['missa', 'Missa', ICON.missa], ['dizimistas', 'Dizimistas', ICON.diz], ['historico', 'Relatórios', ICON.rel], ['config', 'Ajustes', ICON.cfg]];
  const p = pendentes();
  return `<nav class="tabs" aria-label="Principal">${it.map(([r, t, i]) => `<a href="#/${r}"${cur === r ? ' aria-current="page"' : ''}><svg aria-hidden="true" viewBox="0 0 24 24">${i}</svg>${t}${r === 'historico' && p ? `<span class="badge" aria-label="${p} pendentes">${p}</span>` : ''}</a>`).join('')}</nav>`;
}
const toastHtml = () => (ui.msg ? `<div class="toast${ui.msg.bad ? ' bad' : ''}" role="status">${h(ui.msg.text)}</div>` : '');
const shell = (cur, title, sub, body) => `${header(title, sub)}<main><div id="toast">${toastHtml()}</div><div id="acesso">${acessoHtml()}</div>${S.config.demo ? '<div class="card hint">Modo demonstração: os relatórios saem como EXEMPLO. Para uso real, encerre em <a href="#/config">Ajustes</a>.</div>' : ''}${body}</main>${nav(cur)}${modalHtml()}`;
function modalHtml() {
  const m = ui.modal; if (!m) return '';
  return `<div class="overlay" data-a="modal-x"><div class="sheet" role="dialog" aria-modal="true" aria-label="${h(m.title)}"><h2>${h(m.title)}</h2>${m.html || `<p>${h(m.text)}</p>`}<button class="pri" data-a="modal-yes">${h(m.yes || 'Confirmar')}</button><button class="sec" data-a="modal-no">${h(m.no || 'Cancelar')}</button></div></div>`;
}
const confirmBox = (o) => { ui.modal = o; render(); };

/* ============ Telas ============ */
function viewSetup() {
  return `<div class="center"><img class="logo" src="assets/logo.png" alt="Paróquia Nossa Senhora do Rosário de Fátima"><h1>Primeiro acesso</h1>
  ${/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone ? '<div class="card"><b>No iPhone, instale antes de preencher</b><br>Toque em Compartilhar → "Adicionar à Tela de Início" e abra o app por lá. Se preencher aqui, terá de pedir acesso de novo no app instalado.</div>' : ''}
  <div class="col"><label for="s-nome">Seu nome (coletor)</label><input id="s-nome" maxlength="${LIM.recebidoPor}" autocomplete="name"></div>
  <div class="col"><label for="s-fone">Seu telefone com DDD</label><input id="s-fone" type="tel" inputmode="tel" maxlength="20" autocomplete="tel"></div>
  <div class="row"><div class="col"><label for="s-pin">PIN (4 a 6 números)</label><input id="s-pin" class="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></div>
  <div class="col"><label for="s-pin2">Repita o PIN</label><input id="s-pin2" class="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></div></div>
  <p class="hint">Ao começar, o administrador recebe um pedido com seu nome e telefone. Depois que ele aprovar, este celular pode enviar relatórios.</p>
  <details><summary>Opções de teste e configuração manual</summary><div class="col">
  <label class="item"><input type="checkbox" id="s-demo" class="cbx"><span class="grow">Modo demonstração: carregar 8 dizimistas fictícios, marcar o Excel como exemplo e não pedir acesso</span></label>
  <label for="s-code">Código de acesso manual</label><input id="s-code" autocomplete="off">
  <label for="s-url">Outro endereço de envio</label><input id="s-url" inputmode="url" placeholder="https://script.google.com/macros/s/…/exec"></div></details>
  <div id="s-err" class="err"></div><button class="pri" data-a="setup">Começar</button></div>`;
}
function viewLock() {
  return `<div class="center"><img class="logo" src="assets/logo.png" alt="Paróquia Nossa Senhora do Rosário de Fátima"><h1>Digite o PIN</h1>
  <input id="l-pin" class="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="current-password" aria-label="PIN"><div id="l-err" class="err">${ui.until > Date.now() ? 'Muitas tentativas. Aguarde alguns segundos.' : ''}</div><button class="pri" data-a="unlock">Entrar</button></div>`;
}

function stats(t) { return `<div class="stats"><div class="stat"><small>Dinheiro</small><b>${money(t.dinheiro)}</b></div><div class="stat"><small>Pix</small><b>${money(t.pix)}</b></div><div class="stat tot"><small>Total · ${t.n}</small><b>${money(t.total)}</b></div></div>`; }

function groups(m) {
  const g = new Map(); for (const l of m.lancs) { if (!g.has(l.pagId)) g.set(l.pagId, []); g.get(l.pagId).push(l); }
  return [...g.values()];
}
function viewMissa() {
  const m = openMissa();
  if (!m) {
    return shell('missa', 'Missa de hoje', '', `<div class="card col"><b>Nenhuma missa aberta</b><span class="hint">Informe data e horário. Os lançamentos ficam salvos no aparelho até você finalizar a missa.</span>
    <div class="row"><div class="col"><label for="n-data">Data da missa</label><input id="n-data" type="date" value="${todayIso()}"></div><div class="col"><label for="n-hora">Horário</label><input id="n-hora" type="time"></div></div>
    <div class="col"><label for="n-rec">Recebido por</label><input id="n-rec" maxlength="${LIM.recebidoPor}" value="${h(S.config.coletor)}"></div><div id="n-err" class="err"></div><button class="pri" data-a="start">Iniciar missa</button></div>`);
  }
  const t = totals(m.lancs);
  const list = groups(m).map((g) => {
    const f = g[0], tot = g.reduce((s, l) => s + l.cents, 0);
    return `<div class="card item"><div class="grow"><b>${h(f.nome)}</b><small>${h(f.codigo)} · ${g.map((l) => `${h(l.mes)}/${l.ano} ${money(l.cents)}`).join(' · ')}</small>${f.pagador ? `<small>Pix enviado por ${h(f.pagador)}</small>` : ''}${f.obs ? `<small>${h(f.obs)}</small>` : ''}</div>
    <div class="col end"><b>${money(tot)}</b><span class="tag">${h(f.forma)}</span><button class="danger" data-a="delpag" data-id="${h(f.pagId)}" aria-label="Excluir pagamento de ${h(f.nome)}">Excluir</button></div></div>`;
  }).join('');
  return shell('missa', 'Missa de hoje', `Dízimos recebidos · ${isoToBr(m.data)}`, `<div class="card"><div class="col"><div class="row"><div class="col"><label for="m-data">Data da missa</label><input id="m-data" type="date" value="${h(m.data)}" data-i="m.data"></div><div class="col"><label for="m-hora">Horário</label><input id="m-hora" type="time" value="${h(m.horario)}" data-i="m.horario"></div></div><div class="col"><label for="m-rec">Recebido por</label><input id="m-rec" maxlength="${LIM.recebidoPor}" value="${h(m.recebidoPor)}" data-i="m.recebidoPor"></div></div></div>
    ${stats(t)}<a class="btn go" href="#/novo">+ Lançar dízimo</a><div class="lbl">Lançamentos da missa</div>${list || '<div class="card hint">Nenhum lançamento ainda. Toque em "+ Lançar dízimo" para começar.</div>'}
    <button class="pri" data-a="finish"${m.lancs.length ? '' : ' disabled'}>Finalizar missa</button><button class="danger" data-a="cancelmissa">Descartar esta missa</button>`);
}

/* ---- lançamento ---- */
const newDraft = () => ({ dizId: null, ano: new Date().getFullYear(), meses: [], total: '', forma: 'Dinheiro', pagador: '', obs: '', adjust: false, parcels: {} });
function calc(d) {
  const meses = sortMeses(d.meses), total = parseMoney(d.total);
  if (!meses.length || total === null || total <= 0) return { meses, total, parcels: [], ok: false, soma: 0 };
  const base = splitCents(total, meses.length);
  const parcels = meses.map((mes, i) => ({ mes, cents: d.adjust ? parseMoney(d.parcels[mes] ?? '') : base[i] }));
  const bad = parcels.some((p) => p.cents === null);
  const soma = bad ? 0 : parcels.reduce((s, p) => s + p.cents, 0);
  const fora = !bad && parcels.some((p) => p.cents < 1 || p.cents > LIM.cents);
  return { meses, total, parcels, base, ok: !bad && !fora && soma === total, soma, bad, fora };
}
const FORA = `cada mês precisa ter valor maior que zero e até ${money(LIM.cents)}`;
const sumText = (c) => `Soma: ${money(c.soma)} de ${money(c.total)}${c.ok ? ' ✓' : c.fora ? ` · ${FORA}` : ' · a soma precisa ser igual ao total'}`;
function previewHtml(d) {
  const c = calc(d);
  if (!c.meses.length || c.total === null || c.total <= 0) return `<div class="hint">Escolha os meses e o valor total. Com mais de um mês, o app divide o valor.</div>`;
  const rows = c.parcels.map((p, i) => d.adjust
    ? `<div class="parcel"><label for="p-${i}">${h(p.mes)}/${d.ano}</label><input id="p-${i}" inputmode="decimal" value="${h(d.parcels[p.mes] ?? '')}" data-i="parcel" data-mes="${h(p.mes)}"></div>`
    : `<div class="parcel"><span>${h(p.mes)}/${d.ano}</span><b>${money(p.cents)}</b></div>`).join('');
  const resto = !d.adjust && c.meses.length > 1 && c.base[c.base.length - 1] !== c.base[0] ? `<div class="hint">A diferença de centavos foi para o último mês.</div>` : '';
  const chk = d.adjust ? `<div id="sum" class="${c.ok ? 'hint' : 'err'}">${sumText(c)}</div>` : '';
  return `<div class="lbl">${c.meses.length > 1 ? `Divisão em ${c.meses.length} meses` : 'Lançamento'}</div>${rows}${resto}${chk}${c.meses.length > 1 ? `<button class="sec" data-a="adjust">${d.adjust ? 'Voltar à divisão igual' : 'Ajustar valores de cada mês'}</button>` : ''}`;
}
function resultsHtml() {
  const q = ui.q.trim().toLowerCase();
  const list = S.dizimistas.filter((d) => !q || d.nome.toLowerCase().includes(q) || d.codigo.toLowerCase().includes(q)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).slice(0, 8);
  if (!S.dizimistas.length) return `<div class="card hint">Nenhum dizimista cadastrado. <a href="#/dizimista/novo">Cadastrar agora</a></div>`;
  return list.map((d) => `<button class="card item pickbtn" data-a="pick" data-id="${h(d.id)}"><div class="grow"><b>${h(d.nome)}</b><small>Código ${h(d.codigo)}</small></div></button>`).join('') || `<div class="card hint">Ninguém encontrado. <a href="#/dizimista/novo">Cadastrar novo</a></div>`;
}
function viewNovo() {
  const m = openMissa(); if (!m) { location.hash = '#/missa'; return ''; }
  const d = ui.draft || (ui.draft = newDraft()), diz = S.dizimistas.find((x) => x.id === d.dizId);
  const anos = [...new Set([new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1, d.ano])].sort();
  const sel = diz
    ? `<div class="card item"><div class="grow"><b>${h(diz.nome)}</b><small>Código ${h(diz.codigo)}${diz.fone ? ' · ' + h(diz.fone) : ''}</small></div><button class="sec" data-a="unpick">Trocar</button></div>`
    : `<div class="col"><label for="busca">Dizimista (nome ou código)</label><input id="busca" type="search" value="${h(ui.q)}" data-i="busca" autocomplete="off"><div id="results" class="col">${resultsHtml()}</div></div>`;
  return shell('missa', 'Lançar dízimo', `Missa ${isoToBr(m.data)} · ${m.horario || '--:--'}`, `${sel}
  <div class="col"><label for="ano">Ano de referência</label><select id="ano" data-c="ano">${anos.map((a) => `<option${a === d.ano ? ' selected' : ''}>${a}</option>`).join('')}</select></div>
  <div class="col"><span class="lbl" id="mes-l">Mês de referência (toque em um ou mais)</span><div class="chips" role="group" aria-labelledby="mes-l">${MESES.map((x) => `<button class="chip" aria-pressed="${d.meses.includes(x)}" data-a="mes" data-m="${h(x)}">${h(x)}</button>`).join('')}</div></div>
  <div class="col"><label for="total">Valor total recebido</label><div class="money"><span>R$</span><input id="total" inputmode="decimal" value="${h(d.total)}" data-i="total" placeholder="0,00"></div>
  <div class="chips q">${[50, 100, 200, 300].map((v) => `<button class="chip" data-a="quick" data-v="${v}">R$ ${v}</button>`).join('')}</div></div>
  <div id="preview" class="card col">${previewHtml(d)}</div>
  <div class="col"><span class="lbl">Forma de pagamento</span><div class="seg"><button aria-pressed="${d.forma === 'Dinheiro'}" data-a="forma" data-f="Dinheiro">Dinheiro</button><button aria-pressed="${d.forma === 'Pix'}" data-a="forma" data-f="Pix">Pix</button></div></div>
  ${d.forma === 'Pix' ? `<div class="col"><label for="pagador">Nome de quem enviou o Pix</label><input id="pagador" maxlength="${LIM.pagador}" value="${h(d.pagador)}" data-i="pagador" placeholder="Somente o nome do pagador" autocomplete="off"><span class="hint">Preencha quando o pagador for diferente do dizimista.</span></div>` : ''}
  <div class="col"><label for="obs">Observação (opcional)</label><input id="obs" maxlength="${LIM.obs}" value="${h(d.obs)}" data-i="obs"></div><div id="sv-err" class="err"></div>
  <button class="pri" data-a="savel">Adicionar à lista da missa</button><a class="btn" href="#/missa" data-a="cancelnovo">Cancelar</a>`);
}

/* ---- dizimistas ---- */
function viewDizimistas() {
  const q = ui.q.trim().toLowerCase();
  const list = S.dizimistas.filter((d) => !q || d.nome.toLowerCase().includes(q) || d.codigo.toLowerCase().includes(q)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  return shell('dizimistas', 'Dizimistas', `${S.dizimistas.length} cadastrados`, `<input id="busca2" type="search" placeholder="Buscar por nome ou código" value="${h(ui.q)}" data-i="busca2" aria-label="Buscar dizimista"><div id="dlist" class="col">${dlistHtml(list)}</div>
  <a class="btn" href="#/dizimista/novo">+ Novo dizimista</a><a class="btn" href="#/importar">Importar lista</a>`);
}
const dlistHtml = (list) => list.map((d) => `<a class="card item linkcard" href="#/dizimista/${h(d.id)}"><div class="grow"><b>${h(d.nome)}</b><small>Código ${h(d.codigo)}${d.fone ? ' · ' + h(d.fone) : ''}</small></div></a>`).join('') || '<div class="card hint">Nenhum dizimista.</div>';
function viewDizEdit(id) {
  const d = S.dizimistas.find((x) => x.id === id) || { id: '', nome: '', codigo: '', fone: '' };
  return shell('dizimistas', d.id ? 'Editar dizimista' : 'Novo dizimista', '', `<div class="col"><label for="d-nome">Nome completo</label><input id="d-nome" maxlength="${LIM.nome}" value="${h(d.nome)}"></div>
  <div class="col"><label for="d-cod">Código (como na carteirinha, ex.: 03/404)</label><input id="d-cod" value="${h(d.codigo)}"></div>
  <div class="col"><label for="d-fone">Telefone</label><input id="d-fone" inputmode="tel" value="${h(d.fone)}"></div><div id="d-err" class="err"></div>
  <button class="pri" data-a="savediz" data-id="${h(d.id)}">Salvar</button>${d.id ? `<button class="danger" data-a="deldiz" data-id="${h(d.id)}">Excluir dizimista</button>` : ''}<a class="btn" href="#/dizimistas">Voltar</a>`);
}
function viewImport() {
  return shell('dizimistas', 'Importar lista', '', `<p class="hint">Cole uma linha por dizimista: <b>código;nome;telefone</b>. Pode copiar direto de uma planilha. Códigos que já existem são ignorados.</p>
  <textarea id="imp" aria-label="Lista para importar" placeholder="03/404;Maria A. Souza;(44) 99999-0000"></textarea><div id="imp-err" class="err"></div><button class="pri" data-a="import">Importar</button><a class="btn" href="#/dizimistas">Voltar</a>`);
}

/* ---- relatórios ---- */
function viewHist() {
  const list = S.missas.filter((m) => m.status !== 'aberta').sort((a, b) => (b.data + b.horario).localeCompare(a.data + a.horario));
  const cards = list.map((m) => {
    const t = totals(m.lancs), pend = m.status === 'pendente';
    return `<div class="card col"><div class="item"><div class="grow"><b>${isoToBr(m.data)} · ${h(m.horario)}</b><small>${t.n} ${t.n === 1 ? 'pagamento' : 'pagamentos'} · ${money(t.total)} · ${h(m.recebidoPor)}</small></div><span class="tag ${pend ? 'warn' : 'ok'}">${pend ? 'Pendente' : 'Enviado'}</span></div>
    <div class="row">${pend ? `<button class="pri sm" data-a="send" data-id="${m.id}"${ui.sending ? ' disabled' : ''}>${ui.sending === m.id ? 'Enviando…' : 'Enviar'}</button>` : ''}<button class="sec" data-a="dl" data-id="${m.id}">Baixar</button><button class="sec" data-a="share" data-id="${m.id}">Compartilhar</button></div>
    ${pend ? '' : `<button class="danger" data-a="purge" data-id="${m.id}">Apagar do aparelho</button>`}</div>`;
  }).join('');
  return shell('historico', 'Relatórios', pendentes() ? `${pendentes()} pendente(s) de envio` : 'Missas finalizadas', cards || '<div class="card hint">Nenhuma missa finalizada ainda.</div>');
}
function viewFim(id) {
  const m = byId(id); if (!m) { location.hash = '#/historico'; return ''; }
  const r = ui.result?.id === m.id ? ui.result : {}, t = totals(m.lancs), ok = m.status === 'enviada', env = ui.sending === m.id;
  return shell('missa', 'Missa finalizada', `${isoToBr(m.data)} · ${m.horario}`, `${stats(t)}<div class="card col"><b>${env ? 'Enviando o relatório…' : ok ? 'Relatório enviado à secretaria ✓' : 'Relatório guardado, envio pendente'}</b>
  <span class="${ok || env ? 'hint' : 'err'}">${h(env ? 'Aguarde alguns segundos. O relatório já está salvo no aparelho.' : r.text || (ok ? '' : 'Quando houver internet, toque em Enviar. Você também pode compartilhar o Excel pelo celular.'))}</span></div>
  ${ok || env ? '' : `<button class="pri" data-a="send" data-id="${m.id}">Tentar enviar de novo</button>`}<button class="sec" data-a="share" data-id="${m.id}">Compartilhar o Excel</button><button class="sec" data-a="dl" data-id="${m.id}">Baixar o Excel</button><a class="btn" href="#/missa">Nova missa</a>`);
}

/* ---- ajustes ---- */
function viewConfig() {
  const c = S.config;
  return shell('config', 'Ajustes', c.coletor, `<div class="card col"><div class="col"><label for="c-nome">Seu nome</label><input id="c-nome" maxlength="${LIM.recebidoPor}" value="${h(c.coletor)}" data-i="c.coletor"></div>
  <div class="col"><label for="c-fone">Seu telefone com DDD</label><input id="c-fone" type="tel" inputmode="tel" maxlength="20" value="${h(c.fone)}" data-i="c.fone"></div>
  <div id="acesso-cfg" class="col">${acessoCfg()}</div>
  <button class="sec" data-a="ping">Testar conexão</button><a class="btn" href="#/convite">Convidar coletor (QR code)</a>
  <details><summary>Configuração manual</summary><div class="col"><label for="c-url">Outro endereço de envio (vazio = padrão)</label><input id="c-url" inputmode="url" value="${h(c.scriptUrl)}" data-i="c.scriptUrl" placeholder="https://script.google.com/macros/s/…/exec"></div>
  <div class="col"><label for="c-code">Código de acesso manual</label><input id="c-code" value="${h(c.code)}" data-i="c.code" autocomplete="off"></div></details>
  <div class="col"><label for="c-lock">Bloquear o app após (minutos parado)</label><select id="c-lock" data-c="c.lockMin">${[1, 2, 5, 10, 30].map((v) => `<option value="${v}"${c.lockMin === v ? ' selected' : ''}>${v}</option>`).join('')}</select></div></div>
  <div class="card col"><b>Alterar PIN</b><input id="pin-old" class="pin" type="password" inputmode="numeric" maxlength="6" placeholder="PIN atual" aria-label="PIN atual"><input id="pin-new" class="pin" type="password" inputmode="numeric" maxlength="6" placeholder="Novo PIN" aria-label="Novo PIN"><button class="sec" data-a="chpin">Alterar PIN</button></div>
  <div class="card col"><b>Backup</b><span class="hint">O arquivo de backup guarda dizimistas e missas e não é criptografado. Guarde com cuidado.</span><button class="sec" data-a="backup">Baixar backup</button><label class="btn fileb">Restaurar backup<input type="file" accept="application/json" data-c="restore" class="sr"></label></div>
  ${c.demo ? '<div class="card col"><b>Modo demonstração ligado</b><span class="hint">Os relatórios saem marcados como EXEMPLO.</span><button class="sec" data-a="enddemo">Encerrar demonstração</button></div>' : ''}
  ${ui.installEvt ? '<button class="sec" data-a="install">Instalar na tela inicial</button>' : '<p class="hint">Para instalar: no Chrome, menu ⋮ → "Adicionar à tela inicial"; no iPhone, Compartilhar → "Adicionar à Tela de Início".</p>'}
  <button class="sec" data-a="lock">Bloquear agora</button><button class="danger" data-a="wipe">Apagar todos os dados do aparelho</button><p class="hint">Dízimo Fátima · protótipo 0.1</p>`);
}

/* ---- convite ---- */
const appUrl = () => location.origin + location.pathname;
const soLocal = () => /^(localhost|127\.|\[::1\])/.test(location.hostname);
function viewConvite() {
  return shell('config', 'Convidar coletor', '', `${soLocal() ? '<div class="card err">Este endereço só abre neste computador. O QR vai funcionar nos celulares depois que o app for publicado na internet.</div>' : ''}
  <div class="card col mid">${qrSvg(appUrl(), 'QR code para abrir o app')}<b>Aponte a câmera do celular</b><span class="hint">${h(appUrl())}</span></div>
  <div class="card"><b>Como funciona</b><ol><li>A pessoa lê o QR e informa nome, telefone e um PIN.</li><li>O administrador recebe um email e toca em Aprovar.</li><li>O celular é liberado sozinho.</li></ol><span class="hint">O QR é igual para todos e não contém senha. Pode ser impresso ou enviado no grupo da pastoral. Faça o primeiro acesso antes do dia da missa, com internet.</span></div>
  <button class="pri" data-a="qrpng">Baixar o QR em imagem</button><a class="btn" href="#/config">Voltar</a>`);
}

/* ============ Render ============ */
function render() {
  const a = $('#app'); const focusId = document.activeElement?.id, pos = document.activeElement?.selectionStart;
  const r = route();
  let html;
  if (!S.config.ready) html = viewSetup();
  else if (ui.locked) html = viewLock();
  else if (r[0] === 'novo') html = viewNovo();
  else if (r[0] === 'dizimistas') html = viewDizimistas();
  else if (r[0] === 'dizimista') html = viewDizEdit(r[1] === 'novo' ? '' : r[1]);
  else if (r[0] === 'importar') html = viewImport();
  else if (r[0] === 'historico') html = viewHist();
  else if (r[0] === 'fim') html = viewFim(r[1]);
  else if (r[0] === 'config') html = viewConfig();
  else if (r[0] === 'convite') html = viewConvite();
  else html = viewMissa();
  a.innerHTML = html;
  if (focusId && ['busca', 'busca2', 'total', 'pagador'].includes(focusId)) { const el = document.getElementById(focusId); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* tipo sem seleção */ } } }
}

/* ============ Envio e arquivos ============ */
const isDemo = (m) => m.demo ?? !!S.config.demo; // gravado ao finalizar: encerrar a demonstração não muda relatórios antigos
const withMeta = (m) => ({ ...m, coletor: S.config.coletor, demo: isDemo(m) });
const bytesOf = (m) => buildXlsx(withMeta(m));
function download(bytes, name, type) { const u = URL.createObjectURL(new Blob([bytes], { type })); const a = document.createElement('a'); a.href = u; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); }
async function shareMissa(m) {
  const bytes = bytesOf(m), name = fileNameFor(m), file = new File([bytes], name, { type: XLSX_MIME });
  try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Relatório do dízimo', text: `Dízimo da missa de ${isoToBr(m.data)} ${m.horario}` }); return; } } catch (e) { if (e.name === 'AbortError') return; }
  download(bytes, name, XLSX_MIME); toast('Este aparelho não compartilha arquivos: o Excel foi baixado.');
}
async function sendMissa(m) {
  const c = S.config, code = codigoAtual(), url = urlEnvio();
  if (!url || !code) return { ok: false, text: 'Este celular ainda não pediu acesso para enviar. Peça em Ajustes, ou compartilhe o Excel.' };
  if (!/^https:\/\/script\.google\.com\//.test(url)) return { ok: false, text: 'O endereço de envio precisa começar com https://script.google.com/' };
  const body = { v: 1, code, coletor: c.coletor, filename: fileNameFor(m), xlsx: b64(bytesOf(m)), missa: { id: m.id, data: m.data, horario: m.horario, recebidoPor: m.recebidoPor, demo: isDemo(m), lancs: m.lancs.map((l) => ({ pagId: l.pagId, codigo: l.codigo, nome: l.nome, mes: l.mes, ano: l.ano, cents: l.cents, forma: l.forma, pagador: l.pagador || '', obs: l.obs || '' })) } };
  try {
    const j = await api(body, 45000);
    if (j.error === 'codigo' && code === S.config.token) { S.config.acesso = 'recusado'; save(); drawAcesso(); return { ok: false, text: 'Este celular não está liberado para enviar. O relatório está guardado.' }; }
    if (j.ok) { const at = byId(m.id); if (at) { at.status = 'enviada'; at.sentAt = new Date().toISOString(); save(); } return { ok: true, text: j.duplicate ? 'Este relatório já tinha sido enviado antes.' : '' }; }
    return { ok: false, text: { pendente: 'O administrador ainda não aprovou este celular. O relatório está guardado; toque em Enviar depois da aprovação.', codigo: 'Código de acesso recusado. Confira em Ajustes.', bloqueado: 'Envio bloqueado por tentativas erradas. Tente de novo em alguns minutos.', invalido: 'O relatório foi recusado por conter dados inválidos.' }[j.error] || 'O envio falhou. Tente de novo.' };
  } catch { return { ok: false, text: 'Sem conexão com o envio. O relatório está guardado; toque em Enviar quando houver internet.' }; }
}

/** Envia e mostra o resultado sem atrapalhar, caso a pessoa já esteja em outra tela. */
async function enviar(m) {
  if (ui.sending) return;
  ui.sending = m.id; ui.result = null; const naTela = () => ['fim', 'historico'].includes(route()[0]); if (naTela()) render();
  let r; try { r = await sendMissa(m); } catch (e) { console.error(e); r = { ok: false, text: 'O envio falhou. Tente de novo.' }; }
  ui.sending = null; ui.result = { ...r, id: m.id };
  if (naTela() && !ui.modal) render();
  if (!(route()[0] === 'fim' && route()[1] === m.id)) toast(r.ok ? 'Relatório enviado à secretaria ✓' : r.text, !r.ok);
}

/* ============ Ações ============ */
const val = (id) => document.getElementById(id)?.value ?? '';
const A = {
  async setup() {
    const nome = val('s-nome').trim(), fone = val('s-fone').trim(), manual = cleanCode(val('s-code')), demo = $('#s-demo').checked, p1 = val('s-pin'), p2 = val('s-pin2'), err = (t) => { $('#s-err').textContent = t; };
    if (nome.length < 2) return err('Informe seu nome.');
    if (!normFone(fone) && !manual && !demo) return err('Informe seu telefone com DDD.');
    if (!/^\d{4,6}$/.test(p1)) return err('O PIN precisa ter de 4 a 6 números.');
    if (p1 !== p2) return err('Os dois PINs não são iguais.');
    const c = S.config; c.coletor = nome; c.pinSalt = newSalt(); c.pinHash = await hashPin(p1, c.pinSalt); c.scriptUrl = val('s-url').trim(); c.fone = fone; c.code = manual; c.demo = demo; c.ready = true;
    if (c.demo && !S.dizimistas.length) S.dizimistas = SAMPLE.map(([codigo, n, fone]) => ({ id: uid(), codigo, nome: n, fone }));
    if (!save()) { c.ready = false; return err('Não foi possível salvar neste aparelho. Libere espaço ou saia da navegação anônima.'); }
    navigator.storage?.persist?.().catch(() => {}); // pede ao navegador para não apagar os dados sozinho
    ui.locked = false; touch(); location.hash = '#/missa'; render();
    if (!manual && !demo) await pedirAcesso();
  },
  'acesso-ver'() { return verAcesso(); },
  async 'acesso-pedir'() {
    if (S.config.coletor.trim().length < 2 || !normFone(S.config.fone)) { if (route()[0] !== 'config') location.hash = '#/config'; return toast('Preencha seu nome e telefone com DDD em Ajustes e peça de novo.', true); }
    await pedirAcesso(); if (S.config.acesso === 'pendente') toast('Pedido enviado ao administrador ✓');
  },
  qrpng() {
    const m = qrMatrix(appUrl()), q = 16, n = (m.length + 8) * q, cv = document.createElement('canvas'), g = cv.getContext('2d');
    cv.width = n; cv.height = n + 80; g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#000';
    m.forEach((l, y) => l.forEach((c, x) => { if (c) g.fillRect((x + 4) * q, (y + 4) * q, q, q); }));
    g.fillStyle = '#004623'; g.textAlign = 'center'; g.font = 'bold 34px Arial'; g.fillText('App do Dízimo · coletores', n / 2, n, n - 40);
    g.font = '22px Arial'; g.fillText(appUrl(), n / 2, n + 42, n - 40);
    cv.toBlob(async (b) => download(new Uint8Array(await b.arrayBuffer()), 'QR app dizimo.png', 'image/png'), 'image/png');
  },
  async unlock() {
    if (ui.until > Date.now()) return render();
    const pin = val('l-pin');
    if (pin && (await hashPin(pin, S.config.pinSalt)) === S.config.pinHash) { ui.locked = false; ui.fails = 0; touch(); return render(); }
    if (++ui.fails >= 5) { ui.until = Date.now() + 30000; ui.fails = 0; }
    render(); $('#l-err').textContent = ui.until > Date.now() ? 'Muitas tentativas. Aguarde 30 segundos.' : 'PIN incorreto.';
  },
  lock,
  start() {
    const data = val('n-data'), hora = val('n-hora'), rec = val('n-rec').trim();
    if (!data || !hora || !rec) return ($('#n-err').textContent = 'Preencha data, horário e quem está recebendo.');
    if (commit(() => S.missas.push({ id: uid(), data, horario: hora, recebidoPor: rec, status: 'aberta', lancs: [], createdAt: new Date().toISOString() }))) render();
  },
  cancelmissa() { confirmBox({ title: 'Descartar esta missa?', text: 'Todos os lançamentos desta missa serão apagados.', yes: 'Descartar', no: 'Voltar', run() { commit(() => { S.missas = S.missas.filter((m) => m.status !== 'aberta'); }); } }); },
  delpag(t) { confirmBox({ title: 'Excluir pagamento?', text: 'O pagamento (e todas as suas parcelas) sairá da lista da missa.', yes: 'Excluir', run() { commit(() => { const m = openMissa(); m.lancs = m.lancs.filter((l) => l.pagId !== t.dataset.id); }); } }); },
  finish() {
    const m = openMissa(), erro = validateMissa(m); if (erro) return toast(erro, true);
    const tt = totals(m.lancs);
    confirmBox({ title: 'Finalizar a missa?', html: `<p>${tt.n} ${tt.n === 1 ? 'pagamento' : 'pagamentos'} · <b>${money(tt.total)}</b><br>Dinheiro ${money(tt.dinheiro)} · Pix ${money(tt.pix)}</p><p class="hint">Depois de finalizar, a lista não pode mais ser alterada. O relatório será enviado à secretaria.</p>`, yes: 'Finalizar e enviar', run() {
      if (!commit(() => Object.assign(m, { status: 'pendente', demo: !!S.config.demo, closedAt: new Date().toISOString() }))) return;
      location.hash = '#/fim/' + m.id; enviar(m); // não espera: a tela mostra "Enviando…"
    } });
  },
  send(t) { return enviar(byId(t.dataset.id)); },
  dl(t) { const m = byId(t.dataset.id); download(bytesOf(m), fileNameFor(m), XLSX_MIME); },
  share(t) { return shareMissa(byId(t.dataset.id)); },
  purge(t) { confirmBox({ title: 'Apagar do aparelho?', text: 'Este relatório já foi enviado e será removido deste celular. Fica só o registro de quais meses cada código já pagou, sem valores, para avisar de mês repetido.', yes: 'Apagar', run() {
    commit(() => {
      const m = byId(t.dataset.id);
      if (!isDemo(m)) S.historico.push(...m.lancs.map((l) => ({ dizimistaId: l.dizimistaId, codigo: l.codigo, mes: l.mes, ano: l.ano, data: m.data })));
      S.missas = S.missas.filter((x) => x !== m);
    });
  } }); },
  /* lançamento */
  pick(t) { ui.draft.dizId = t.dataset.id; ui.q = ''; render(); }, unpick() { ui.draft.dizId = null; render(); },
  mes(t) { const d = ui.draft, m = t.dataset.m; d.meses = d.meses.includes(m) ? d.meses.filter((x) => x !== m) : [...d.meses, m]; d.adjust = false; d.parcels = {}; render(); },
  quick(t) { ui.draft.total = String(t.dataset.v); ui.draft.adjust = false; render(); },
  forma(t) { ui.draft.forma = t.dataset.f; render(); },
  adjust() { const d = ui.draft, c = calc({ ...d, adjust: false }); d.adjust = !d.adjust; d.parcels = {}; if (d.adjust) c.parcels.forEach((p) => { d.parcels[p.mes] = (p.cents / 100).toFixed(2).replace('.', ','); }); render(); },
  cancelnovo() { ui.draft = null; },
  savel() {
    const m = openMissa(), d = ui.draft, c = calc(d), err = (t) => { $('#sv-err').textContent = t; };
    if (!d.dizId) return err('Escolha o dizimista.');
    if (!c.meses.length) return err('Escolha pelo menos um mês.');
    if (c.total === null || c.total <= 0) return err('Informe o valor total (ex.: 100 ou 100,50).');
    if (c.fora) return err(`Confira os valores: ${FORA}.`);
    if (m.lancs.length + c.parcels.length > LIM.lancs) return err(`Limite de ${LIM.lancs} lançamentos por missa. Finalize esta e abra outra.`);
    if (!c.ok) return err('Confira os valores de cada mês: a soma precisa ser igual ao total.');
    const diz = S.dizimistas.find((x) => x.id === d.dizId);
    const dups = findDuplicates(S.missas.filter((x) => S.config.demo || !x.demo), d.dizId, d.ano, c.meses, m.id, diz.codigo, S.historico);
    const lancar = () => {
      const n = Math.max(0, ...S.missas.flatMap((x) => x.lancs).map((l) => Number(String(l.pagId).slice(1)) || 0)) + 1, pagId = 'P' + String(n).padStart(3, '0');
      const ok = commit(() => { for (const p of c.parcels) m.lancs.push({ id: uid(), pagId, dizimistaId: diz.id, codigo: diz.codigo, nome: diz.nome, mes: p.mes, ano: d.ano, cents: p.cents, forma: d.forma, pagador: d.forma === 'Pix' ? d.pagador.trim() : '', obs: d.obs.trim() }); });
      if (!ok) return; // não gravou: o lançamento continua preenchido na tela
      ui.draft = null; location.hash = '#/missa'; toast(`Lançado: ${diz.nome} · ${money(c.total)}`);
    };
    if (dups.length) {
      const txt = dups.map((x) => `${x.mes}/${x.ano}${x.mesma ? ' (nesta missa)' : ` (missa de ${isoToBr(x.data)})`}`).join(', ');
      return confirmBox({ title: 'Mês já lançado', text: `${diz.nome} já tem lançamento em: ${txt}. Lançar mesmo assim?`, yes: 'Lançar mesmo assim', no: 'Voltar', run: lancar });
    }
    lancar();
  },
  /* dizimistas */
  savediz(t) {
    const d = { nome: val('d-nome').trim(), codigo: val('d-cod').trim(), fone: val('d-fone').trim() }, id = t.dataset.id, e = validateDizimista(d, S.dizimistas, id);
    if (e) return ($('#d-err').textContent = e);
    if (!commit(() => { if (id) Object.assign(S.dizimistas.find((x) => x.id === id), d); else S.dizimistas.push({ id: uid(), ...d }); })) return;
    location.hash = '#/dizimistas';
  },
  deldiz(t) { confirmBox({ title: 'Excluir dizimista?', text: 'Lançamentos antigos continuam nos relatórios.', yes: 'Excluir', run() { if (commit(() => { S.dizimistas = S.dizimistas.filter((x) => x.id !== t.dataset.id); })) location.hash = '#/dizimistas'; } }); },
  import() {
    const rows = parseImport(val('imp')); if (!rows.length) return ($('#imp-err').textContent = 'Nenhuma linha válida. Use: código;nome;telefone');
    let add = 0; if (!commit(() => { for (const r of rows) { if (validateDizimista(r, S.dizimistas, '')) continue; S.dizimistas.push({ id: uid(), ...r }); add++; } })) return;
    toast(`${add} dizimistas importados, ${rows.length - add} ignorados.`); location.hash = '#/dizimistas';
  },
  /* ajustes */
  async ping() {
    const u = urlEnvio(); if (!/^https:\/\/script\.google\.com\//.test(u)) return toast('Informe o endereço do envio (https://script.google.com/…).', true);
    const code = codigoAtual(); if (!code) return toast('Este celular ainda não pediu acesso. Toque em "Pedir acesso".', true);
    toast('Testando…');
    try { // confere o endereço e também o código, sem enviar email
      const j = await api({ ping: true, code });
      toast(j.ok ? `Endereço e acesso funcionando ✓ (${j.coletor})` : { pendente: 'O endereço está certo. Falta o administrador aprovar este celular.', codigo: 'O endereço está certo, mas o acesso foi recusado.', bloqueado: 'Bloqueado por tentativas erradas. Aguarde 10 minutos.' }[j.error] || 'O endereço respondeu, mas o script precisa ser atualizado.', !j.ok);
    } catch { toast('Não consegui falar com o endereço. Confira o link e a internet.', true); }
  },
  async chpin() {
    const o = val('pin-old'), n = val('pin-new'); if (!/^\d{4,6}$/.test(n)) return toast('O novo PIN precisa ter de 4 a 6 números.', true);
    if ((await hashPin(o, S.config.pinSalt)) !== S.config.pinHash) return toast('PIN atual incorreto.', true);
    S.config.pinSalt = newSalt(); S.config.pinHash = await hashPin(n, S.config.pinSalt); if (save()) { render(); toast('PIN alterado ✓'); }
  },
  backup() { download(JSON.stringify({ app: 'dizimo', v: 1, at: new Date().toISOString(), dizimistas: S.dizimistas, missas: S.missas, historico: S.historico }), `Backup dizimo ${todayIso()}.json`, 'application/json'); },
  enddemo() {
    confirmBox({ title: 'Encerrar demonstração?', text: 'Os dizimistas fictícios serão removidos e as próximas missas serão reais. Missas já finalizadas continuam como exemplo.' + (openMissa() ? ' Atenção: a missa aberta passa a ser real. Se ela for um teste, volte e descarte-a antes.' : ''), yes: 'Encerrar demonstração', no: 'Voltar', run() {
      if (!commit(() => {
        for (const m of S.missas) if (m.status !== 'aberta') m.demo ??= true;
        S.dizimistas = S.dizimistas.filter((d) => !SAMPLE.some(([codigo, nome]) => d.codigo === codigo && d.nome === nome));
        S.config.demo = false;
      })) return;
      ui.draft = null; toast('Demonstração encerrada ✓');
    } });
  },
  install() { ui.installEvt?.prompt(); },
  wipe() { confirmBox({ title: 'Apagar tudo?', text: 'Remove dizimistas, missas, PIN e configurações deste aparelho. Missas pendentes serão perdidas.', yes: 'Apagar tudo', run() { localStorage.removeItem(KEY); S = blank(); ui.locked = false; location.hash = '#/missa'; } }); },
  'modal-x'(t, e) { if (e.target === t) ui.modal = null, render(); }, 'modal-no'() { ui.modal = null; render(); },
  async 'modal-yes'() { const m = ui.modal; ui.modal = null; await m.run?.(); render(); },
};
const SAMPLE = [['03/404', 'Maria A. Souza', '(65) 99999-0001'], ['05/112', 'José C. Lima', '(65) 99999-0002'], ['02/087', 'Teresa B. Alves', '(65) 99999-0003'], ['07/230', 'Paulo R. Ramos', '(65) 99999-0004'], ['01/015', 'Ana Paula Ferreira', '(65) 99999-0005'], ['04/178', 'Carlos E. Nogueira', '(65) 99999-0006'], ['06/301', 'Helena M. Duarte', '(65) 99999-0007'], ['08/056', 'Antônio J. Barros', '(65) 99999-0008']];

const NO_REDRAW = new Set(['setup', 'unlock', 'start', 'savel', 'savediz', 'import', 'finish', 'send', 'ping', 'chpin', 'lock', 'modal-yes', 'modal-x', 'modal-no', 'cancelnovo', 'delpag', 'cancelmissa', 'purge', 'deldiz', 'wipe', 'enddemo', 'acesso-ver', 'acesso-pedir', 'qrpng']);
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-a]'); const a = t?.dataset.a; if (!A[a]) return;
  try { await A[a](t, e); } catch (err) { console.error(err); toast('Algo deu errado. Tente de novo.', true); return; }
  if (!NO_REDRAW.has(a)) render();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'l-pin') A.unlock(); if (e.key === 'Escape' && ui.modal) { ui.modal = null; render(); } });

const setPath = (path, v) => { const [a, b] = path.split('.'); if (a === 'm') { const m = openMissa(); if (m) m[b] = v; } if (a === 'c') S.config[b] = v; save(); };
document.addEventListener('input', (e) => {
  const t = e.target.closest('[data-i]'); if (!t) return; const k = t.dataset.i;
  if (k === 'busca') { ui.q = t.value; $('#results').innerHTML = resultsHtml(); }
  else if (k === 'busca2') { ui.q = t.value; const q = t.value.trim().toLowerCase(); $('#dlist').innerHTML = dlistHtml(S.dizimistas.filter((d) => !q || d.nome.toLowerCase().includes(q) || d.codigo.toLowerCase().includes(q)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))); }
  else if (k === 'total') { ui.draft.total = t.value; ui.draft.adjust = false; ui.draft.parcels = {}; $('#preview').innerHTML = previewHtml(ui.draft); }
  else if (k === 'pagador' || k === 'obs') ui.draft[k] = t.value;
  else if (k === 'parcel') { ui.draft.parcels[t.dataset.mes] = t.value; const c = calc(ui.draft), box = $('#sum'); if (box && ui.draft.adjust) box.className = c.ok ? 'hint' : 'err'; if (box && ui.draft.adjust) box.textContent = sumText(c); }
  else setPath(k, t.value);
});
document.addEventListener('change', async (e) => {
  const t = e.target.closest('[data-c]'); if (!t) return; const k = t.dataset.c;
  if (k === 'ano') { ui.draft.ano = Number(t.value); render(); }
  else if (k === 'c.lockMin') { S.config.lockMin = Number(t.value); save(); }
  else if (k === 'restore') {
    const file = t.files[0]; if (!file) return;
    const b = parseBackup(await file.text().catch(() => '')); t.value = '';
    if (!b) return toast('Arquivo de backup inválido. Nada foi alterado.', true);
    const aberta = openMissa(), pend = pendentes();
    confirmBox({ title: 'Substituir os dados deste aparelho?', html: `<p>O backup tem <b>${b.dizimistas.length}</b> dizimistas e <b>${b.missas.length}</b> missas.<br>Hoje o aparelho tem <b>${S.dizimistas.length}</b> dizimistas e <b>${S.missas.length}</b> missas, que serão apagados.</p>${aberta ? `<p class="err">Há uma missa aberta com ${totals(aberta.lancs).n} pagamento(s). Ela será perdida.</p>` : ''}${pend ? `<p class="err">Há ${pend} relatório(s) ainda não enviados. Eles serão perdidos.</p>` : ''}`, yes: 'Substituir tudo', run() {
      if (commit(() => Object.assign(S, b))) { ui.draft = null; toast('Backup restaurado ✓'); }
    } });
  }
});

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ui.installEvt = e; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
verAcesso();
