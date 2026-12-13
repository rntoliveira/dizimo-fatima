// Gerador mínimo de .xlsx, sem dependências de terceiros (zip "store" + XML).
// Células de texto são sempre texto (inlineStr): nenhum valor digitado vira fórmula.
import { MESES, buildReport, refText, isoToBr } from './logic.js';

const enc = new TextEncoder();
const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]))
  // remove caracteres de controle inválidos em XML
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

// ---------- ZIP (store) ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function zip(files) {
  const chunks = [], central = []; let offset = 0;
  const u16 = (v) => [v & 255, (v >> 8) & 255];
  const u32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
  for (const [name, text] of files) {
    const nameB = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const head = Uint8Array.from([0x50, 0x4b, 3, 4, 20, 0, 0, 8, 0, 0, 0, 0, 0x21, 0, ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameB.length), 0, 0]);
    chunks.push(head, nameB, data);
    central.push(Uint8Array.from([0x50, 0x4b, 1, 2, 20, 0, 20, 0, 0, 8, 0, 0, 0, 0, 0x21, 0, ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameB.length), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...u32(offset)]), nameB);
    offset += head.length + nameB.length + data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0), n = files.length;
  const end = Uint8Array.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(n), ...u16(n), ...u32(cdSize), ...u32(offset), 0, 0]);
  const all = [...chunks, ...central, end], out = new Uint8Array(all.reduce((s, c) => s + c.length, 0));
  let p = 0; for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}

// ---------- Planilha ----------
const col = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

// estilos (índice em cellXfs)
export const S = { def: 0, head: 1, brl: 2, date: 3, time: 4, bold: 5, totBrl: 6, center: 7, title: 8, note: 9, box: 10, tint: 11, boxCenter: 12, warn: 13, boxBold: 14, boxBrl: 15 };

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="&quot;R$&quot; #,##0.00;(&quot;R$&quot; #,##0.00);-"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/><numFmt numFmtId="166" formatCode="hh:mm"/></numFmts>
<fonts count="7">
<font><sz val="10"/><name val="Arial"/></font>
<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
<font><b/><sz val="10"/><name val="Arial"/></font>
<font><b/><sz val="14"/><color rgb="FF004623"/><name val="Arial"/></font>
<font><i/><sz val="9"/><color rgb="FF4A5E52"/><name val="Arial"/></font>
<font><b/><sz val="9"/><color rgb="FFB4531F"/><name val="Arial"/></font>
<font><b/><sz val="12"/><color rgb="FF004623"/><name val="Arial"/></font>
</fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF004623"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE8F2EB"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFBFD6C8"/></left><right style="thin"><color rgb="FFBFD6C8"/></right><top style="thin"><color rgb="FFBFD6C8"/></top><bottom style="thin"><color rgb="FFBFD6C8"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="16">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="6" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
<xf numFmtId="164" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** Célula: {v, s, f} — v número ou texto; f fórmula opcional (v = valor em cache). */
function cellXml(ref, c) {
  const s = c.s ? ` s="${c.s}"` : '';
  if (c.v === null || c.v === undefined || c.v === '') return c.s ? `<c r="${ref}"${s}/>` : '';
  const f = c.f ? `<f>${esc(c.f)}</f>` : '';
  if (typeof c.v === 'number') return `<c r="${ref}"${s}>${f}<v>${c.v}</v></c>`;
  if (c.f) return `<c r="${ref}"${s} t="str">${f}<v>${esc(c.v)}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`;
}

function sheetXml({ cols, rows, freeze, filter, landscape }) {
  const colsXml = cols ? `<cols>${cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const pane = freeze ? (() => {
    const m = /^([A-Z]+)(\d+)$/.exec(freeze); const xs = m[1].charCodeAt(0) - 65, ys = Number(m[2]) - 1;
    return `<pane${xs ? ` xSplit="${xs}"` : ''}${ys ? ` ySplit="${ys}"` : ''} topLeftCell="${freeze}" activePane="${xs && ys ? 'bottomRight' : ys ? 'bottomLeft' : 'topRight'}" state="frozen"/>`;
  })() : '';
  const data = rows.map((r, ri) => {
    const cells = r.cells.map((c, ci) => (c ? cellXml(col(ci) + (ri + 1), c) : '')).join('');
    return `<row r="${ri + 1}"${r.h ? ` ht="${r.h}" customHeight="1"` : ''}>${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0">${pane}</sheetView></sheetViews>${colsXml}<sheetData>${data}</sheetData>${filter ? `<autoFilter ref="${filter}"/>` : ''}<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

const serial = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5); };
const frac = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return (h * 60 + m) / 1440; };

/** Gera o relatório de uma missa e devolve os bytes do .xlsx. */
export function buildXlsx(missa) {
  const R = buildReport(missa), n = R.pagamentos.length, last = Math.max(n, 1) + 1;
  const reais = (c) => c / 100;
  const rg = (c) => `Pagamentos!$${c}$2:$${c}$${last}`;

  // --- Pagamentos: uma linha por valor recebido (bate com o extrato do Pix e o dinheiro contado)
  const head = ['Nº', 'Código', 'Dizimista', 'Valor recebido (R$)', 'Forma', 'Quem enviou o Pix', 'Referente a', 'Observação', 'Cadastro'];
  const pRows = [{ h: 26, cells: head.map((t) => ({ v: t, s: S.head })) }];
  for (const p of R.pagamentos) {
    pRows.push({ cells: [
      { v: p.pagId, s: S.boxCenter }, { v: p.codigo, s: S.boxCenter }, { v: p.nome, s: S.box }, { v: reais(p.cents), s: S.boxBrl }, { v: p.forma, s: S.boxCenter },
      { v: p.forma === 'Pix' ? p.pagador || p.nome : '', s: S.box }, { v: refText(p.itens), s: S.box }, { v: p.obs, s: S.box }, { v: p.conferir ? 'CONFERIR' : '', s: S.boxBold },
    ] });
  }
  const sPag = { cols: [8, 10, 26, 18, 11, 24, 48, 34, 13], rows: pRows, freeze: 'A2', filter: `A1:I${last}` };

  // --- Grade (uma aba por ano de referência)
  const grades = R.grades.map(({ ano, pessoas }) => {
    const nome = R.grades.length > 1 ? `Grade ${ano}` : 'Grade';
    const gRows = [];
    gRows.push({ cells: [{ v: 'PARÓQUIA NOSSA SENHORA DO ROSÁRIO DE FÁTIMA · PASTORAL DO DÍZIMO', s: S.title }] });
    gRows.push({ cells: [{ v: 'Quanto vai para cada mês, por dizimista (somente esta missa). Use para lançar na ficha.', s: S.note }] });
    gRows.push({ cells: [{ v: 'Ano:', s: S.bold }, { v: String(ano), s: S.bold }] });
    gRows.push({ h: 20, cells: ['CÓDIGO', 'NOME', ...MESES.map((m) => m.toUpperCase()), 'TOTAL'].map((t) => ({ v: t, s: S.head })) });
    const sums = Array(14).fill(0);
    pessoas.forEach((p, i) => {
      const r = 5 + i; const cells = [{ v: p.codigo, s: S.boxCenter }, { v: p.nome, s: S.box }];
      let rowTotal = 0;
      MESES.forEach((m, j) => {
        const cents = R.lancs.filter((l) => l.chave === p.chave && l.mes === m && l.ano === ano).reduce((s, l) => s + l.cents, 0);
        sums[j] += cents; rowTotal += cents;
        cells.push({ v: reais(cents), s: S.brl });
      });
      cells.push({ v: reais(rowTotal), s: S.boxBrl, f: `SUM(C${r}:O${r})` });
      gRows.push({ cells });
    });
    const lastP = 4 + pessoas.length, tr = lastP + 1;
    const total = sums.slice(0, 13).reduce((a, b) => a + b, 0);
    gRows.push({ cells: [null, { v: 'TOTAL', s: S.tint }, ...sums.slice(0, 13).map((c, j) => ({ v: reais(c), s: S.totBrl, f: `SUM(${col(2 + j)}5:${col(2 + j)}${lastP})` })), { v: reais(total), s: S.totBrl, f: `SUM(P5:P${lastP})` }] });
    return { nome, total, ref: `'${nome}'!P${tr}`, sheet: { cols: [10, 24, ...Array(13).fill(11), 13], rows: gRows, freeze: 'C5' } };
  });

  // --- Resumo
  const ok = grades.reduce((s, g) => s + g.total, 0) === R.tot.total;
  const sResumo = { cols: [28, 46], rows: [
    { cells: [{ v: 'Relatório de dízimo · fechamento de missa', s: S.title }] },
    { cells: [{ v: 'Paróquia Nossa Senhora do Rosário de Fátima · Lucas do Rio Verde - MT', s: S.note }] },
    { cells: [{ v: [missa.demo && 'EXEMPLO COM DADOS FICTÍCIOS', !n && 'NENHUMA CONTRIBUIÇÃO DO DÍZIMO NESTA MISSA' + (missa.obs ? ' · ' + missa.obs : '')].filter(Boolean).join(' · '), s: S.warn }] },
    { cells: [] },
    { cells: [{ v: 'Data da missa', s: S.tint }, { v: serial(missa.data), s: S.date }] },
    { cells: [{ v: 'Horário', s: S.tint }, { v: frac(missa.horario), s: S.time }] },
    { cells: [{ v: 'Recebido por', s: S.tint }, { v: missa.recebidoPor, s: S.box }] },
    { cells: [{ v: 'Pagamentos recebidos', s: S.tint }, { v: n, s: S.boxCenter, f: `COUNTA(${rg('A')})` }] },
    { cells: [{ v: 'Total em dinheiro', s: S.tint }, { v: reais(R.tot.dinheiro), s: S.brl, f: `SUMIFS(${rg('D')},${rg('E')},"Dinheiro")` }] },
    { cells: [{ v: 'Total em Pix', s: S.tint }, { v: reais(R.tot.pix), s: S.brl, f: `SUMIFS(${rg('D')},${rg('E')},"Pix")` }] },
    { cells: [{ v: 'Total geral', s: S.tint }, { v: reais(R.tot.total), s: S.totBrl, f: `SUM(${rg('D')})` }] },
    { cells: [{ v: 'Conferência com a grade', s: S.tint }, !n ? { v: 'Sem contribuições nesta missa', s: S.box } : { v: ok ? 'OK: grade confere com os pagamentos' : 'DIVERGENTE: conferir pagamentos', s: S.box, f: `IF(ROUND(${grades.map((g) => g.ref).join('+')}-B11,2)=0,"OK: grade confere com os pagamentos","DIVERGENTE: conferir pagamentos")` }] },
    { cells: [{ v: 'Gerado por', s: S.tint }, { v: missa.coletor || '', s: S.box }] },
    { cells: [{ v: 'Cadastros a conferir', s: S.tint }, { v: R.pagamentos.filter((p) => p.conferir).length, s: S.boxCenter, f: `COUNTIF(${rg('I')},"CONFERIR")` }] },
    { cells: [{ v: 'CONFERIR = pessoa escrita à mão ou fora da lista da secretaria (ficha nova, S/C = sem código). Filtre a coluna Cadastro na aba Pagamentos.', s: S.note }] },
    { cells: [{ v: 'Abas: Pagamentos (uma linha por valor recebido, para conferir com o extrato e o dinheiro) e Grade (nome × mês, para a ficha; uma por ano de referência).', s: S.note }] },
  ] };

  const sheets = [['Resumo', sResumo], ['Pagamentos', sPag], ...grades.map((g) => [g.nome, g.sheet])];
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map(([nm], i) => `<sheet name="${esc(nm)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES],
    ...sheets.map(([, s], i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ];
  return zip(files);
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export { isoToBr };
