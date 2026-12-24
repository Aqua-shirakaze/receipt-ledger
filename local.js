// このPCのフォルダに、元の集金管理台帳と同じ形のExcelファイルを置いて使う。利用者全員が同じ台帳に書く
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { UserError } from './errors.js';
import { FIRST_ROW, SHEET, STORE_SHEET, toStores } from './ledger.js';
import { openBook } from './xlsx.js';

const DIR = process.env.LEDGER_DIR || join(homedir(), 'Documents', '集金管理台帳');
const NAME = /^集金管理台帳_\d{4}年\d{1,2}月\.xlsx$/; // 利用者から届く名前なので、フォルダの外を指せないようにする

export const ACCOUNT = { id: 'local', provider: 'local', label: 'Excel', email: process.env.LEDGER_DIR || 'サーバーPCの「ドキュメント」→「集金管理台帳」フォルダ' };

const pathOf = (id) => {
  if (!NAME.test(id)) throw new UserError('台帳を選んでください。', 404);
  return join(DIR, id);
};
const entry = (id) => ({ id, name: id.replace(/\.xlsx$/, ''), url: `/ledgers/${encodeURIComponent(id)}` });
const LOCKED = ['EPERM', 'EBUSY', 'EACCES'];

async function load(id) {
  try {
    return await readFile(pathOf(id));
  } catch (e) {
    if (e.code === 'ENOENT') throw new UserError('台帳ファイルが見つかりません。削除または移動されていないか確認してください。', 404);
    if (LOCKED.includes(e.code)) throw new UserError('台帳が他で開かれていて読めません。閉じてからもう一度お試しください。', 423);
    throw e;
  }
}

// cloud.js の drive() と同じ形
export const local = {
  load,
  async list() {
    await mkdir(DIR, { recursive: true });
    return (await readdir(DIR)).filter((f) => NAME.test(f)).sort((a, b) => b.localeCompare(a, 'ja', { numeric: true })).map(entry);
  },
  async create(name, xlsx) {
    const id = `${name}.xlsx`;
    await mkdir(DIR, { recursive: true });
    try {
      await writeFile(pathOf(id), xlsx, { flag: 'wx' });
    } catch (e) {
      if (e.code === 'EEXIST') throw new UserError('同じ名前の台帳がすでにあります。一覧から選んでください。', 409);
      throw e;
    }
    return entry(id);
  },
  read: async (id, sheet, range) => openBook(await load(id)).read(sheet, range),
  async write(id, sheet, range, values) {
    const path = pathOf(id);
    const book = openBook(await load(id));
    book.write(sheet, range, values);
    const first = +/\d+/.exec(range)[0];
    if (sheet === SHEET && first >= FIRST_ROW) {
      // 店舗名と合計は数式が出すが、計算しないスマホの表示でも見えるよう結果も入れておく
      const names = new Map(toStores(book.read(STORE_SHEET, 'A3:B2000')).reverse().map((s) => [s.no, s.name])); // 番号が重複すれば先にある店舗
      const rows = book.read(SHEET, `F${first}:M${first + values.length - 1}`);
      book.write(SHEET, `G${first}:H${first + values.length - 1}`, rows.map((r) => [names.get(String(r[0])) ?? null, r[3] * 1 + r[4] * 1 + r[5] * 1 + r[7] * 1]));
    }
    const temp = `${path}.tmp`;
    await writeFile(temp, book.toBuffer());
    try {
      await rename(temp, path); // 途中で止まっても元の台帳が壊れないよう、書き終えてから置き換える
    } catch (e) {
      if (LOCKED.includes(e.code)) throw new UserError('台帳がExcelで開かれていて書き込めません。サーバーPCで台帳を閉じてから、もう一度「台帳に保存」を押してください。', 423);
      throw e;
    }
  },
};
