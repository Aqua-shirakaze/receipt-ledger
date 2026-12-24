// 利用者・ログイン状態・APIキー・接続情報の保存。中身はAES-256-GCMで丸ごと暗号化する
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = process.env.DATA_DIR || fileURLToPath(new URL('./data', import.meta.url));
const FILE = `${DIR}/db.enc`;
const KEY_FILE = `${DIR}/secret.key`;

mkdirSync(DIR, { recursive: true });

function loadKey() {
  if (process.env.SECRET_KEY) return createHash('sha256').update(process.env.SECRET_KEY).digest();
  if (!existsSync(KEY_FILE)) {
    // 鍵だけ失われたとき、新しい鍵で上書きして元データを読めなくするのを防ぐ
    if (existsSync(FILE)) throw new Error(`${KEY_FILE} がありません。バックアップから戻してください。`);
    writeFileSync(KEY_FILE, randomBytes(32), { mode: 0o600, flag: 'wx' });
  }
  return readFileSync(KEY_FILE);
}
const key = loadKey();

function load() {
  if (!existsSync(FILE)) return { users: {}, sessions: {}, invite: randomBytes(9).toString('base64url') };
  const raw = readFileSync(FILE);
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]));
}

export const db = load();

// shortcut: 変更のたびに全体を書き直す。利用者が数百人を超えるならSQLiteなどに替える
export function save() {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(db)), c.final()]);
  writeFileSync(`${FILE}.tmp`, Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600 });
  renameSync(`${FILE}.tmp`, FILE);
}
