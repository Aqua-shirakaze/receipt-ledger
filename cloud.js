// Google / Microsoft アカウントの登録(OAuth)と、台帳ファイルの作成・読み書き
import { randomBytes, createHash } from 'node:crypto';
import { UserError } from './errors.js';
import { save } from './store.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const GSHEET = 'application/vnd.google-apps.spreadsheet';
const FOLDER = '集金管理台帳'; // OneDrive上の保存フォルダ
const GRAPH = 'https://graph.microsoft.com/v1.0/me/drive';

const enc = encodeURIComponent;

export const PROVIDERS = {
  google: {
    label: 'Google スプレッドシート',
    id: process.env.GOOGLE_CLIENT_ID,
    secret: process.env.GOOGLE_CLIENT_SECRET,
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    // drive.file: このアプリが作ったファイルだけに触れる権限
    scope: 'openid email https://www.googleapis.com/auth/drive.file',
    params: { access_type: 'offline', prompt: 'consent select_account' },

    async list(call) {
      const q = enc(`mimeType='${GSHEET}' and trashed=false`);
      const r = await call(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime desc&pageSize=100&fields=files(id,name,webViewLink)`);
      return r.files.map((f) => ({ id: f.id, name: f.name, url: f.webViewLink }));
    },
    async create(call, name, xlsx) {
      const b = randomBytes(16).toString('hex');
      const body = Buffer.concat([
        Buffer.from(`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, mimeType: GSHEET })}\r\n--${b}\r\nContent-Type: ${XLSX}\r\n\r\n`),
        xlsx,
        Buffer.from(`\r\n--${b}--`),
      ]);
      const f = await call('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${b}` },
        body,
      });
      return { id: f.id, name: f.name, url: f.webViewLink };
    },
    async read(call, id, sheet, range) {
      const r = await call(`https://sheets.googleapis.com/v4/spreadsheets/${enc(id)}/values/${enc(`'${sheet}'!${range}`)}?valueRenderOption=UNFORMATTED_VALUE`);
      return r.values ?? [];
    },
    async write(call, id, sheet, range, values) {
      // RAW: 文字列を数式として解釈させない。nullのセルは変更されない
      await call(`https://sheets.googleapis.com/v4/spreadsheets/${enc(id)}/values/${enc(`'${sheet}'!${range}`)}?valueInputOption=RAW`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values }),
      });
    },
  },

  microsoft: {
    label: 'Microsoft Excel (OneDrive)',
    id: process.env.MICROSOFT_CLIENT_ID,
    secret: process.env.MICROSOFT_CLIENT_SECRET,
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'openid email profile offline_access Files.ReadWrite',
    params: { prompt: 'select_account' },

    async list(call) {
      const r = await call(`${GRAPH}/root:/${enc(FOLDER)}:/children?$select=id,name,webUrl,file&$top=200`, {}, { on404: { value: [] } });
      return r.value.filter((f) => f.file && f.name.endsWith('.xlsx')).map((f) => ({ id: f.id, name: f.name, url: f.webUrl }));
    },
    async create(call, name, xlsx) {
      const f = await call(`${GRAPH}/root:/${enc(FOLDER)}/${enc(`${name}.xlsx`)}:/content?@microsoft.graph.conflictBehavior=fail`, {
        method: 'PUT',
        headers: { 'Content-Type': XLSX },
        body: xlsx,
      });
      return { id: f.id, name: f.name, url: f.webUrl };
    },
    async read(call, id, sheet, range) {
      const r = await call(`${GRAPH}/items/${enc(id)}/workbook/worksheets/${enc(sheet)}/range(address='${range}')?$select=values`);
      return r.values;
    },
    async write(call, id, sheet, range, values) {
      // Excelは文字列を数式・日付・数値に自動変換するので、その恐れがあるものは先頭に ' を付けて文字列に固定する
      const safe = values.map((r) => r.map((v) => (typeof v === 'string' && /^(['=+@\d０-９]|-.)/.test(v) ? `'${v}` : v)));
      await call(`${GRAPH}/items/${enc(id)}/workbook/worksheets/${enc(sheet)}/range(address='${range}')`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: safe }),
      });
    },
  },
};

// ---- 利用者ごとの登録済みアカウント(user.accounts) ----
export const listAccounts = (user) => Object.entries(user.accounts).map(([id, a]) => ({ id, provider: a.provider, email: a.email }));

export function removeAccount(user, id) {
  delete user.accounts[id];
  save();
}

const pending = new Map(); // state -> {user, provider, verifier, expires}

export function startLogin(user, provider, redirectUri) {
  const p = PROVIDERS[provider];
  if (!p?.id || !p.secret) throw new UserError('この保存先はまだ設定されていません。サイトの管理者に連絡してください。');
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  pending.set(state, { user: user.id, provider, verifier, expires: Date.now() + 600e3 });
  return `${p.authUrl}?${new URLSearchParams({
    client_id: p.id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: p.scope,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...p.params,
  })}`;
}

async function token(provider, params) {
  const p = PROVIDERS[provider];
  const res = await fetch(p.tokenUrl, {
    method: 'POST',
    body: new URLSearchParams({ client_id: p.id, client_secret: p.secret, ...params }),
    signal: AbortSignal.timeout(30e3),
  });
  const body = await res.json();
  if (!res.ok) {
    console.error(`${provider} token:`, body.error, body.error_description);
    if (body.error === 'invalid_grant') throw new UserError('アカウントの接続期限が切れました。もう一度登録してください。', 401);
    throw new UserError(`アカウントの認証に失敗しました（${body.error}）。`, 502);
  }
  return body;
}

export async function finishLogin(user, provider, query, redirectUri) {
  const p = pending.get(query.get('state'));
  pending.delete(query.get('state'));
  if (!p || p.user !== user.id || p.provider !== provider || p.expires < Date.now()) throw new UserError('登録の有効期限が切れました。もう一度お試しください。');
  if (query.get('error')) throw new UserError('アカウントの登録がキャンセルされました。');
  const t = await token(provider, { grant_type: 'authorization_code', code: query.get('code'), redirect_uri: redirectUri, code_verifier: p.verifier });
  if (provider === 'google' && !t.scope?.includes('drive.file')) throw new UserError('Google ドライブへの保存が許可されていません。登録時にチェックを入れてください。');
  // id_tokenは発行元からTLSで直接受け取ったものなので署名検証は不要
  const who = JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url'));
  user.accounts[`${provider}-${who.sub}`] = {
    provider,
    email: who.email ?? who.preferred_username ?? '',
    access: t.access_token,
    refresh: t.refresh_token,
    expires: Date.now() + t.expires_in * 1000,
  };
  save();
}

async function accessToken(user, id) {
  const a = user.accounts[id];
  if (!a) throw new UserError('保存先のアカウントが登録されていません。', 404);
  if (a.expires < Date.now() + 60e3) {
    const t = await token(a.provider, { grant_type: 'refresh_token', refresh_token: a.refresh });
    Object.assign(a, { access: t.access_token, refresh: t.refresh_token ?? a.refresh, expires: Date.now() + t.expires_in * 1000 });
    save();
  }
  return a.access;
}

// 登録アカウントに対する list / create / read / write をまとめて返す
export function drive(user, accountId) {
  const call = async (url, init = {}, { on404 } = {}) => {
    const res = await fetch(url, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${await accessToken(user, accountId)}` },
      signal: AbortSignal.timeout(90e3),
    });
    if (res.ok) return res.json();
    if (res.status === 404 && on404) return on404;
    const detail = (await res.text()).slice(0, 1000);
    console.error(`${init.method ?? 'GET'} ${new URL(url).pathname} -> ${res.status}`, detail);
    if (res.status === 401) throw new UserError('アカウントの接続が切れました。もう一度登録してください。', 401);
    if (res.status === 404) throw new UserError('台帳ファイルが見つかりません。削除または移動されていないか確認してください。', 404);
    if (res.status === 409) throw new UserError('同じ名前の台帳がすでにあります。一覧から選んでください。', 409);
    if (res.status === 423) throw new UserError('台帳が他で開かれていて書き込めません。閉じてからもう一度お試しください。', 423);
    throw new UserError(`保存先のサービスでエラーが起きました（${res.status}）。`, 502);
  };
  const p = PROVIDERS[user.accounts[accountId]?.provider];
  if (!p) throw new UserError('保存先のアカウントが登録されていません。', 404);
  return Object.fromEntries(['list', 'create', 'read', 'write'].map((k) => [k, (...args) => p[k](call, ...args)]));
}
