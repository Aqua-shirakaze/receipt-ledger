// .xlsx(zip)の中の、指定したセルだけを読み書きする。ほかの書式・数式・シートには触らない
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

function unzip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('xlsxとして読めません');
  const files = new Map();
  for (let i = 0, at = buf.readUInt32LE(end + 16); i < buf.readUInt16LE(end + 10); i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('xlsxとして読めません');
    const [nameLen, extraLen, noteLen] = [28, 30, 32].map((o) => buf.readUInt16LE(at + o));
    const local = buf.readUInt32LE(at + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    files.set(buf.toString('utf8', at + 46, at + 46 + nameLen), {
      method: buf.readUInt16LE(at + 10), crc: buf.readUInt32LE(at + 16), size: buf.readUInt32LE(at + 24),
      data: buf.subarray(start, start + buf.readUInt32LE(at + 20)),
    });
    at += 46 + nameLen + extraLen + noteLen;
  }
  return files;
}

function zip(files) {
  const parts = [];
  const index = [];
  let at = 0;
  for (const [name, f] of files) {
    const n = Buffer.from(name);
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(20, 6);
    h.writeUInt16LE(0x800, 8); // 名前はUTF-8
    h.writeUInt16LE(f.method, 10);
    h.writeUInt16LE(0x21, 14); // 日付 1980-01-01
    h.writeUInt32LE(f.crc, 16);
    h.writeUInt32LE(f.data.length, 20);
    h.writeUInt32LE(f.size, 24);
    h.writeUInt16LE(n.length, 28);
    h.writeUInt32LE(at, 42);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), h.subarray(6, 32), n]);
    parts.push(local, f.data);
    index.push(h, n);
    at += local.length + f.data.length;
  }
  const dir = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => (name ? NAMED[name] ?? all : String.fromCodePoint(hex ? parseInt(hex, 16) : +dec)));
// XMLに入れられない制御文字は取り除く
const escape = (s) => s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const textOf = (xml) => unescape([...xml.replace(/<rPh\b.*?<\/rPh>/gs, '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));

const toNumber = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const toLetters = (n) => (n > 26 ? toLetters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));
function parseRange(range) {
  const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
  return { left: toNumber(m[1]), top: +m[2], right: toNumber(m[3]), bottom: +m[4] };
}
const ROW = /<row\b([^>]*?)(?:\/>|>(.*?)<\/row>)/gs;
const cellsOf = (row) => [...(row ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)].map((m) => ({ col: toNumber(/[A-Z]+/.exec(attr(m[1], 'r'))[0]), attrs: m[1], body: m[2] ?? '' }));

export function openBook(buf) {
  const files = unzip(buf);
  const get = (name) => {
    const f = files.get(name);
    return f ? (f.method === 8 ? inflateRawSync(f.data) : f.data).toString('utf8') : '';
  };
  const put = (name, text) => {
    const raw = Buffer.from(text);
    files.set(name, { method: 8, crc: crc32(raw), size: raw.length, data: deflateRawSync(raw) });
  };
  const sheetFile = (sheet) => {
    const tag = [...get('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]).find((t) => unescape(attr(t, 'name')) === sheet);
    const rel = tag && [...get('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => attr(t, 'Id') === attr(tag, 'r:id'));
    if (!rel) throw new Error(`シート「${sheet}」がありません`);
    const target = attr(rel, 'Target');
    return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  };

  return {
    // 範囲の値を、行ごとの配列で返す(空のセルは '')
    read(sheet, range) {
      const { left, top, right, bottom } = parseRange(range);
      const shared = [...get('xl/sharedStrings.xml').matchAll(/<si\b[^>]*?(?:\/>|>(.*?)<\/si>)/gs)].map((m) => m[1] ?? '');
      const out = [];
      for (const m of get(sheetFile(sheet)).matchAll(ROW)) {
        const r = +attr(m[1], 'r');
        if (r < top || r > bottom) continue;
        while (out.length <= r - top) out.push(Array(right - left + 1).fill(''));
        for (const { col, attrs, body } of cellsOf(m[2])) {
          if (col < left || col > right) continue;
          const type = attr(attrs, 't');
          const v = /<v[^>]*>([^<]*)<\/v>/.exec(body)?.[1];
          out[r - top][col - left] = type === 'inlineStr' ? textOf(body) : v === undefined ? '' : type === 's' ? textOf(shared[+v]) : type ? unescape(v) : Number(v);
        }
      }
      return out;
    },
    // null のセルは変えない。数式のあるセルは数式を残し、計算結果だけを入れる
    write(sheet, range, values) {
      const { left, top } = parseRange(range);
      const name = sheetFile(sheet);
      const todo = new Map(values.map((v, i) => [top + i, v]));
      const xml = get(name).replace(ROW, (all, attrs, body) => {
        const r = +attr(attrs, 'r');
        const row = todo.get(r);
        if (!row) return all;
        todo.delete(r);
        const cells = new Map(cellsOf(body).map((c) => [c.col, c]));
        row.forEach((v, i) => {
          if (v === null) return;
          const col = left + i;
          const old = cells.get(col);
          const style = old && attr(old.attrs, 's');
          const f = /<f\b[^>]*?(?:\/>|>.*?<\/f>)/s.exec(old?.body ?? '')?.[0] ?? '';
          const number = typeof v === 'number';
          cells.set(col, {
            col,
            attrs: ` r="${toLetters(col)}${r}"${style ? ` s="${style}"` : ''}${number ? '' : ` t="${f ? 'str' : 'inlineStr'}"`}`,
            body: f || number ? `${f}<v>${number ? v : escape(v)}</v>` : `<is><t xml:space="preserve">${escape(v)}</t></is>`,
          });
        });
        const inner = [...cells.values()].sort((a, b) => a.col - b.col).map((c) => (c.body ? `<c${c.attrs}>${c.body}</c>` : `<c${c.attrs}/>`)).join('');
        return `<row${attrs}>${inner}</row>`;
      });
      if (todo.size) throw new Error(`書き込む行がシートにありません: ${[...todo.keys()]}`);
      put(name, xml);
      // 次にExcelで開いたとき、合計などをすべて計算し直させる
      put('xl/workbook.xml', get('xl/workbook.xml').replace(/<calcPr\b[^>]*?(?=\/?>)/, (t) => `${t.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"`));
    },
    toBuffer: () => zip(files),
  };
}
