// サイトの利用者登録とログイン。最初に登録した人が管理者になり、以降の登録には招待コードが必要
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { UserError } from './errors.js';
import { db, save } from './store.js';

const scrypt = promisify(scryptCb);
const DAYS = 30;
const MAX_FAILS = 10;
const LOCK_MS = 15 * 60e3;

// 以前の版で保存したClaudeのキー(apiKey)は使わないので消す
for (const u of Object.values(db.users)) {
  if (!('apiKey' in u)) continue;
  delete u.apiKey;
  u.geminiKey = '';
  save();
}

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const cleanName = (n) => String(n ?? '').normalize('NFKC').trim().toLowerCase();
const byName = (name) => Object.values(db.users).find((u) => u.name === name);

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: (await scrypt(password, salt, 64)).toString('hex') };
}
async function matches(password, { salt, hash }) {
  return timingSafeEqual(await scrypt(String(password ?? ''), salt, 64), Buffer.from(hash, 'hex'));
}
// 存在しないIDでも同じ時間をかけ、IDの有無を推測させない
const dummy = await hashPassword(randomBytes(16).toString('hex'));

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw new UserError('パスワードは10文字以上にしてください。');
}

const fails = new Map(); // 利用者ID -> {n, until}
async function verify(name, password) {
  for (const [k, f] of fails) if (f.until < Date.now()) fails.delete(k);
  const f = fails.get(name) ?? { n: 0 };
  if (f.n >= MAX_FAILS) throw new UserError('ログインの失敗が続いたため、15分ほど待ってからお試しください。', 429);
  // 照合の前に数えて、同時に大量送信しても上限を超えられないようにする
  fails.set(name, { n: f.n + 1, until: Date.now() + LOCK_MS });
  const user = byName(name);
  if (!(await matches(password, user ?? dummy)) || !user) throw new UserError('利用者IDまたはパスワードが違います。', 401);
  fails.delete(name);
  return user;
}

function openSession(user) {
  const token = randomBytes(32).toString('base64url');
  for (const [k, s] of Object.entries(db.sessions)) if (s.expires < Date.now()) delete db.sessions[k];
  db.sessions[sha(token)] = { user: user.id, expires: Date.now() + DAYS * 864e5 };
  save();
  return { token, maxAge: DAYS * 86400 };
}
function closeSessions(userId) {
  for (const [k, s] of Object.entries(db.sessions)) if (s.user === userId) delete db.sessions[k];
}

export const needsInvite = () => Object.keys(db.users).length > 0;

export async function register({ name, password, invite }) {
  const id = cleanName(name);
  if (!/^[\p{L}\p{N}._@+-]{2,60}$/u.test(id)) throw new UserError('利用者IDは2〜60文字の文字・数字・記号（. _ - @ +）にしてください。');
  checkPassword(password);
  const secret = await hashPassword(password);
  // ここから保存までは待ちを挟まない(同時登録で管理者やIDが重複しないように)
  if (needsInvite() && !timingSafeEqual(Buffer.from(sha(invite ?? '')), Buffer.from(sha(db.invite)))) throw new UserError('招待コードが違います。管理者に確認してください。', 403);
  if (byName(id)) throw new UserError('この利用者IDはすでに使われています。', 409);
  const user = { id: randomBytes(12).toString('hex'), name: id, admin: !needsInvite(), ...secret, geminiKey: '', accounts: {} };
  db.users[user.id] = user;
  return openSession(user);
}

export const login = async ({ name, password }) => openSession(await verify(cleanName(name), password));

export function currentUser(token) {
  const s = token && db.sessions[sha(token)];
  return s && s.expires > Date.now() ? db.users[s.user] : undefined;
}

export function logout(token) {
  delete db.sessions[sha(token)];
  save();
}

export async function changePassword(user, { current, password }) {
  checkPassword(password);
  await verify(user.name, current);
  Object.assign(user, await hashPassword(password));
  closeSessions(user.id); // 他の端末もログアウトさせる
  return openSession(user);
}

// ---- 管理者用 ----
export const members = () => Object.values(db.users).map((u) => ({ id: u.id, name: u.name, admin: u.admin }));

function target(admin, id) {
  if (!admin.admin) throw new UserError('管理者だけが操作できます。', 403);
  const user = Object.values(db.users).find((u) => u.id === id);
  if (!user || user === admin) throw new UserError('対象の利用者が見つかりません。', 404);
  return user;
}
export function removeMember(admin, id) {
  const user = target(admin, id);
  closeSessions(user.id);
  delete db.users[user.id];
  db.invite = randomBytes(9).toString('base64url'); // 外した人が古い招待コードで登録し直せないようにする
  save();
}
export async function resetMember(admin, id) {
  const user = target(admin, id);
  const password = randomBytes(9).toString('base64url');
  Object.assign(user, await hashPassword(password));
  closeSessions(user.id);
  fails.delete(user.name);
  save();
  return password;
}
