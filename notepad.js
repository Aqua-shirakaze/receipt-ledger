// このPCのフォルダに、メモ帳で開けるタブ区切りの台帳を置く。行と列の位置は台帳(.xlsx)の「集金一覧表」と同じ
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { UserError } from './errors.js';
import { COLUMNS, FIRST_ROW, STORE_SHEET, dateSerial, toStores } from './ledger.js';

const DIR = process.env.LEDGER_DIR || join(homedir(), 'Documents', '集金管理台帳');
const STORES = join(DIR, '店舗一覧.txt'); // 店舗番号 <タブ> 店舗名
const NAME = /^集金管理台帳_\d{4}年\d{1,2}月\.txt$/; // 利用者から届く名前なので、フォルダの外を指せないようにする

// 利用者全員が同じ台帳に書く
export const ACCOUNT = { id: 'notepad', provider: 'notepad', label: 'メモ帳', email: process.env.LEDGER_DIR || 'サーバーPCの「ドキュメント」→「集金管理台帳」フォルダ' };

const pathOf = (id) => {
  if (!NAME.test(id)) throw new UserError('台帳を選んでください。', 404);
  return join(DIR, id);
};
const entry = (id) => ({ id, name: id.replace(/\.txt$/, ''), url: `/ledgers/${encodeURIComponent(id)}` });

async function readText(path) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
  } catch (e) {
    if (e.code === 'ENOENT') throw new UserError('台帳ファイルが見つかりません。削除または移動されていないか確認してください。', 404);
    if (e.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') throw new UserError('台帳の文字コードが変わっています。メモ帳の「名前を付けて保存」で、エンコードを UTF-8 にして保存し直してください。', 409);
    throw e;
  }
}
const toGrid = (text) => text.split(/\r?\n/).map((line) => line.split('\t'));
const readStores = async () => {
  try {
    return toGrid(await readText(STORES));
  } catch (e) {
    if (e.status === 404) return []; // 一覧がなければ店舗名は空欄になる
    throw e;
  }
};

async function store(path, grid) {
  const temp = `${path}.tmp`;
  try {
    // 途中で止まっても元の台帳が壊れないよう、書き終えてから置き換える。BOMは文字化け防止
    await writeFile(temp, `\uFEFF${grid.map((r) => r.join('\t')).join('\r\n')}`);
    await rename(temp, path);
  } catch (e) {
    if (['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw new UserError('台帳が他で開かれていて書き込めません。閉じてからもう一度お試しください。', 423);
    throw e;
  }
}

const two = (n) => String(n).padStart(2, '0');
function show(value, col) {
  if (value === null) return '';
  if (col === 3) return new Date(Date.UTC(1899, 11, 30) + value * 864e5).toISOString().slice(0, 10).replaceAll('-', '/');
  if (col === 4) return `${two(Math.floor(Math.round(value * 1440) / 60))}:${two(Math.round(value * 1440) % 60)}`;
  // タブと改行は列や行を崩すので空白にする。Excelに貼り付けたとき数式にならないよう ' を付ける
  return String(value).replace(/[\t\r\n]+/g, ' ').replace(/^(?=[=+@])/, "'");
}
const serial = (text) => {
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(text?.trim() ?? '');
  return m ? dateSerial(`${m[1]}-${two(m[2])}-${two(m[3])}`) : text;
};

// cloud.js の drive() と同じ形
export const notepad = {
  readText: (id) => readText(pathOf(id)),
  async list() {
    await mkdir(DIR, { recursive: true });
    return (await readdir(DIR)).filter((f) => NAME.test(f)).sort((a, b) => b.localeCompare(a, 'ja', { numeric: true })).map(entry);
  },
  async create(name) {
    const id = `${name}.txt`;
    const groups = [];
    const labels = ['№'];
    COLUMNS.forEach((c, i) => {
      const at = c.key.length > 1 ? 26 + c.key.charCodeAt(1) - 65 : c.key.charCodeAt(0) - 65;
      labels[at] = c.label;
      if (c.group !== COLUMNS[i - 1]?.group && c.group !== c.label) groups[at] = c.group;
    });
    labels[6] = '店舗名';
    labels[7] = '合計';
    const grid = [[], ['集金管理台帳'], [], [], [], Array.from(groups, (g) => g ?? ''), labels];
    await mkdir(DIR, { recursive: true });
    try {
      await writeFile(pathOf(id), `\uFEFF${grid.map((r) => r.join('\t')).join('\r\n')}`, { flag: 'wx' });
    } catch (e) {
      if (e.code === 'EEXIST') throw new UserError('同じ名前の台帳がすでにあります。一覧から選んでください。', 409);
      throw e;
    }
    return entry(id);
  },
  // 台帳からは C8:M だけを読む(server.js の保存処理が使う範囲)
  async read(id, sheet) {
    if (sheet === STORE_SHEET) return readStores();
    return toGrid(await readText(pathOf(id))).slice(FIRST_ROW - 1).map((r) => {
      const cells = r.slice(2, 13).map((v) => v.trim());
      cells[1] = serial(cells[1]);
      return cells;
    });
  },
  async write(id, sheet, range, values) {
    const [, letter, first] = /^([A-Z])(\d+)/.exec(range);
    const left = letter.charCodeAt(0) - 65;
    const path = pathOf(id);
    const grid = toGrid(await readText(path));
    const names = new Map(toStores(await readStores()).reverse().map((s) => [s.no, s.name])); // 番号が重複すれば先にある店舗
    values.forEach((cells, i) => {
      const at = +first - 1 + i;
      while (grid.length <= at) grid.push([]);
      const row = grid[at];
      cells.forEach((v, c) => { if (v !== null) row[left + c] = show(v, at >= FIRST_ROW - 1 ? left + c : -1); });
      if (at >= FIRST_ROW - 1) {
        // 台帳(.xlsx)では数式が出す列。マルチ端末は実際の回収額(K)だけを合計に入れる
        const n = (c) => Number(cells[c - left] ?? 0);
        row[0] = String(at - FIRST_ROW + 2);
        row[6] = names.get(String(cells[5 - left])) ?? '';
        row[7] = String(n(8) + n(9) + n(10) + n(12));
      }
      grid[at] = Array.from(row, (v) => v ?? '');
    });
    await store(path, grid);
  },
};
