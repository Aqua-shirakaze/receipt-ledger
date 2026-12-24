// 台帳「集金一覧表」シートの列定義と、行データの検証・変換
import { UserError } from './errors.js';

export const SHEET = '集金一覧表';
export const STORE_SHEET = '基本データ';
export const FIRST_ROW = 8;
export const LAST_ROW = 1374; // 元の台帳で数式が入っている最終行

// key は台帳の列名。A(№)・G(店舗名)・H(合計)は台帳側に入っているので書き込まない
export const COLUMNS = [
  { key: 'B', label: '集金会社', group: '基本', type: 'text' },
  { key: 'C', label: '担当者', group: '基本', type: 'text' },
  { key: 'D', label: '集金日', group: '基本', type: 'date' },
  { key: 'E', label: '集金時間', group: '基本', type: 'time' },
  { key: 'F', label: '店舗番号', group: '基本', type: 'int' },
  { key: 'I', label: '機器（A）', group: '集金額内訳', type: 'int', hint: '洗濯機・乾燥機の売上(円)' },
  { key: 'J', label: '自販機（B）', group: '集金額内訳', type: 'int', hint: '自動販売機の売上(円)' },
  { key: 'K', label: 'マルチ端末（C）', group: '集金額内訳', type: 'int', hint: '集中端末機器から実際に回収した金額(円)' },
  { key: 'L', label: '（C）データ', group: '集金額内訳', type: 'int', hint: 'マルチ端末(集中端末)のレシート・ジャーナルに印字された売上金額(円)' },
  { key: 'M', label: 'その他（D）', group: '集金額内訳', type: 'int', hint: 'その他の金額(円)。過不足はマイナスもある' },
  { key: 'N', label: 'SS 小計', group: 'カウント', type: 'int', hint: 'SS(洗濯用ソフター)の販売回数' },
  { key: 'O', label: 'GL 小計', group: 'カウント', type: 'int', hint: 'GL(乾燥用ソフター)の販売回数' },
  { key: 'P', label: 'しみとり 小計', group: 'カウント', type: 'int', hint: 'しみとり(SP)の販売回数' },
  { key: 'Q', label: '千円札回収', group: '両替機', type: 'int', hint: '両替機から回収した千円札の枚数' },
  { key: 'R', label: '五百円硬貨回収', group: '両替機', type: 'int', hint: '両替機から回収した五百円硬貨の枚数' },
  { key: 'S', label: '百円硬貨（ホッパー）残枚数', group: '両替機', type: 'int', hint: '両替機ホッパーに残る百円硬貨の枚数' },
  { key: 'T', label: '特記事項', group: '特記事項', type: 'text' },
  { key: 'U', label: 'ICカード', group: '在庫確認', type: 'stock' },
  { key: 'V', label: 'ロール紙', group: '在庫確認', type: 'stock' },
  { key: 'W', label: 'ワンショット', group: '在庫確認', type: 'count', hint: '未使用在庫箱数' },
  { key: 'X', label: '（洗剤）', group: '在庫確認', type: 'count', hint: '未使用在庫箱数' },
  { key: 'Y', label: '（柔軟剤）', group: '在庫確認', type: 'count', hint: '未使用在庫箱数' },
  { key: 'Z', label: '靴洗剤', group: '在庫確認', type: 'count', hint: '未使用在庫箱数' },
  { key: 'AA', label: 'SS', group: '在庫確認', type: 'stock' },
  { key: 'AB', label: 'GL', group: '在庫確認', type: 'stock' },
  { key: 'AC', label: 'しみとり', group: '在庫確認', type: 'stock' },
];

const STOCK = ['あり', 'なし', '－'];
const LETTERS = [...'BCDEFGHIJKLMNOPQRSTUVWXYZ', 'AA', 'AB', 'AC'];

// Excel・スプレッドシート共通の日付シリアル値
export function dateSerial(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const t = m && Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (!m || new Date(t).toISOString().slice(0, 10) !== text) return null;
  return (t - Date.UTC(1899, 11, 30)) / 864e5;
}

function convert(col, raw) {
  const text = String(raw ?? '').normalize('NFKC').trim();
  if (text === '') return null;
  if (col.type === 'text') return String(raw).trim();
  if (col.type === 'date') return dateSerial(text) ?? undefined;
  if (col.type === 'time') {
    const m = /^(\d{1,2}):(\d{2})$/.exec(text);
    return m && +m[1] < 24 && +m[2] < 60 ? (m[1] * 60 + +m[2]) / 1440 : undefined;
  }
  if (col.type === 'stock') return STOCK.find((s) => s.normalize('NFKC') === text);
  if (col.type === 'count' && text === '-') return '-';
  const n = text.replace(/[,¥\\円]/g, '');
  return /^-?\d{1,9}$/.test(n) ? Number(n) : undefined;
}

// 画面の1件 {B:'集金会社名', D:'2026-12-08', ...} を、台帳 B〜AC 列の配列にする(nullのセルは書き換えない)
export function toCells(row, index) {
  const where = `${index + 1}件目`;
  const byKey = {};
  for (const col of COLUMNS) {
    const value = convert(col, row[col.key]);
    if (value === undefined) throw new UserError(`${where}の「${col.label}」の値「${row[col.key]}」を確認してください。`);
    byKey[col.key] = value;
  }
  if (byKey.D === null) throw new UserError(`${where}の「集金日」を入力してください。`);
  if (byKey.F === null) throw new UserError(`${where}の「店舗番号」を入力してください。`);
  if (['I', 'J', 'K', 'L', 'M'].every((k) => byKey[k] === null)) throw new UserError(`${where}の金額が1つも入力されていません。`);
  return LETTERS.map((k) => byKey[k] ?? null);
}

const filled = (v) => v !== undefined && v !== null && v !== '';

// existing: 台帳の C8:M1374。入力済みの最後の行の次と、同じ日・同じ店舗の重複を調べる
export function planAppend(existing, cells) {
  let last = -1;
  const seen = new Set();
  existing.forEach((r, i) => {
    // C,D,E,F と I〜M だけを見る(G,Hは空行にも数式がある)
    if ([0, 1, 2, 3, 6, 7, 8, 9, 10].some((c) => filled(r[c]))) last = i;
    seen.add(`${Math.floor(r[1])}/${r[3]}`);
  });
  const row = FIRST_ROW + last + 1;
  if (row + cells.length - 1 > LAST_ROW) throw new UserError('台帳の行がいっぱいです。新しい台帳を作成してください。');
  const duplicates = [];
  cells.forEach((c, i) => {
    const id = `${c[2]}/${c[4]}`;
    if (seen.has(id)) duplicates.push(i);
    seen.add(id);
  });
  return { row, duplicates };
}

const storeKey = (s) => String(s ?? '').normalize('NFKC').replace(/\s/g, '').replace(/店$/, '');

// 基本データ A3:B から [{no, name}]
export const toStores = (rows) =>
  rows.filter((r) => filled(r[0]) && filled(r[1])).map((r) => ({ no: String(r[0]), name: String(r[1]) }));

// 番号が印字されていればそれを、なければ店舗名が1件だけ一致したときその番号を使う
export function findStoreNo(stores, no, name) {
  const n = String(no ?? '').normalize('NFKC').replace(/\D/g, '').replace(/^0+/, '');
  if (n) return n;
  const key = storeKey(name);
  const hits = key ? [...new Set(stores.filter((s) => storeKey(s.name) === key).map((s) => s.no))] : [];
  return hits.length === 1 ? hits[0] : '';
}
