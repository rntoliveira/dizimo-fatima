import { MESES, uid, parseMoney, money, splitCents, sortMeses, totals, findDuplicates, exibe, semAcento, validateAvulso, parseBackup, isoToBr, todayIso, validateDizimista, validateMissa, parseImport, mergeLista, fileNameFor, cleanCode, normFone, LIM } from './lib/logic.js';
import { buildXlsx, XLSX_MIME } from './lib/xlsx.js';
import { qrMatrix, qrSvg } from './lib/qr.js';
import { b64, criarCofre, abrirCofre, trocarSegredo, cifrar, decifrar, fecharBackup, abrirBackup, backupCifrado, conferePinAntigo } from './lib/cofre.js';
import { ENVIO_URL } from './config.js';

/* ============ Estado e armazenamento ============ */
// No disco só existe o cofre cifrado: { v: 2, cab: chave embrulhada pelo PIN, d: dados cifrados }.
// Os dados abertos (S) e a chave (cofre) ficam só na memória e são descartados ao bloquear.
const KEY = 'dizimo.v2', KEY_ANTIGA = 'dizimo.v1', KEY_TRAVA = 'dizimo.trava';
const blank = () => ({ config: { coletor: '', fone: '', scriptUrl: '', code: '', token: '', conf: '', acesso: '', lockMin: 5, pinCurto: false, listaEm: '', listaSairam: 0, demo: false, ready: false }, dizimistas: [], missas: [], historico: [] });
const comPadroes = (s) => ({ ...blank(), ...s, config: { ...blank().config, ...s.config } });
const lerJson = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const antigo = () => { const s = lerJson(KEY_ANTIGA); return s?.config?.pinHash ? s : null; };
const temDados = () => localStorage.getItem(KEY) !== null || !!antigo();
let S = blank(), cofre = null;

const ui = { locked: temDados(), busy: 0, msg: null, modal: null, draft: null, q: '', last: Date.now(), result: null, sending: null, installEvt: null };

async function gravar() {
  const c = cofre; if (!c) return false;
  try {
    const d = await cifrar(c, S);
    if (cofre !== c) return false; // apagado ou PIN trocado no meio: não gravar por cima
    localStorage.setItem(KEY, JSON.stringify({ v: 2, cab: c.cab, d })); return true;
  } catch (e) { console.error(e); toast('NÃO FOI SALVO: o aparelho recusou a gravação (memória cheia?). Libere espaço e tente de novo.', true); return false; }
}
// Gravações em fila, uma por vez; pedidos feitos enquanto uma espera viram uma só, com os dados mais novos.
let fila = Promise.resolve(true), proxima = null;
const save = () => (proxima ??= (fila = fila.then(() => { proxima = null; return gravar(); })));
/** Altera os dados e salva. Se não conseguir salvar, desfaz e devolve false: nunca mostrar sucesso sem ter gravado. */
async function commit(fn) {
  const antes = JSON.stringify(S); fn(); ui.busy++;
  try { if (await save()) return true; S = JSON.parse(antes); return false; } finally { ui.busy--; }
}

const $ = (s) => document.querySelector(s);
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const openMissa = () => S.missas.find((m) => m.status === 'aberta');
const pendentes = () => S.missas.filter((m) => m.status === 'pendente').length;
const byId = (id) => S.missas.find((m) => m.id === id);
let toastTimer;
function toast(text, bad = false) { ui.msg = { text, bad }; clearTimeout(toastTimer); toastTimer = setTimeout(() => { ui.msg = null; drawToast(); }, bad ? 8000 : 4000); drawToast(); }
// só o aviso é redesenhado: redesenhar a tela apagaria o que a pessoa está digitando
const drawToast = () => { const el = $('#toast'); if (el) el.innerHTML = toastHtml(); };

/* ============ PIN ============ */
const PIN_OK = /^\d{6,12}$/, PIN_REGRA = 'O PIN precisa ter de 6 a 12 números.';
// tentativas erradas ficam gravadas: recarregar a página não zera a espera
const trava = () => ({ n: 0, ate: 0, ...lerJson(KEY_TRAVA) });
function errouPin() {
  const n = trava().n + 1, espera = n % 5 ? 0 : Math.min(30000 * 2 ** (n / 5 - 1), 15 * 60000); // 30s, 1min, 2min... até 15min
  try { localStorage.setItem(KEY_TRAVA, JSON.stringify({ n, ate: Date.now() + espera })); } catch { /* sem espaço */ }
}
const esperaTxt = () => { const s = Math.ceil((trava().ate - Date.now()) / 1000); return s > 0 ? `Muitas tentativas. Aguarde ${s > 90 ? Math.ceil(s / 60) + ' minutos' : s + ' segundos'}.` : ''; };
/** Abre o cofre. Devolve 'ok', 'pin' ou 'dano'. */
async function abrirDados(pin) {
  const reg = lerJson(KEY);
  if (localStorage.getItem(KEY) !== null) {
    if (!reg?.cab || !reg.d) return 'dano';
    const c = await abrirCofre(pin, reg.cab); if (!c) return 'pin';
    try { S = comPadroes(await decifrar(c, reg.d)); } catch { return 'dano'; }
    cofre = c; localStorage.removeItem(KEY_ANTIGA); return 'ok';
  }
  // versão antiga, sem criptografia: cifra, confere a leitura e só então apaga a cópia aberta
  const v1 = antigo(); if (!v1 || !(await conferePinAntigo(pin, v1.config.pinSalt, v1.config.pinHash))) return 'pin';
  S = comPadroes(v1); delete S.config.pinSalt; delete S.config.pinHash; S.config.pinCurto = !PIN_OK.test(pin);
  cofre = await criarCofre(pin);
  try {
    if (!(await save())) throw new Error('sem espaço');
    const g = lerJson(KEY); if (JSON.stringify(await decifrar(await abrirCofre(pin, g.cab), g.d)) !== JSON.stringify(S)) throw new Error('conferência');
  } catch (e) { cofre = null; S = blank(); localStorage.removeItem(KEY); throw e; } // a cópia antiga continua intacta
  localStorage.removeItem(KEY_ANTIGA); return 'ok';
}
/** Esconde a tela na hora; tira os dados e a chave da memória assim que gravações e envios terminarem. */
function lock() { if (!cofre || ui.locked) return; ui.locked = true; ui.modal = null; ui.msg = null; render(); return limparMemoria(); }
async function limparMemoria() {
  await fila;
  if (!ui.locked || ui.sending || ui.vendoAcesso) return; // quem estiver em andamento chama de novo ao terminar
  cofre = null; S = blank();
}
addEventListener('storage', (e) => { if (e.key === KEY || e.key === null) location.reload(); }); // outra aba gravou: não sobrescrever com dados velhos
const touch = () => { ui.last = Date.now(); };
addEventListener('pointerdown', touch); addEventListener('keydown', touch);
setInterval(() => { if (!ui.locked && cofre && Date.now() - ui.last > S.config.lockMin * 60000) lock(); }, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !ui.locked && cofre && Date.now() - ui.last > S.config.lockMin * 60000) lock(); });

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
  if (await commit(() => Object.assign(S.config, { token, conf, acesso: 'pedir' }))) { ui.acessoErr = ''; drawAcesso(); await verAcesso(); }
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
  if (novo && novo !== S.config.acesso) { S.config.acesso = novo; await save(); if (novo === 'ativo') { toast('Acesso aprovado ✓ Você já pode enviar relatórios.'); ui.listaTent = 0; setTimeout(listaAuto, 500); } }
  drawAcesso(); if (ui.locked) limparMemoria();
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
/** Baixa a lista da secretaria sozinho: logo após a aprovação, ao entrar e depois a cada 6 horas de uso.
 *  Só acrescenta e corrige nomes. Remover pessoas continua pedindo confirmação, no botão. */
async function listaAuto() {
  const c = S.config, velha = !c.listaEm || Date.now() - Date.parse(c.listaEm) > 6 * 3600000;
  if (ui.locked || !cofre || c.demo || c.acesso !== 'ativo' || !velha || ui.baixando || ui.busy || Date.now() - (ui.listaTent || 0) < 300000) return;
  const token = c.token; ui.baixando = true; ui.listaTent = Date.now(); let j = null;
  try { j = await api({ lista: true, code: token }); } catch { ui.listaTent = Date.now() - 270000; /* sem internet: tenta de novo em 30 s */ }
  ui.baixando = false;
  if (!j || ui.locked || ui.busy || S.config.token !== token) return;
  const r = j.ok ? mergeLista(S.dizimistas, j.lista) : null; if (!r) return;
  const ficam = S.dizimistas.filter((d) => d.lista && !r.dizimistas.some((x) => x.id === d.id));
  if (await commit(() => { S.dizimistas = [...r.dizimistas, ...ficam]; S.config.listaEm = new Date().toISOString(); S.config.listaSairam = ficam.length; })) drawLista();
}
// redesenha só as listas: a pessoa pode estar digitando
function drawLista() {
  const a = $('#results'), b = $('#dlist'), i = $('#lista-info'); if (ui.locked) return;
  if (a) a.innerHTML = resultsHtml(); if (b) b.innerHTML = dlistHtml(achar(ui.q)); if (i) i.innerHTML = listaInfo();
}
const listaInfo = () => { const c = S.config; return (c.listaEm ? 'Última atualização: ' + h(new Date(c.listaEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })) + '. ' : '')
  + (c.listaSairam ? `<b>${c.listaSairam} ${c.listaSairam === 1 ? 'pessoa saiu' : 'pessoas saíram'} da lista da secretaria.</b> Toque em Atualizar para remover deste celular.`
    : c.acesso === 'ativo' ? 'A lista é baixada sozinha quando há internet.' : 'A lista é baixada sozinha depois que o administrador aprovar este celular.'); };
const rotina = async () => { if (document.hidden) return; await verAcesso(); await listaAuto(); };
setInterval(rotina, 30000);
document.addEventListener('visibilitychange', rotina);
addEventListener('online', rotina);

/* ============ Roteamento ============ */
const route = () => (location.hash.replace(/^#\/?/, '') || 'missa').split('/');
addEventListener('hashchange', () => { ui.modal = null; ui.q = ''; render(); scrollTo(0, 0); });

/* ============ Peças de interface ============ */
const ICON = {
  missa: '<path d="M12 5v14M5 12h14"/>', diz: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M16 5a3.5 3.5 0 0 1 0 7M18 14c2.2.6 3.5 2.6 3.5 6"/>',
  rel: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>', cfg: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
};
// no lançamento o logo é mais baixo, para sobrar tela
const header = (title, sub) => `<div class="top${title === 'Lançar dízimo' ? ' baixo' : ''}"><img class="logo" src="assets/logo.png" alt="Paróquia Nossa Senhora do Rosário de Fátima, Lucas do Rio Verde - MT"></div><div class="band">${sub ? `<div class="sub">${h(sub)}</div>` : ''}<h1>${h(title)}</h1></div>`;
function nav(cur) {
  const it = [['missa', 'Missa', ICON.missa], ['dizimistas', 'Dizimistas', ICON.diz], ['historico', 'Relatórios', ICON.rel], ['config', 'Ajustes', ICON.cfg]];
  const p = pendentes();
  return `<nav class="tabs" aria-label="Principal">${it.map(([r, t, i]) => `<a href="#/${r}"${cur === r ? ' aria-current="page"' : ''}><svg aria-hidden="true" viewBox="0 0 24 24">${i}</svg>${t}${r === 'historico' && p ? `<span class="badge" aria-label="${p} pendentes">${p}</span>` : ''}</a>`).join('')}</nav>`;
}
const toastHtml = () => (ui.msg ? `<div class="toast${ui.msg.bad ? ' bad' : ''}" role="status">${h(ui.msg.text)}</div>` : '');
const shell = (cur, title, sub, body) => `${header(title, sub)}<main><div id="toast">${toastHtml()}</div><div id="acesso">${acessoHtml()}</div>${S.config.pinCurto ? '<div class="card"><b>Troque o seu PIN</b><br><span class="hint">Ele tem menos de 6 números e protege pouco os dados. Troque em <a href="#/config">Ajustes</a>.</span></div>' : ''}${S.config.demo ? '<div class="card hint">Modo demonstração: os relatórios saem como EXEMPLO. Para uso real, encerre em <a href="#/config">Ajustes</a>.</div>' : ''}${body}</main>${nav(cur)}${modalHtml()}`;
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
  <div class="row"><div class="col"><label for="s-pin">PIN (6 a 12 números)</label><input id="s-pin" class="pin oculto" type="text" inputmode="numeric" maxlength="12" autocomplete="off" spellcheck="false"></div>
  <div class="col"><label for="s-pin2">Repita o PIN</label><input id="s-pin2" class="pin oculto" type="text" inputmode="numeric" maxlength="12" autocomplete="off" spellcheck="false"></div></div>
  <p class="hint"><b>Guarde bem o PIN.</b> Ele protege os dados neste celular e não pode ser recuperado: se esquecer, só dá para apagar tudo e recomeçar. Evite datas e sequências; quanto mais longo, mais seguro.</p>
  <p class="hint">Ao começar, o administrador recebe um pedido com seu nome e telefone. Depois que ele aprovar, este celular pode enviar relatórios.</p>
  <details><summary>Opções de teste e configuração manual</summary><div class="col">
  <label class="item"><input type="checkbox" id="s-demo" class="cbx"><span class="grow">Modo demonstração: carregar 8 dizimistas fictícios, marcar o Excel como exemplo e não pedir acesso</span></label>
  <label for="s-code">Código de acesso manual</label><input id="s-code" autocomplete="off">
  <label for="s-url">Outro endereço de envio</label><input id="s-url" inputmode="url" placeholder="https://script.google.com/macros/s/…/exec"></div></details>
  <div id="s-err" class="err"></div><button class="pri" data-a="setup">Começar</button></div>`;
}
function viewLock() {
  return `<div class="center"><img class="logo" src="assets/logo.png" alt="Paróquia Nossa Senhora do Rosário de Fátima"><h1>Digite o PIN</h1>
  <input id="l-pin" class="pin oculto" type="text" inputmode="numeric" maxlength="12" aria-label="PIN" autocomplete="off" spellcheck="false"><div id="l-err" class="err" role="alert">${h(esperaTxt())}</div><button class="pri" data-a="unlock">Entrar</button><button class="link" data-a="wipe">Esqueci o PIN</button></div>${modalHtml()}`;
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
    const f = { ...g[0], ...exibe(g[0]) }, tot = g.reduce((s, l) => s + l.cents, 0);
    return `<div class="card item"><div class="grow"><b>${h(f.nome)}</b><small>${h(f.codigo)} · ${g.map((l) => `${h(l.mes)}/${l.ano} ${money(l.cents)}`).join(' · ')}</small>${f.pagador ? `<small>Pix enviado por ${h(f.pagador)}</small>` : ''}${f.obs ? `<small>${h(f.obs)}</small>` : ''}${f.conferir ? '<span class="tag warn">Conferir cadastro</span>' : ''}</div>
    <div class="col end"><b>${money(tot)}</b><span class="tag">${h(f.forma)}</span><button class="danger" data-a="delpag" data-id="${h(f.pagId)}" aria-label="Excluir pagamento de ${h(f.nome)}">Excluir</button></div></div>`;
  }).join('');
  return shell('missa', 'Missa de hoje', `Dízimos recebidos · ${isoToBr(m.data)}`, `<details${m.data && m.horario && m.recebidoPor.trim() ? '' : ' open'}><summary><span>${isoToBr(m.data)} · ${h(m.horario)}<br><small>Recebido por ${h(m.recebidoPor)}</small></span><span class="alt">Alterar</span></summary><div class="col"><div class="row"><div class="col"><label for="m-data">Data da missa</label><input id="m-data" type="date" value="${h(m.data)}" data-i="m.data"></div><div class="col"><label for="m-hora">Horário</label><input id="m-hora" type="time" value="${h(m.horario)}" data-i="m.horario"></div></div><div class="col"><label for="m-rec">Recebido por</label><input id="m-rec" maxlength="${LIM.recebidoPor}" value="${h(m.recebidoPor)}" data-i="m.recebidoPor"></div></div></details>
    ${stats(t)}<a class="btn go" href="#/novo">+ Lançar dízimo</a><div class="lbl">Lançamentos da missa</div>${list || '<div class="card hint">Nenhum lançamento ainda. Toque em "+ Lançar dízimo" para começar.</div>'}
    ${m.lancs.length ? '<button class="pri" data-a="finish">Finalizar missa</button>' : '<button class="sec" data-a="semdizimo">Encerrar sem contribuições</button>'}<button class="danger" data-a="cancelmissa">Descartar esta missa</button>`);
}

/* ---- lançamento ---- */
const newDraft = () => ({ dizId: null, avulso: null, ano: new Date().getFullYear(), meses: [], total: '', forma: 'Dinheiro', pagador: '', obs: '', adjust: false, parcels: {} });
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
const achar = (busca) => { const q = semAcento(busca); return S.dizimistas.filter((d) => !q || semAcento(d.nome).includes(q) || semAcento(d.codigo).includes(q)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')); };
const porCodigo = (codigo) => (codigo ? S.dizimistas.find((x) => semAcento(x.codigo) === semAcento(codigo)) : null);
/** Enquanto escreve: se o código (ou o nome inteiro) já está na lista, oferece o cadastro. */
function dicaAvulso() {
  const a = ui.draft.avulso, d = porCodigo(a.codigo) || (a.nome.trim() ? S.dizimistas.find((x) => semAcento(x.nome) === semAcento(a.nome)) : null);
  return d ? `<div class="card item"><div class="grow"><b>${h(d.nome)}</b><small>Código ${h(d.codigo)} · já está na lista</small></div><button class="sec" data-a="pick" data-id="${h(d.id)}">Usar</button></div>` : '';
}
const avulsoHtml = (a) => `<div class="card col"><b>Pessoa fora da lista</b>
  <label for="av-nome">Nome</label><input id="av-nome" maxlength="${LIM.nome}" value="${h(a.nome)}" data-i="av.nome" autocomplete="off">
  <label for="av-cod">Código (se tiver)</label><input id="av-cod" maxlength="20" value="${h(a.codigo)}" data-i="av.codigo" autocomplete="off" placeholder="03/404">
  <div id="av-dica">${dicaAvulso()}</div>
  <span class="hint"><b>Ficha nova, ainda sem código:</b> escreva só o nome.<br><b>Só tem o código:</b> deixe o nome em branco e escreva uma observação.<br>A secretaria recebe o pagamento marcado para conferir o cadastro.</span>
  <button class="sec" data-a="unpick">Buscar na lista</button></div>`;
function resultsHtml() {
  const q = ui.q.trim(), list = q ? achar(q).slice(0, 6) : [], escrever = `<button class="sec" data-a="avulso">Não está na lista? Escrever</button>`;
  return (S.dizimistas.length ? '' : '<div class="card hint">A lista deste celular está vazia. Você pode lançar mesmo assim, escrevendo o nome ou o código.</div>' + (S.config.acesso === 'ativo' && !S.config.demo ? '<button class="sec" data-a="lista">Baixar lista da secretaria</button>' : '')) + list.map((d) => `<button class="card item pickbtn" data-a="pick" data-id="${h(d.id)}"><div class="grow"><b>${h(d.nome)}</b><small>Código ${h(d.codigo)}</small></div></button>`).join('') + (q && S.dizimistas.length && !list.length ? '<div class="card hint">Ninguém encontrado com essa busca.</div>' : '') + escrever;
}
function viewNovo() {
  const m = openMissa(); if (!m) { location.hash = '#/missa'; return ''; }
  const d = ui.draft || (ui.draft = newDraft()), diz = S.dizimistas.find((x) => x.id === d.dizId);
  const anos = [...new Set([new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1, d.ano])].sort();
  const sel = diz
    ? `<div class="card item"><div class="grow"><b>${h(diz.nome)}</b><small>Código ${h(diz.codigo)}${diz.fone ? ' · ' + h(diz.fone) : ''}</small></div><button class="sec" data-a="unpick">Trocar</button></div>`
    : d.avulso ? avulsoHtml(d.avulso)
    : `<div class="col"><label for="busca">Dizimista (nome ou código)</label><input id="busca" type="search" placeholder="Digite para buscar" value="${h(ui.q)}" data-i="busca" autocomplete="off"><div id="results" class="col">${resultsHtml()}</div></div>`;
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
  const list = achar(ui.q);
  return shell('dizimistas', 'Dizimistas', `${S.dizimistas.length} cadastrados`, `<input id="busca2" type="search" placeholder="Buscar por nome ou código" value="${h(ui.q)}" data-i="busca2" aria-label="Buscar dizimista"><div id="dlist" class="col">${dlistHtml(list)}</div>
  ${S.config.demo ? '' : `<button class="pri" data-a="lista">Atualizar lista da secretaria</button><span class="hint" id="lista-info">${listaInfo()}</span>`}
  <a class="btn" href="#/dizimista/novo">+ Novo dizimista</a><a class="btn" href="#/importar">Importar lista</a>`);
}
const dlistHtml = (list) => list.map((d) => `<a class="card item linkcard" href="#/dizimista/${h(d.id)}"><div class="grow"><b>${h(d.nome)}</b><small>Código ${h(d.codigo)}${d.fone ? ' · ' + h(d.fone) : ''}</small></div></a>`).join('') || '<div class="card hint">Nenhum dizimista.</div>';
function viewDizEdit(id) {
  const d = S.dizimistas.find((x) => x.id === id) || { id: '', nome: '', codigo: '', fone: '' };
  return shell('dizimistas', d.id ? 'Editar dizimista' : 'Novo dizimista', '', `${d.lista ? '<p class="hint">Este cadastro vem da lista da secretaria. Para corrigir o nome ou o código de vez, avise a secretaria: a próxima atualização traz de volta o que estiver lá.</p>' : ''}<div class="col"><label for="d-nome">Nome completo</label><input id="d-nome" maxlength="${LIM.nome}" value="${h(d.nome)}"></div>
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
    return `<div class="card col"><div class="item"><div class="grow"><b>${isoToBr(m.data)} · ${h(m.horario)}</b><small>${t.n ? `${t.n} ${t.n === 1 ? 'pagamento' : 'pagamentos'} · ${money(t.total)}` : 'Sem contribuições'} · ${h(m.recebidoPor)}</small></div><span class="tag ${pend ? 'warn' : 'ok'}">${pend ? 'Pendente' : 'Enviado'}</span></div>
    <div class="row">${pend ? `<button class="pri sm" data-a="send" data-id="${m.id}"${ui.sending ? ' disabled' : ''}>${ui.sending === m.id ? 'Enviando…' : 'Enviar'}</button>` : ''}<button class="sec" data-a="dl" data-id="${m.id}">Baixar</button><button class="sec" data-a="share" data-id="${m.id}">Compartilhar</button></div>
    ${pend ? '' : `<button class="danger" data-a="purge" data-id="${m.id}">Apagar do aparelho</button>`}</div>`;
  }).join('');
  return shell('historico', 'Relatórios', pendentes() ? `${pendentes()} pendente(s) de envio` : 'Missas finalizadas', cards || '<div class="card hint">Nenhuma missa finalizada ainda.</div>');
}
function viewFim(id) {
  const m = byId(id); if (!m) { location.hash = '#/historico'; return ''; }
  const r = ui.result?.id === m.id ? ui.result : {}, t = totals(m.lancs), ok = m.status === 'enviada', env = ui.sending === m.id;
  return shell('missa', 'Missa finalizada', `${isoToBr(m.data)} · ${m.horario}`, `${t.n ? stats(t) : `<div class="card"><b>Nenhuma contribuição nesta missa</b>${m.obs ? `<br><span class="hint">${h(m.obs)}</span>` : ''}</div>`}<div class="card col"><b>${env ? 'Enviando o relatório…' : ok ? 'Relatório enviado à secretaria ✓' : 'Relatório guardado, envio pendente'}</b>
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
  <div class="card col"><b>Alterar PIN</b><input id="pin-old" class="pin oculto" type="text" inputmode="numeric" maxlength="12" placeholder="PIN atual" aria-label="PIN atual" autocomplete="off" spellcheck="false"><input id="pin-new" class="pin oculto" type="text" inputmode="numeric" maxlength="12" placeholder="Novo PIN" aria-label="Novo PIN" autocomplete="off" spellcheck="false"><span class="hint">De 6 a 12 números. Se esquecer, os dados não podem ser recuperados.</span><button class="sec" data-a="chpin">Alterar PIN</button></div>
  <div class="card col"><b>Backup</b><span class="hint">Guarda dizimistas e missas, protegidos por uma senha que você escolhe. É a única forma de recuperar os dados se o celular quebrar ou você esquecer o PIN. O Excel baixado ou compartilhado não tem senha.</span><button class="sec" data-a="backup">Baixar backup</button><label class="btn fileb">Restaurar backup<input type="file" accept="application/json" data-c="restore" class="sr"></label></div>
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
  if (ui.locked) html = viewLock();
  else if (!S.config.ready) html = viewSetup();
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
  for (const el of a.querySelectorAll('input:not([type=checkbox]):not([type=file])')) { // tecla do teclado do celular: "OK"/"Buscar"; sem menu de sugestões
    el.enterKeyHint = el.id === 'l-pin' ? 'go' : el.type === 'search' ? 'search' : 'done';
    if (!el.autocomplete && el.id !== 's-nome' && el.id !== 's-fone') el.autocomplete = 'off';
  }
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
  const body = { v: 1, code, coletor: c.coletor, filename: fileNameFor(m), xlsx: b64(bytesOf(m)), missa: { id: m.id, data: m.data, horario: m.horario, recebidoPor: m.recebidoPor, demo: isDemo(m), vazia: !!m.vazia, obs: m.obs || '', lancs: m.lancs.map((l) => ({ pagId: l.pagId, ...exibe(l), conferir: !!l.conferir, mes: l.mes, ano: l.ano, cents: l.cents, forma: l.forma, pagador: l.pagador || '', obs: l.obs || '' })) } };
  try {
    const j = await api(body, 45000);
    if (j.error === 'codigo' && code === S.config.token) { S.config.acesso = 'recusado'; await save(); drawAcesso(); return { ok: false, text: 'Este celular não está liberado para enviar. O relatório está guardado.' }; }
    if (j.ok) { const at = byId(m.id); if (at) { at.status = 'enviada'; at.sentAt = new Date().toISOString(); await save(); } return { ok: true, text: j.duplicate ? 'Este relatório já tinha sido enviado antes.' : '' }; }
    return { ok: false, text: { pendente: 'O administrador ainda não aprovou este celular. O relatório está guardado; toque em Enviar depois da aprovação.', codigo: 'Código de acesso recusado. Confira em Ajustes.', bloqueado: 'Envio bloqueado por tentativas erradas. Tente de novo em alguns minutos.', invalido: 'O relatório foi recusado por conter dados inválidos.' }[j.error] || 'O envio falhou. Tente de novo.' };
  } catch { return { ok: false, text: 'Sem conexão com o envio. O relatório está guardado; toque em Enviar quando houver internet.' }; }
}

/** Envia e mostra o resultado sem atrapalhar, caso a pessoa já esteja em outra tela. */
async function enviar(m) {
  if (ui.sending) return;
  ui.sending = m.id; ui.result = null; const naTela = () => ['fim', 'historico'].includes(route()[0]); if (naTela()) render();
  let r; try { r = await sendMissa(m); } catch (e) { console.error(e); r = { ok: false, text: 'O envio falhou. Tente de novo.' }; }
  ui.sending = null; ui.result = { ...r, id: m.id };
  if (ui.locked) return limparMemoria();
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
    if (!PIN_OK.test(p1)) return err(PIN_REGRA);
    if (p1 !== p2) return err('Os dois PINs não são iguais.');
    const c = S.config; c.coletor = nome; c.scriptUrl = val('s-url').trim(); c.fone = fone; c.code = manual; c.demo = demo; c.ready = true;
    if (c.demo && !S.dizimistas.length) S.dizimistas = SAMPLE.map(([codigo, n, fone]) => ({ id: uid(), codigo, nome: n, fone }));
    ui.busy++; let gravou = false;
    try { cofre = await criarCofre(p1); gravou = await save(); } finally { ui.busy--; }
    if (!gravou) { cofre = null; S = blank(); return err('Não foi possível salvar neste aparelho. Libere espaço ou saia da navegação anônima.'); }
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
    const err = (t) => { const el = $('#l-err'); if (el) el.textContent = t; }, pin = val('l-pin');
    if (ui.busy || !pin) return;
    if (esperaTxt()) return err(esperaTxt());
    err('Abrindo…'); ui.busy++; let r;
    try { await fila; r = await abrirDados(pin); } catch (e) { console.error(e); return err('Não foi possível proteger os dados neste aparelho. Libere espaço e tente de novo. Nada foi perdido.'); } finally { ui.busy--; }
    if (r === 'ok') { localStorage.removeItem(KEY_TRAVA); ui.locked = false; ui.msg = null; touch(); render(); await verAcesso(); return listaAuto(); }
    if (r === 'dano') return err('Os dados deste aparelho estão danificados. Toque em "Esqueci o PIN" para recomeçar e depois restaure um backup.');
    errouPin(); const el = $('#l-pin'); if (el) { el.value = ''; el.focus(); } err(esperaTxt() || 'PIN incorreto.');
  },
  lock,
  async start() {
    const data = val('n-data'), hora = val('n-hora'), rec = val('n-rec').trim();
    if (!data || !hora || !rec) return ($('#n-err').textContent = 'Preencha data, horário e quem está recebendo.');
    if (await commit(() => S.missas.push({ id: uid(), data, horario: hora, recebidoPor: rec, status: 'aberta', lancs: [], createdAt: new Date().toISOString() }))) render();
  },
  cancelmissa() { confirmBox({ title: 'Descartar esta missa?', text: 'Todos os lançamentos desta missa serão apagados.', yes: 'Descartar', no: 'Voltar', run: () => commit(() => { S.missas = S.missas.filter((m) => m.status !== 'aberta'); }) }); },
  delpag(t) { confirmBox({ title: 'Excluir pagamento?', text: 'O pagamento (e todas as suas parcelas) sairá da lista da missa.', yes: 'Excluir', run: () => commit(() => { const m = openMissa(); m.lancs = m.lancs.filter((l) => l.pagId !== t.dataset.id); }) }); },
  semdizimo() {
    const m = openMissa(), erro = validateMissa({ ...m, vazia: true }); if (erro) return toast(erro, true);
    confirmBox({ title: 'Ninguém contribuiu nesta missa?', html: `<p>A secretaria receberá o aviso de que <b>não houve contribuição do dízimo</b> na missa de ${isoToBr(m.data)} às ${h(m.horario)}.</p><label for="vz-obs">Observação (opcional)</label><input id="vz-obs" maxlength="${LIM.obs}"><p class="hint">Depois de encerrar, não dá mais para lançar nesta missa. Se houve dízimo, volte e faça os lançamentos.</p>`, yes: 'Encerrar e avisar', no: 'Voltar', async run() {
      const obs = val('vz-obs').trim();
      if (m.lancs.length || !(await commit(() => Object.assign(m, { status: 'pendente', vazia: true, obs, demo: !!S.config.demo, closedAt: new Date().toISOString() })))) return;
      location.hash = '#/fim/' + m.id; enviar(m);
    } });
  },
  finish() {
    const m = openMissa(), erro = validateMissa(m); if (erro) return toast(erro, true);
    const tt = totals(m.lancs);
    confirmBox({ title: 'Finalizar a missa?', html: `<p>${tt.n} ${tt.n === 1 ? 'pagamento' : 'pagamentos'} · <b>${money(tt.total)}</b><br>Dinheiro ${money(tt.dinheiro)} · Pix ${money(tt.pix)}</p><p class="hint">Depois de finalizar, a lista não pode mais ser alterada. O relatório será enviado à secretaria.</p>`, yes: 'Finalizar e enviar', async run() {
      if (!(await commit(() => Object.assign(m, { status: 'pendente', demo: !!S.config.demo, closedAt: new Date().toISOString() })))) return;
      location.hash = '#/fim/' + m.id; enviar(m); // não espera: a tela mostra "Enviando…"
    } });
  },
  send(t) { return enviar(byId(t.dataset.id)); },
  dl(t) { const m = byId(t.dataset.id); download(bytesOf(m), fileNameFor(m), XLSX_MIME); },
  share(t) { return shareMissa(byId(t.dataset.id)); },
  purge(t) { confirmBox({ title: 'Apagar do aparelho?', text: 'Este relatório já foi enviado e será removido deste celular. Fica só o registro de quais meses cada código já pagou, sem valores, para avisar de mês repetido.', yes: 'Apagar', run() {
    return commit(() => {
      const m = byId(t.dataset.id);
      if (!isDemo(m)) S.historico.push(...m.lancs.map((l) => ({ dizimistaId: l.dizimistaId, codigo: l.codigo, mes: l.mes, ano: l.ano, data: m.data })));
      S.missas = S.missas.filter((x) => x !== m);
    });
  } }); },
  /* lançamento */
  pick(t) { ui.draft.dizId = t.dataset.id; ui.draft.avulso = null; ui.q = ''; render(); }, unpick() { ui.draft.dizId = null; ui.draft.avulso = null; render(); },
  avulso() { const q = ui.q.trim(), cod = /\d/.test(q); ui.draft.avulso = { nome: cod ? '' : q, codigo: cod ? q : '' }; ui.q = ''; render(); $(cod ? '#av-cod' : '#av-nome')?.focus(); },
  mes(t) { const d = ui.draft, m = t.dataset.m; d.meses = d.meses.includes(m) ? d.meses.filter((x) => x !== m) : [...d.meses, m]; d.adjust = false; d.parcels = {}; render(); },
  quick(t) { ui.draft.total = String(t.dataset.v); ui.draft.adjust = false; render(); },
  forma(t) { ui.draft.forma = t.dataset.f; render(); },
  adjust() { const d = ui.draft, c = calc({ ...d, adjust: false }); d.adjust = !d.adjust; d.parcels = {}; if (d.adjust) c.parcels.forEach((p) => { d.parcels[p.mes] = (p.cents / 100).toFixed(2).replace('.', ','); }); render(); },
  cancelnovo() { ui.draft = null; },
  savel() {
    const m = openMissa(), d = ui.draft, c = calc(d), err = (t) => { $('#sv-err').textContent = t; };
    let diz = S.dizimistas.find((x) => x.id === d.dizId), outro = null;
    if (!diz && !d.avulso) return err('Escolha o dizimista ou toque em "Não está na lista?".');
    if (!diz) {
      const nome = d.avulso.nome.replace(/\s+/g, ' ').trim(), codigo = d.avulso.codigo.trim(), da = porCodigo(codigo);
      if (da && (!nome || semAcento(da.nome) === semAcento(nome))) diz = da; // é a pessoa da lista
      else { const e = validateAvulso(nome, codigo, d.obs); if (e) return err(e); diz = { id: uid(), nome, codigo, avulso: true }; outro = da; }
    }
    const conferir = !!diz.avulso || (!!S.config.listaEm && !diz.lista);
    if (!c.meses.length) return err('Escolha pelo menos um mês.');
    if (c.total === null || c.total <= 0) return err('Informe o valor total (ex.: 100 ou 100,50).');
    if (c.fora) return err(`Confira os valores: ${FORA}.`);
    if (m.lancs.length + c.parcels.length > LIM.lancs) return err(`Limite de ${LIM.lancs} lançamentos por missa. Finalize esta e abra outra.`);
    if (!c.ok) return err('Confira os valores de cada mês: a soma precisa ser igual ao total.');
    const quem = exibe(diz).nome;
    const dups = findDuplicates(S.missas.filter((x) => S.config.demo || !x.demo), diz.id, d.ano, c.meses, m.id, diz.codigo, S.historico, diz.nome);
    const lancar = async () => {
      const n = Math.max(0, ...S.missas.flatMap((x) => x.lancs).map((l) => Number(String(l.pagId).slice(1)) || 0)) + 1, pagId = 'P' + String(n).padStart(3, '0');
      const ok = await commit(() => { for (const p of c.parcels) m.lancs.push({ id: uid(), pagId, dizimistaId: diz.id, codigo: diz.codigo, nome: diz.nome, mes: p.mes, ano: d.ano, cents: p.cents, forma: d.forma, pagador: d.forma === 'Pix' ? d.pagador.trim() : '', obs: d.obs.trim(), conferir }); });
      if (!ok) return; // não gravou: o lançamento continua preenchido na tela
      ui.draft = null; location.hash = '#/missa'; toast(`Lançado: ${quem}${diz.avulso && !diz.nome ? ' · código ' + diz.codigo : ''} · ${money(c.total)}`);
    };
    const seguir = () => {
     if (dups.length) {
      const txt = dups.map((x) => `${x.mes}/${x.ano}${x.mesma ? ' (nesta missa)' : ` (missa de ${isoToBr(x.data)})`}`).join(', ');
      return confirmBox({ title: 'Mês já lançado', text: `${quem}${diz.codigo ? ` (${diz.codigo})` : ''} já tem lançamento em: ${txt}. Lançar mesmo assim?`, yes: 'Lançar mesmo assim', no: 'Voltar', run: lancar });
     }
     return lancar();
    };
    if (outro) return confirmBox({ title: 'Código de outra pessoa', text: `Na lista, o código ${outro.codigo} é de ${outro.nome}, mas você escreveu ${diz.nome}. Confira o código. Se estiver certo, lance assim mesmo: a secretaria vai conferir.`, yes: 'Lançar assim mesmo', no: 'Voltar e corrigir', run: seguir });
    return seguir();
  },
  /* dizimistas */
  async lista() {
    if (S.config.acesso !== 'ativo') return toast('Este celular ainda não foi aprovado pelo administrador. Veja em Ajustes.', true);
    const token = S.config.token; let j; ui.busy++; toast('Baixando a lista…');
    try { j = await api({ lista: true, code: token }); } catch { return toast('Não consegui baixar a lista. Confira a internet. Nada foi alterado.', true); } finally { ui.busy--; }
    if (ui.locked || S.config.token !== token) return; // bloqueou enquanto baixava
    const r = j.ok ? mergeLista(S.dizimistas, j.lista) : null;
    if (!r) return toast({ codigo: 'Este celular não está liberado. Fale com o administrador.', sem_lista: 'A secretaria ainda não configurou a lista.' }[j.error] || 'A lista da secretaria está com problema. Nada foi alterado. Avise o administrador.', true);
    const aplicar = async () => {
      const f = mergeLista(S.dizimistas, j.lista);
      if (!(await commit(() => { S.dizimistas = f.dizimistas; S.config.listaEm = new Date().toISOString(); S.config.listaSairam = 0; }))) return;
      render(); toast(`Lista atualizada ✓ ${j.lista.length} na lista: ${f.novos} novos, ${f.mudaram} com nome corrigido, ${f.sairam.length} removidos.${j.ignorados ? ` Atenção: ${j.ignorados} linha(s) da planilha com erro ou código repetido. Avise a secretaria.` : ''}`);
    };
    if (!r.sairam.length) return aplicar();
    ui.msg = null; const n = r.sairam.length;
    confirmBox({ title: 'Remover dizimistas?', text: `${n} ${n === 1 ? 'pessoa não está mais' : 'pessoas não estão mais'} na lista da secretaria e ${n === 1 ? 'sairá' : 'sairão'} deste celular: ${r.sairam.slice(0, 5).join(', ')}${n > 5 ? '…' : ''}. Os lançamentos já feitos continuam.`, yes: 'Atualizar', no: 'Voltar', run: aplicar });
  },
  async savediz(t) {
    const d = { nome: val('d-nome').trim(), codigo: val('d-cod').trim(), fone: val('d-fone').trim() }, id = t.dataset.id, e = validateDizimista(d, S.dizimistas, id);
    if (e) return ($('#d-err').textContent = e);
    if (!(await commit(() => { if (id) Object.assign(S.dizimistas.find((x) => x.id === id), d); else S.dizimistas.push({ id: uid(), ...d }); }))) return;
    location.hash = '#/dizimistas';
  },
  deldiz(t) { confirmBox({ title: 'Excluir dizimista?', text: 'Lançamentos antigos continuam nos relatórios.', yes: 'Excluir', async run() { if (await commit(() => { S.dizimistas = S.dizimistas.filter((x) => x.id !== t.dataset.id); })) location.hash = '#/dizimistas'; } }); },
  async import() {
    const rows = parseImport(val('imp')); if (!rows.length) return ($('#imp-err').textContent = 'Nenhuma linha válida. Use: código;nome;telefone');
    let add = 0; if (!(await commit(() => { for (const r of rows) { if (validateDizimista(r, S.dizimistas, '')) continue; S.dizimistas.push({ id: uid(), ...r }); add++; } }))) return;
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
    const o = val('pin-old'), n = val('pin-new'); if (!PIN_OK.test(n)) return toast(PIN_REGRA, true);
    if (esperaTxt()) return toast(esperaTxt(), true);
    ui.busy++; toast('Alterando…');
    try {
      await fila; const anterior = cofre, novo = await trocarSegredo(o, n, anterior.cab);
      if (!novo) { errouPin(); return toast('PIN atual incorreto.', true); }
      const curto = S.config.pinCurto; cofre = novo; S.config.pinCurto = false;
      if (!(await save())) { cofre = anterior; S.config.pinCurto = curto; return; }
    } finally { ui.busy--; }
    localStorage.removeItem(KEY_TRAVA); render(); toast('PIN alterado ✓ Use o novo a partir de agora.');
  },
  backup() {
    confirmBox({ title: 'Senha do backup', html: `<p>Escolha uma senha com 8 ou mais letras e números, diferente do PIN. Sem ela, <b>ninguém consegue abrir o backup</b>, nem o administrador.</p><label for="bk1">Senha</label><input id="bk1" type="password" autocomplete="new-password"><label for="bk2">Repita a senha</label><input id="bk2" type="password" autocomplete="new-password">`, yes: 'Baixar backup', async run() {
      const s1 = val('bk1'), s2 = val('bk2');
      if (s1.length < 8 || s1 !== s2) { toast(s1.length < 8 ? 'A senha do backup precisa ter 8 ou mais caracteres.' : 'As duas senhas não são iguais.', true); return A.backup(); }
      toast('Protegendo o backup…');
      download(await fecharBackup(s1, { app: 'dizimo', v: 1, at: new Date().toISOString(), dizimistas: S.dizimistas, missas: S.missas, historico: S.historico }), `Backup dizimo ${todayIso()}.json`, 'application/json');
      toast('Backup baixado ✓ Guarde a senha em lugar seguro.');
    } });
  },
  enddemo() {
    confirmBox({ title: 'Encerrar demonstração?', text: 'Os dizimistas fictícios serão removidos e as próximas missas serão reais. Missas já finalizadas continuam como exemplo.' + (openMissa() ? ' Atenção: a missa aberta passa a ser real. Se ela for um teste, volte e descarte-a antes.' : ''), yes: 'Encerrar demonstração', no: 'Voltar', async run() {
      if (!(await commit(() => {
        for (const m of S.missas) if (m.status !== 'aberta') m.demo ??= true;
        S.dizimistas = S.dizimistas.filter((d) => !SAMPLE.some(([codigo, nome]) => d.codigo === codigo && d.nome === nome));
        S.config.demo = false;
      }))) return;
      ui.draft = null; toast('Demonstração encerrada ✓');
    } });
  },
  install() { ui.installEvt?.prompt(); },
  wipe() { confirmBox({ title: 'Apagar tudo?', text: `${ui.locked ? 'Sem o PIN, os dados não podem ser recuperados. A saída é apagar tudo e recomeçar; depois você pode restaurar um backup. ' : ''}Remove dizimistas, missas, PIN e configurações deste aparelho. Missas ainda não enviadas serão perdidas, e será preciso pedir acesso de novo.`, yes: 'Apagar tudo', async run() {
    cofre = null; await fila; for (const k of [KEY, KEY_ANTIGA, KEY_TRAVA]) localStorage.removeItem(k);
    S = blank(); ui.draft = null; ui.locked = false; location.hash = '#/missa';
  } }); },
  'modal-x'(t, e) { if (e.target === t) ui.modal = null, render(); }, 'modal-no'() { ui.modal = null; render(); },
  async 'modal-yes'() { const m = ui.modal; if (!m) return; ui.modal = null; await m.run?.(); render(); },
};
const SAMPLE = [['03/404', 'Maria A. Souza', '(65) 99999-0001'], ['05/112', 'José C. Lima', '(65) 99999-0002'], ['02/087', 'Teresa B. Alves', '(65) 99999-0003'], ['07/230', 'Paulo R. Ramos', '(65) 99999-0004'], ['01/015', 'Ana Paula Ferreira', '(65) 99999-0005'], ['04/178', 'Carlos E. Nogueira', '(65) 99999-0006'], ['06/301', 'Helena M. Duarte', '(65) 99999-0007'], ['08/056', 'Antônio J. Barros', '(65) 99999-0008']];

const NO_REDRAW = new Set(['semdizimo', 'lista', 'avulso', 'setup', 'unlock', 'start', 'savel', 'savediz', 'import', 'finish', 'send', 'ping', 'chpin', 'lock', 'modal-yes', 'modal-x', 'modal-no', 'cancelnovo', 'delpag', 'cancelmissa', 'purge', 'deldiz', 'wipe', 'enddemo', 'acesso-ver', 'acesso-pedir', 'qrpng']);
document.addEventListener('click', async (e) => {
  if (digitando() && !e.target.closest('input,textarea,label')) document.activeElement.blur(); // tocou fora do campo: fecha o teclado
  const t = e.target.closest('[data-a]'); const a = t?.dataset.a; if (!A[a] || ui.busy) return; // ocupado gravando: ignora toque repetido
  try { await A[a](t, e); } catch (err) { console.error(err); toast('Algo deu errado. Tente de novo.', true); return; }
  if (!NO_REDRAW.has(a)) render();
});
/* ---- teclado do celular: fecha quando a pessoa termina de digitar ---- */
const digitando = () => document.activeElement?.matches?.('input:not([type=checkbox]):not([type=file]),textarea');
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT' || e.target.id === 'l-pin') return;
  const unico = e.target.id === 'busca' && document.querySelectorAll('#results [data-a=pick]');
  e.target.blur(); if (unico && unico.length === 1) unico[0].click(); // só uma pessoa encontrada: já escolhe
});
// fechou o teclado pelo botão voltar: solta o campo, senão o teclado reabre no próximo toque
let alturaVv = window.visualViewport?.height;
window.visualViewport?.addEventListener('resize', () => { const a = visualViewport.height; if (visualViewport.scale === 1 && a - alturaVv > 120 && digitando()) document.activeElement.blur(); alturaVv = a; });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'l-pin') A.unlock(); if (e.key === 'Escape' && ui.modal) { ui.modal = null; render(); } });

const setPath = (path, v) => { const [a, b] = path.split('.'); if (a === 'm') { const m = openMissa(); if (m) m[b] = v; } if (a === 'c') S.config[b] = v; save(); };
document.addEventListener('input', (e) => {
  const t = e.target.closest('[data-i]'); if (!t) return; const k = t.dataset.i;
  if (k === 'busca') { ui.q = t.value; $('#results').innerHTML = resultsHtml(); }
  else if (k === 'busca2') { ui.q = t.value; $('#dlist').innerHTML = dlistHtml(achar(ui.q)); }
  else if (k === 'av.nome' || k === 'av.codigo') { ui.draft.avulso[k.slice(3)] = t.value; $('#av-dica').innerHTML = dicaAvulso(); }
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
    const texto = await file.text().catch(() => ''); t.value = '';
    if (!backupCifrado(texto)) return confirmaRestauro(parseBackup(texto)); // backup antigo, sem senha
    confirmBox({ title: 'Senha do backup', html: '<label for="bk">Digite a senha usada ao criar o backup</label><input id="bk" type="password" autocomplete="off">', yes: 'Abrir', async run() {
      const senha = val('bk'); toast('Abrindo…');
      const j = await abrirBackup(senha, texto); if (!j) return toast('Senha incorreta ou arquivo danificado. Nada foi alterado.', true);
      ui.msg = null; confirmaRestauro(parseBackup(JSON.stringify(j)));
    } });
  }
});
function confirmaRestauro(b) {
    if (!b) return toast('Arquivo de backup inválido. Nada foi alterado.', true);
    const aberta = openMissa(), pend = pendentes();
    confirmBox({ title: 'Substituir os dados deste aparelho?', html: `<p>O backup tem <b>${b.dizimistas.length}</b> dizimistas e <b>${b.missas.length}</b> missas.<br>Hoje o aparelho tem <b>${S.dizimistas.length}</b> dizimistas e <b>${S.missas.length}</b> missas, que serão apagados.</p>${aberta ? `<p class="err">Há uma missa aberta com ${totals(aberta.lancs).n} pagamento(s). Ela será perdida.</p>` : ''}${pend ? `<p class="err">Há ${pend} relatório(s) ainda não enviados. Eles serão perdidos.</p>` : ''}`, yes: 'Substituir tudo', async run() {
      if (await commit(() => Object.assign(S, b))) { ui.draft = null; toast('Backup restaurado ✓'); }
    } });
}

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ui.installEvt = e; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
