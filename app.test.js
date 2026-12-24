// 外部サービス(Google・Microsoft・Gemini)を偽の応答に差し替えて、登録から保存までを通しで確認する
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
const PORT = 3987;
Object.assign(process.env, {
  PORT, DATA_DIR: dir, LEDGER_DIR: join(dir, 'ledgers'),
  GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 'gs', MICROSOFT_CLIENT_ID: 'm', MICROSOFT_CLIENT_SECRET: 'ms',
});

const calls = [];
let existing = [];
let aiReply;
let aiBusy = 0; // この回数だけ混雑エラーを返す
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const idToken = (sub, email) => `x.${Buffer.from(JSON.stringify({ sub, email })).toString('base64url')}.x`;

globalThis.fetch = async (input, init = {}) => {
  const url = decodeURIComponent(String(input.url ?? input));
  calls.push({ url, method: init.method ?? 'GET', body: init.body, auth: new Headers(init.headers).get('authorization'), headers: JSON.stringify([...new Headers(init.headers)]) });
  if (url.includes('/token')) {
    const refresh = new URLSearchParams(init.body).get('grant_type') === 'refresh_token';
    // 最初のトークンは期限切れ扱いにして、更新処理も通す
    return json({ access_token: refresh ? 'fresh' : 'old', refresh_token: 'r', expires_in: refresh ? 3600 : 1, scope: 'drive.file', id_token: idToken('1', 'a@example.com') });
  }
  if (url.includes('generativelanguage')) {
    if (calls.at(-1).headers.includes('AIzaBad')) return json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'x', details: [{ reason: 'API_KEY_INVALID' }] } }, 400);
    if (!url.endsWith(':generateContent')) return json({ name: 'models/x' });
    return aiBusy-- > 0 ? json({ error: { code: 503 } }, 503) : json(aiReply);
  }
  if (url.includes('基本データ')) return json({ values: [[334, '見本A店'], [392, '見本B店'], [473, '見本C店'], [474, '見本C店']] });
  if (url.includes('/upload/') || url.includes(':/content')) return json({ id: 'L1', name: 'x', webViewLink: 'https://g/', webUrl: 'https://m/' });
  if (url.includes('/drive/v3/files')) return json({ files: [] });
  if (url.includes(':/children')) return json({ error: 'none' }, 404);
  if (url.includes('C8:M1374') || init.method) return json({ values: existing });
  throw new Error(`想定外の通信: ${url}`);
};

const { server } = await import('./server.js');
const { dateSerial, findStoreNo, planAppend, toCells } = await import('./ledger.js');
after(() => { server.close(); rmSync(dir, { recursive: true }); });

let sid = ''; // 今ログインしている利用者のCookie
function request(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port: PORT, host: '127.0.0.1', method, path, headers: { Host: `localhost:${PORT}`, Cookie: sid, ...(body && { 'Content-Type': 'application/json' }), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: res.headers['content-type']?.includes('json') ? JSON.parse(text) : text }));
    });
    req.on('error', reject).end(body && JSON.stringify(body));
  });
}
async function signIn(path, body) {
  const r = await request('POST', path, body, { Cookie: '' });
  if (r.status === 200) sid = r.headers['set-cookie'][0].split(';')[0];
  return r;
}
const PW = 'correct-horse-1';
const row = { B: 'テスト集金', C: '山田', D: '2026-12-08', E: '18:00', F: '392', I: '109,500', J: '700', K: '141200', L: '141200', U: 'あり', V: '－', X: '4', Z: '-', T: '=1+1' };

test('日付は元の台帳と同じシリアル値になる', () => {
  assert.equal(dateSerial('2026-12-08'), 46364);
  assert.equal(dateSerial('2026-02-30'), null);
});

test('行の変換: 数式の列は触らず、不正な値は止める', () => {
  const c = toCells(row, 0);
  assert.equal(c.length, 28); // B〜AC
  assert.deepEqual(c.slice(0, 11), ['テスト集金', '山田', 46364, 0.75, 392, null, null, 109500, 700, 141200, 141200]);
  assert.equal(toCells({ ...row, M: '-100' }, 0)[11], -100);
  assert.throws(() => toCells({ ...row, I: '10万' }, 0), /機器/);
  assert.throws(() => toCells({ ...row, D: '' }, 0), /集金日/);
  assert.throws(() => toCells({ ...row, F: '' }, 0), /店舗番号/);
  assert.throws(() => toCells({ D: row.D, F: '1' }, 0), /金額/);
});

test('追記位置と重複の判定', () => {
  const c = toCells(row, 0);
  const used = ['山田', 46357, 0.6, 334, '見本A店', 0, 100];
  const blank = ['', '', '', '', '#N/A', 0];
  assert.deepEqual(planAppend([], [c]), { row: 8, duplicates: [] });
  assert.deepEqual(planAppend([used, blank, used, blank], [c]), { row: 11, duplicates: [] });
  assert.deepEqual(planAppend([['', 46364, '', 392]], [c]).duplicates, [0]);
  assert.deepEqual(planAppend([], [c, c]).duplicates, [1]);
  assert.throws(() => planAppend(Array(1367).fill(used), [c]), /いっぱい/);
});

test('店舗名から番号を引く。同名店舗が複数あれば決めつけない', () => {
  const s = [{ no: '392', name: '見本B店' }, { no: '473', name: '見本C店' }, { no: '474', name: '見本C店' }];
  assert.equal(findStoreNo(s, '', '見本B'), '392');
  assert.equal(findStoreNo(s, '', '見本C店'), '');
  assert.equal(findStoreNo(s, 'No.0084', ''), '84');
});

test('利用者登録・ログイン・管理者の操作', async () => {
  assert.equal((await request('GET', '/api/state')).status, 401);
  assert.equal((await request('POST', '/api/save', {})).status, 401);
  assert.equal((await signIn('/api/register', { name: 'Owner', password: 'short' })).status, 400);
  const first = await signIn('/api/register', { name: 'Owner', password: PW });
  assert.match(first.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/);
  const owner = sid;
  const st = (await request('GET', '/api/state')).body;
  assert.equal(st.user.admin, true);

  assert.equal((await signIn('/api/register', { name: 'hanako', password: PW, invite: 'x' })).status, 403);
  assert.equal((await signIn('/api/register', { name: 'ＯＷＮＥＲ', password: PW, invite: st.invite })).status, 409);
  assert.equal((await signIn('/api/register', { name: 'hanako', password: PW, invite: st.invite })).status, 200);
  const hanako = sid;
  const mine = (await request('GET', '/api/state')).body;
  assert.equal(mine.user.admin, false);
  assert.equal(mine.invite, undefined);
  assert.equal(mine.members, undefined);
  assert.equal((await request('POST', '/api/members/remove', { id: st.user.id })).status, 403);
  assert.equal((await request('POST', '/api/members/reset', { id: st.user.id })).status, 403);

  // パスワード変更で他の端末はログアウトされる
  assert.equal((await request('POST', '/api/password', { current: 'wrong', password: 'new-password-1' })).status, 401);
  assert.equal((await signIn('/api/login', { name: 'hanako', password: PW })).status, 200);
  const changed = await request('POST', '/api/password', { current: PW, password: 'new-password-1' });
  assert.equal((await request('GET', '/api/state', undefined, { Cookie: hanako })).status, 401);
  sid = changed.headers['set-cookie'][0].split(';')[0];
  assert.equal((await request('GET', '/api/state')).status, 200);

  // ログアウト後は同じCookieが使えない
  await request('POST', '/api/logout', {});
  assert.equal((await request('GET', '/api/state')).status, 401);

  // 再発行したパスワードでログインでき、削除すると入れなくなる
  sid = owner;
  const { password } = (await request('POST', '/api/members/reset', { id: mine.user.id })).body;
  assert.equal((await signIn('/api/login', { name: 'hanako', password: 'new-password-1' })).status, 401);
  assert.equal((await signIn('/api/login', { name: 'hanako', password })).status, 200);
  const last = sid;
  sid = owner;
  await request('POST', '/api/members/remove', { id: mine.user.id });
  assert.equal((await request('GET', '/api/state', undefined, { Cookie: last })).status, 401);
  assert.notEqual((await request('GET', '/api/state')).body.invite, st.invite);
});

test('ログインの失敗が続くと一時的に止まる', async () => {
  const tries = await Promise.all(Array.from({ length: 12 }, () => signIn('/api/login', { name: 'nobody', password: 'x' })));
  assert.equal(tries.filter((r) => r.status === 401).length, 10);
  assert.equal(tries.filter((r) => r.status === 429).length, 2);
});

test('APIキーは利用者ごと。確認してから暗号化して保存する', async () => {
  const noKey = await request('POST', '/api/read', { account: 'x', ledger: 'L1', files: [{ type: 'application/pdf', data: 'AAAA' }] });
  assert.match(noKey.body.error, /APIキーを登録/);
  assert.equal((await request('POST', '/api/key', { key: 'hello' })).status, 400);
  assert.equal((await request('POST', '/api/key', { key: 'AIzaBad_00000000000000' })).status, 502);
  assert.equal((await request('GET', '/api/state')).body.apiKeyEnd, '');
  assert.equal((await request('POST', '/api/key', { key: ' AIzaGood_000000000WXYZ ' })).status, 200);
  const st = await request('GET', '/api/state');
  assert.equal(st.body.apiKeyEnd, 'WXYZ');
  assert.doesNotMatch(JSON.stringify(st.body), /AIzaGood/);
  assert.ok(!readFileSync(join(dir, 'db.enc')).includes('AIzaGood'));

  const owner = sid;
  await signIn('/api/register', { name: 'taro', password: PW, invite: st.body.invite });
  assert.equal((await request('GET', '/api/state')).body.apiKeyEnd, '');
  sid = owner;
});

for (const provider of ['google', 'microsoft']) {
  test(`${provider}: 登録 → 台帳作成 → 読み取り → 保存`, async () => {
    const start = await request('GET', `/auth/${provider}`);
    const state = new URL(start.headers.location).searchParams.get('state');
    // 別の利用者のログインでは受け取れない
    if (provider === 'google') {
      const owner = sid;
      await signIn('/api/login', { name: 'taro', password: PW });
      const other = (await request('GET', `/auth/google`)).headers.location;
      sid = owner;
      const stolen = await request('GET', `/auth/google/callback?code=c&state=${new URL(other).searchParams.get('state')}`);
      assert.match(stolen.headers.location, /error=/);
    }
    const cb = await request('GET', `/auth/${provider}/callback?code=c&state=${state}`);
    assert.equal(cb.headers.location, '/');
    const replay = await request('GET', `/auth/${provider}/callback?code=c&state=${state}`);
    assert.match(replay.headers.location, /error=/);

    const st = (await request('GET', '/api/state')).body;
    const account = st.accounts.find((a) => a.provider === provider).id;
    assert.doesNotMatch(JSON.stringify(st), /fresh|"old"|refresh/); // トークンを画面に渡さない

    assert.deepEqual((await request('POST', '/api/ledgers', { account })).body, { ledgers: [] });
    calls.length = 0;
    const made = await request('POST', '/api/ledgers/create', { account, month: '2026-12' });
    assert.equal(made.body.ledger.id, 'L1');
    assert.ok(calls.every((c) => c.auth === 'Bearer fresh'));
    assert.deepEqual(JSON.parse(calls.at(-1).body).values, [[provider === 'google' ? '2026年' : "'2026年", provider === 'google' ? '12月分' : "'12月分"]]);

    const rowsJson = JSON.stringify({ rows: [{ photos: [1], storeName: '見本B店', F: '', L: '141200', unsure: [] }] });
    aiReply = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '考え中', thought: true }, { text: rowsJson.slice(0, 9) }, { text: rowsJson.slice(9) }] } }] };
    aiBusy = provider === 'google' ? 1 : 0;
    const read = await request('POST', '/api/read', { account, ledger: 'L1', files: [{ type: 'application/pdf', data: 'AAAA' }] });
    assert.equal(read.body.rows[0].F, '392');
    for (const files of [[], [{ type: 'text/html', data: 'AAAA' }], [{ type: 'application/pdf' }], [null], Array(21).fill({ type: 'image/jpeg', data: 'A' })]) {
      const count = calls.filter((c) => c.url.includes(':generateContent')).length;
      assert.equal((await request('POST', '/api/read', { account, ledger: 'L1', files })).status, 400);
      assert.equal(calls.filter((c) => c.url.includes(':generateContent')).length, count);
    }
    // 本人のキーで、PDFと出力の形を送っている
    assert.match(calls.at(-1).headers, /AIzaGood_000000000WXYZ/);
    const sent = JSON.parse(calls.at(-1).body);
    assert.deepEqual(sent.contents[0].parts[1], { inlineData: { mimeType: 'application/pdf', data: 'AAAA' } });
    assert.equal(sent.generationConfig.responseMimeType, 'application/json');

    // 他の利用者からは、この保存先を使えない
    const owner = sid;
    await signIn('/api/login', { name: 'taro', password: PW });
    assert.deepEqual((await request('GET', '/api/state')).body.accounts.map((a) => a.id), ['notepad']);
    assert.equal((await request('POST', '/api/ledgers', { account })).status, 404);
    assert.equal((await request('POST', '/api/save', { account, ledger: 'L1', rows: [row] })).status, 404);
    sid = owner;

    for (const bad of [{ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"rows":[' }] } }] }, { promptFeedback: { blockReason: 'SAFETY' } }]) {
      aiReply = bad;
      assert.equal((await request('POST', '/api/read', { account, ledger: 'L1', files: [{ type: 'application/pdf', data: 'AAAA' }] })).status, 502);
    }

    existing = [['山田', 46357, 0.6, 334, '見本A店', 100, 100]];
    const saved = await request('POST', '/api/save', { account, ledger: 'L1', rows: [row] });
    assert.deepEqual(saved.body, { first: 9, last: 9 });
    const write = calls.at(-1);
    assert.match(write.url, /B9:AC9/);
    const cells = JSON.parse(write.body).values[0];
    assert.equal(cells[5], null); // G 店舗名の数式
    assert.equal(cells[6], null); // H 合計の数式
    assert.equal(cells[18], provider === 'google' ? '=1+1' : "'=1+1"); // 数式として実行させない
    if (provider === 'google') assert.match(write.url, /valueInputOption=RAW/);

    existing = [['山田', 46364, 0.75, 392]];
    calls.length = 0;
    const dup = await request('POST', '/api/save', { account, ledger: 'L1', rows: [row] });
    assert.equal(dup.status, 409);
    assert.deepEqual(dup.body.duplicates, [0]);
    assert.ok(calls.every((c) => c.method === 'GET')); // 書き込んでいない
    assert.equal((await request('POST', '/api/save', { account, ledger: 'L1', rows: [row], allowDuplicates: true })).status, 200);

    await request('POST', '/api/accounts/remove', { account });
    assert.equal((await request('POST', '/api/ledgers', { account })).status, 404);
  });
}

test('メモ帳: 台帳作成 → 保存 → 手直し → 追記', async () => {
  const account = 'notepad';
  const { ledger } = (await request('POST', '/api/ledgers/create', { account, month: '2026-12' })).body;
  assert.equal((await request('POST', '/api/ledgers/create', { account, month: '2026-12' })).status, 409);
  writeFileSync(join(dir, 'ledgers', '店舗一覧.txt'), '\uFEFF334\t見本A店\r\n392\t見本B店\r\n392\t重複店');
  assert.deepEqual((await request('POST', '/api/stores', { account, ledger: ledger.id })).body.stores[0], { no: '334', name: '見本A店' });
  const file = join(dir, 'ledgers', ledger.id);
  const add = (rows, more) => request('POST', '/api/save', { account, ledger: ledger.id, rows, ...more });
  const tricky = { ...row, T: '=1+1\t改行\nあり' };
  assert.deepEqual((await add([tricky])).body, { first: 8, last: 8 });
  let lines = readFileSync(file, 'utf8').split('\r\n').map((l) => l.split('\t'));
  assert.deepEqual(lines[3].slice(0, 2), ['2026年', '12月分']);
  assert.deepEqual(lines[6].slice(0, 9), ['№', '集金会社', '担当者', '集金日', '集金時間', '店舗番号', '店舗名', '合計', '機器（A）']);
  assert.equal(lines[6].length, 29);
  assert.deepEqual(lines[7].slice(0, 12), ['1', 'テスト集金', '山田', '2026/12/08', '18:00', '392', '見本B店', '251400', '109500', '700', '141200', '141200']);
  assert.equal(lines[7][19], "'=1+1 改行 あり");
  assert.equal((await add([row])).status, 409); // 同じ日・同じ店舗

  // メモ帳での手直し(改行の追加、ゼロなしの日付)を残したまま追記する。同時に保存しても混ざらない
  writeFileSync(file, readFileSync(file, 'utf8').replace('2026/12/08', '2026/12/8').replace('山田', '手直し') + '\r\n\r\n');
  assert.equal((await add([row])).status, 409);
  const both = await Promise.all([add([{ ...row, D: '2026-12-09' }]), add([{ ...row, D: '2026-12-10', F: '999' }])]);
  assert.deepEqual(both.map((r) => r.body.first), [9, 10]);
  lines = readFileSync(file, 'utf8').split('\r\n').map((l) => l.split('\t'));
  assert.deepEqual([lines[7][2], lines[8][3], lines[9][3], lines[9][6]], ['手直し', '2026/12/09', '2026/12/10', '']);

  const text = await request('GET', ledger.url);
  assert.match(text.headers['content-type'], /text\/plain/);
  assert.match(text.body, /手直し/);
  assert.equal((await request('GET', ledger.url, undefined, { Cookie: '' })).status, 401);
  for (const bad of ['../db.enc', '..\\db.enc', '店舗一覧.txt']) {
    assert.equal((await request('GET', `/ledgers/${encodeURIComponent(bad)}`)).status, 404);
    assert.equal((await request('POST', '/api/save', { account, ledger: bad, rows: [row] })).status, 404);
  }
  const before = Buffer.from([0x93, 0xfa, 0x96, 0x7b]); // Shift_JISで保存された台帳は上書きしない
  writeFileSync(file, before);
  assert.equal((await add([row])).status, 409);
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readdirSync(join(dir, 'ledgers')).filter((f) => f.endsWith('.tmp')), []);
});

test('他サイトからの操作を拒否する', async () => {
  assert.equal((await request('POST', '/api/ledgers', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('GET', '/api/state', undefined, { Host: 'evil.example' })).status, 302);
  assert.equal((await request('POST', '/api/ledgers', {}, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await request('GET', '/../.env')).status, 404);
});
