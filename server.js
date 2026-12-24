import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { hostname as pcName, networkInterfaces } from 'node:os';
import { UserError } from './errors.js';
import { COLUMNS, FIRST_ROW, LAST_ROW, SHEET, STORE_SHEET, findStoreNo, planAppend, toCells, toStores } from './ledger.js';
import { PROVIDERS, drive, finishLogin, listAccounts, removeAccount, startLogin } from './cloud.js';
import { ACCOUNT, local } from './local.js';
import { checkApiKey, readReceipts } from './receipt.js';
import { changePassword, currentUser, login, logout, members, needsInvite, register, removeMember, resetMember } from './auth.js';
import { db, save } from './store.js';

const PORT = Number(process.env.PORT || 3000);
// 公開するときは BASE_URL に https:// のアドレスを入れ、HTTPSを受けるプロキシの後ろで動かす
const ORIGIN = new URL(process.env.BASE_URL || `http://localhost:${PORT}`).origin;
const { protocol, hostname } = new URL(ORIGIN);
if (protocol !== 'https:' && hostname !== 'localhost') throw new Error('BASE_URL は https:// で始まるアドレスにしてください(パスワードとAPIキーを守るため)。');
// LAN=on なら、同じネットワークの端末からも http で使える(BASE_URL を使うときは無効)
const LAN = process.env.LAN === 'on' && !process.env.BASE_URL;
// PCのアドレスは変わることがあるので、そのつど調べる
const lanOrigins = () => !LAN ? [] : [...Object.values(networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => a.address), pcName().toLowerCase()].map((h) => `http://${h}:${PORT}`);
const MAX_FILES = 20;
const FILE_TYPES = ['image/jpeg', 'application/pdf']; // 写真は画面側でJPEGに変換される
const MAX_BODY = 19 * 1024 * 1024; // Gemini APIの1リクエスト上限(20MB)に収める
const MAX_SMALL_BODY = 1024 * 1024;

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

const storage = (user, account) => (account === ACCOUNT.id ? local : drive(user, account));
const stores = async (d, file) => toStores(await d.read(file, STORE_SHEET, 'A3:B2000'));

// 同時に保存しても同じ行に書かないよう、保存は台帳ごとに1件ずつ処理する
const saving = new Map(); // 台帳ID -> 最後の保存処理
function oneAtATime(id, fn) {
  const run = (saving.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
  saving.set(id, run);
  const done = () => saving.get(id) === run && saving.delete(id);
  run.then(done, done);
  return run;
}

const api = {
  'GET /api/state': (_, user) => ({
    user: { id: user.id, name: user.name, admin: user.admin },
    apiKeyEnd: user.geminiKey.slice(-4),
    ...(user.admin && { invite: db.invite, members: members(), addresses: lanOrigins() }),
    columns: COLUMNS,
    maxFiles: MAX_FILES,
    maxBytes: MAX_BODY - 1024 * 1024, // 指示文などの分を残す
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, ready: Boolean(p.id && p.secret) })),
    accounts: [ACCOUNT, ...listAccounts(user)],
  }),
  'POST /api/accounts/remove': ({ account }, user) => (removeAccount(user, account), {}),
  'POST /api/key': async ({ key }, user) => {
    user.geminiKey = await checkApiKey(key);
    save();
    return {};
  },
  'POST /api/key/remove': (_, user) => {
    user.geminiKey = '';
    save();
    return {};
  },
  'POST /api/members/remove': ({ id }, user) => (removeMember(user, id), {}),
  'POST /api/members/reset': async ({ id }, user) => ({ password: await resetMember(user, id) }),
  'POST /api/ledgers': async ({ account }, user) => ({ ledgers: await storage(user, account).list() }),
  'POST /api/ledgers/create': async ({ account, month }, user) => {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!m) throw new UserError('年月を選んでください。');
    const d = storage(user, account);
    const name = `集金管理台帳_${m[1]}年${+m[2]}月`;
    if ((await d.list()).some((l) => l.name.replace(/\.xlsx$/, '') === name)) throw new UserError('同じ年月の台帳がすでにあります。一覧から選んでください。', 409);
    const ledger = await d.create(name, await readFile(new URL('./template/ledger.xlsx', import.meta.url)));
    await d.write(ledger.id, SHEET, 'A4:B4', [[`${m[1]}年`, `${+m[2]}月分`]]);
    return { ledger };
  },
  'POST /api/stores': async ({ account, ledger }, user) => ({ stores: await stores(storage(user, account), ledger) }),
  'POST /api/read': async ({ account, ledger, files }, user) => {
    if (!user.geminiKey) throw new UserError('先にAPIキーを登録してください。');
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw new UserError(`写真・PDFは1〜${MAX_FILES}件で選んでください。`);
    if (!files.every((f) => FILE_TYPES.includes(f?.type) && typeof f.data === 'string')) throw new UserError('写真かPDFを選んでください。');
    const list = await stores(storage(user, account), ledger);
    const rows = await readReceipts(files, user.geminiKey);
    return { rows: rows.map((r) => ({ ...r, F: findStoreNo(list, r.F, r.storeName) })) };
  },
  'POST /api/save': ({ account, ledger, rows, allowDuplicates }, user) =>
    oneAtATime(ledger, async () => {
      if (!Array.isArray(rows) || !rows.length) throw new UserError('保存するデータがありません。');
      const cells = rows.map(toCells);
      const d = storage(user, account);
      const { row, duplicates } = planAppend(await d.read(ledger, SHEET, `C${FIRST_ROW}:M${LAST_ROW}`), cells);
      if (duplicates.length && allowDuplicates !== true) {
        throw new UserError(`${duplicates.map((i) => `${i + 1}件目`).join('、')}は、同じ集金日・同じ店舗の記録がすでにあります。`, 409, { duplicates });
      }
      const last = row + cells.length - 1;
      await d.write(ledger, SHEET, `B${row}:AC${last}`, cells);
      return { first: row, last };
    }),
};

// ログインしていなくても使えるもの、またはログイン状態を変えるもの。戻り値の token をCookieに入れる
const session = {
  '/api/login': login,
  '/api/register': register,
  '/api/password': (body, user) => changePassword(user, body),
  '/api/logout': (_, user, token) => (logout(token), { token: '', maxAge: 0 }),
};

const cookie = ({ token, maxAge }) => `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${protocol === 'https:' ? '; Secure' : ''}`;
const needLogin = () => new UserError('ログインしてください。', 401, { login: true });

async function readJson(req, max) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new UserError('不正なリクエストです。', 415);
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > max) throw new UserError('写真・PDFの合計サイズが大きすぎます。数を減らしてください。', 413);
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks));
  } catch {
    throw new UserError('不正なリクエストです。');
  }
}

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; frame-src blob:; frame-ancestors 'none'",
    ...headers,
  });
  res.end(body);
}
const redirect = (res, to) => send(res, 302, 'text/plain', '', { Location: to });

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, ORIGIN);
  const auth = /^\/auth\/(google|microsoft)(\/callback)?$/.exec(url.pathname);
  try {
    // 他サイトやDNSリバインディング経由で操作されるのを防ぐ
    const origin = [ORIGIN, ...lanOrigins()].find((o) => new URL(o).host === req.headers.host);
    if (!origin) return redirect(res, ORIGIN);
    if (req.headers.origin && req.headers.origin !== origin) throw new UserError('不正なリクエストです。', 403);

    if (req.method === 'GET' && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      return send(res, 200, type, await readFile(new URL(`./public/${file}`, import.meta.url)));
    }
    const token = /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
    const user = currentUser(token);
    if (req.method === 'GET' && auth) {
      if (!user) return redirect(res, '/');
      const back = `${ORIGIN}/auth/${auth[1]}/callback`;
      if (!auth[2]) return redirect(res, startLogin(user, auth[1], back));
      await finishLogin(user, auth[1], url.searchParams, back);
      return redirect(res, '/');
    }
    if (req.method === 'GET' && url.pathname === '/api/welcome') return send(res, 200, 'application/json', JSON.stringify({ first: !needsInvite() }));
    if (req.method === 'POST' && Object.hasOwn(session, url.pathname)) {
      if (!user && !['/api/login', '/api/register'].includes(url.pathname)) throw needLogin();
      const opened = await session[url.pathname](await readJson(req, MAX_SMALL_BODY), user, token);
      return send(res, 200, 'application/json', '{}', { 'Set-Cookie': cookie(opened) });
    }
    if (!user) throw needLogin(); // 大きなファイルを受け取る前に確かめる
    if (req.method === 'GET' && url.pathname.startsWith('/ledgers/')) return send(res, 200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', await local.load(decodeURIComponent(url.pathname.slice(9))), { 'Content-Disposition': `attachment; filename*=UTF-8''${url.pathname.slice(9)}` });
    const handler = api[`${req.method} ${url.pathname}`];
    if (!handler) throw new UserError('見つかりません。', 404);
    const body = req.method === 'POST' ? await readJson(req, url.pathname === '/api/read' ? MAX_BODY : MAX_SMALL_BODY) : {};
    send(res, 200, 'application/json', JSON.stringify(await handler(body, user)));
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    const message = e instanceof UserError ? e.message : e.name === 'TimeoutError' ? '時間内に応答がありませんでした。台帳を確認してから、もう一度お試しください。' : '予期しないエラーが起きました。';
    if (auth) return redirect(res, `/?error=${encodeURIComponent(message)}`);
    send(res, e instanceof UserError ? e.status : 500, 'application/json', JSON.stringify({ error: message, ...e.extra }));
  }
});

server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => console.log(`起動しました: ${[ORIGIN, ...lanOrigins()].join(' ')}`));
