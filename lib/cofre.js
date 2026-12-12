// Cofre: cifra os dados do aparelho e os backups. Só usa a criptografia do próprio navegador (WebCrypto).
//   PIN ou senha --PBKDF2--> chave que abre o cofre --AES-GCM--> chave dos dados --AES-GCM--> dados
// Trocar o PIN só refaz o "cabeçalho" (cab); a chave dos dados continua a mesma.
const ITER = 600000, ITER_MIN = 100000, ITER_MAX = 2000000;
const enc = new TextEncoder(), dec = new TextDecoder();

export const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));

async function pbkdf2(segredo, salt, iterations) {
  const k = await crypto.subtle.importKey('raw', enc.encode(segredo), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, k, 256));
}
const aes = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function fechar(key, bytes, rotulo) {
  const iv = rnd(12); // sempre novo: nunca repetir com a mesma chave
  return { iv: b64(iv), ct: b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(rotulo) }, key, bytes))) };
}
const abrir = async (key, c, rotulo) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(c.iv), additionalData: enc.encode(rotulo) }, key, unb64(c.ct)));

async function embrulhar(segredo, raw) {
  const salt = rnd(16);
  return { salt: b64(salt), it: ITER, ...(await fechar(await aes(await pbkdf2(segredo, salt, ITER)), raw, 'dizimo:chave')) };
}
/** Chave dos dados em bytes, ou null se o PIN/senha estiver errado. */
async function desembrulhar(segredo, cab) {
  if (!Number.isInteger(cab?.it) || cab.it < ITER_MIN || cab.it > ITER_MAX) return null;
  try { return await abrir(await aes(await pbkdf2(segredo, unb64(cab.salt), cab.it)), cab, 'dizimo:chave'); } catch { return null; }
}

/** Cria um cofre novo: { key, cab }. Só o cab é guardado. */
export async function criarCofre(segredo) { const raw = rnd(32); return { key: await aes(raw), cab: await embrulhar(segredo, raw) }; }
/** Abre um cofre: { key, cab }, ou null se o segredo estiver errado. */
export async function abrirCofre(segredo, cab) { const raw = await desembrulhar(segredo, cab); return raw && { key: await aes(raw), cab }; }
/** Troca o PIN: novo { key, cab }, ou null se o atual estiver errado. */
export async function trocarSegredo(atual, novo, cab) { const raw = await desembrulhar(atual, cab); return raw && { key: await aes(raw), cab: await embrulhar(novo, raw) }; }

/** Cifra um objeto. A cópia dos dados é tirada na hora da chamada. */
export const cifrar = (cofre, obj) => fechar(cofre.key, enc.encode(JSON.stringify(obj)), 'dizimo:dados');
/** Decifra; lança erro se os dados foram alterados ou danificados. */
export const decifrar = async (cofre, c) => JSON.parse(dec.decode(await abrir(cofre.key, c, 'dizimo:dados')));

/** Backup com senha própria, em texto pronto para virar arquivo. */
export async function fecharBackup(senha, obj) { const c = await criarCofre(senha); return JSON.stringify({ app: 'dizimo', v: 2, cab: c.cab, d: await cifrar(c, obj) }); }
export const backupCifrado = (texto) => { try { const j = JSON.parse(texto); return j?.app === 'dizimo' && j.v === 2 && !!j.cab && !!j.d; } catch { return false; } };
/** Conteúdo do backup, ou null se a senha estiver errada ou o arquivo, danificado. */
export async function abrirBackup(senha, texto) {
  try { const j = JSON.parse(texto), c = await abrirCofre(senha, j.cab); return c && await decifrar(c, j.d); } catch { return null; }
}

/** Confere o PIN do formato antigo (0.1.5 e anteriores), usado só para migrar. */
export async function conferePinAntigo(pin, salt, hash) { return b64(await pbkdf2(pin, unb64(salt), 150000)) === hash; }
