const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let state;
let account = '';
// 同じPCを数人で使っても混ざらないよう、画面の記憶は利用者ごとに分ける
const memory = { get: (k) => localStorage.getItem(`${state.user.id}.${k}`) ?? '', set: (k, v) => localStorage.setItem(`${state.user.id}.${k}`, v) };
let ledgers = [];
let stores = new Map(); // 店舗番号 -> 店舗名
let files = []; // {type, data: base64, url, name}
let rows = []; // {values, unsure, files, page}
let rowFiles = []; // 読み取りに使った写真・PDF

function show(text, kind = 'error') {
  $('message').textContent = text;
  $('message').className = kind;
  $('message').hidden = !text;
}

async function api(path, body) {
  const res = await fetch(`/api/${path}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (data.login) showAuth(); // ログインの期限切れ
  if (!res.ok) throw Object.assign(new Error(data.error), data);
  return data;
}

// 処理中はボタンを止めて二重送信を防ぎ、失敗は画面に出す
async function busy(button, label, fn) {
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  show('');
  try {
    await fn();
  } catch (e) {
    show(e instanceof TypeError ? 'サーバーに接続できません。起動しているか確認してください。' : e.message);
  } finally {
    button.textContent = before;
    button.disabled = false;
    updateRead();
  }
}

const updateRead = () => ($('read').disabled = !files.length || !$('ledger').value || !state?.apiKeyEnd);

// ---- ログイン ----
let registering = false;
async function showAuth(register) {
  $('app').hidden = $('who').hidden = true;
  $('auth').hidden = false;
  const { first } = await (await fetch('/api/welcome')).json();
  registering = register ?? first;
  $('authTitle').textContent = registering ? '利用者登録' : 'ログイン';
  $('authNote').textContent = first ? '最初に登録した人が管理者になります。' : '';
  $('authNote').hidden = !first;
  $('inviteBox').hidden = !registering || first;
  $('invite').required = registering && !first;
  $('loginPassword').autocomplete = registering ? 'new-password' : 'current-password';
  $('loginPassword').minLength = registering ? 10 : 0;
  $('loginPassword').placeholder = registering ? '10文字以上' : '';
  $('authSubmit').textContent = registering ? '登録してはじめる' : 'ログイン';
  $('authSwitch').textContent = registering ? 'ログインはこちら' : 'はじめて使う方（招待コードが必要です）';
  $('authSwitch').hidden = first;
}
// 前の利用者の内容を残さないよう、ログイン状態が変わったら画面を読み込み直す
function reload() {
  rows = [];
  location.replace('/');
}
$('authSwitch').onclick = () => showAuth(!registering).catch((e) => show(e.message));
$('authForm').onsubmit = (e) => {
  e.preventDefault();
  busy($('authSubmit'), '確認中…', async () => {
    await api(registering ? 'register' : 'login', { name: $('loginName').value, password: $('loginPassword').value, invite: $('invite').value });
    reload();
  });
};
$('logout').onclick = () => {
  if (rows.length && !confirm('まだ保存していない内容があります。ログアウトしますか？')) return;
  busy($('logout'), 'ログアウト中…', async () => { await api('logout', {}); reload(); });
};

// ---- 設定 ----
function renderSettings() {
  $('name').textContent = state.user.name;
  $('keyState').textContent = state.apiKeyEnd ? `APIキー登録済み（末尾 ${state.apiKeyEnd}）` : 'APIキーが未登録です。登録すると読み取りが使えます。';
  $('keyState').className = state.apiKeyEnd ? '' : 'alert';
  $('keyRemove').hidden = !state.apiKeyEnd;
  $('admin').hidden = !state.user.admin;
  if (!state.user.admin) return;
  $('inviteCode').textContent = state.invite;
  $('addresses').textContent = state.addresses.length ? `　同じネットワークの端末から開くアドレス: ${state.addresses.join(' または ')}` : '';
  $('members').replaceChildren(
    ...state.members.filter((m) => m.id !== state.user.id).map((m) =>
      el('div', { className: 'account' }, m.name,
        el('button', { type: 'button', className: 'link plain', textContent: 'パスワード再発行', onclick: async () => {
          if (!confirm(`${m.name} のパスワードを再発行しますか？ 今のパスワードは使えなくなります。`)) return;
          try { show(`${m.name} の新しいパスワード: ${(await api('members/reset', { id: m.id })).password}　本人に伝え、ログイン後に変更してもらってください。`, 'ok'); } catch (e) { show(e.message); }
        } }),
        el('button', { type: 'button', className: 'link', textContent: '削除', onclick: async () => {
          if (!confirm(`${m.name} を削除しますか？ 登録したAPIキーと保存先も消えます。台帳ファイルは消えません。`)) return;
          try { await api('members/remove', { id: m.id }); await refreshSettings(); } catch (e) { show(e.message); }
        } }))),
  );
}
async function refreshSettings() {
  state = await api('state');
  renderSettings();
  updateRead();
}
$('keyForm').onsubmit = (e) => {
  e.preventDefault();
  busy($('keySave'), '確認中…', async () => {
    await api('key', { key: $('key').value });
    $('key').value = '';
    await refreshSettings();
    show('APIキーを登録しました。', 'ok');
  });
};
$('keyRemove').onclick = async () => {
  if (!confirm('APIキーの登録を削除しますか？')) return;
  try { await api('key/remove', {}); await refreshSettings(); } catch (e) { show(e.message); }
};
$('passwordForm').onsubmit = (e) => {
  e.preventDefault();
  busy($('passwordSave'), '変更中…', async () => {
    await api('password', { current: $('current').value, password: $('newPassword').value });
    $('passwordForm').reset();
    show('パスワードを変更しました。ほかの端末はログアウトされます。', 'ok');
  });
};

// ---- 1. 保存先 ----
async function loadState() {
  state = await api('state');
  $('app').hidden = $('who').hidden = false;
  renderSettings();
  account ||= memory.get('account');
  if (!state.accounts.some((a) => a.id === account)) account = state.accounts[0]?.id ?? '';
  const label = (id) => state.providers.find((p) => p.id === id).label;
  $('accounts').replaceChildren(
    ...state.accounts.map((a) =>
      el('div', { className: 'account' },
        el('label', {},
          el('input', { type: 'radio', name: 'account', checked: a.id === account, onchange: () => { account = a.id; loadLedgers().catch((e) => show(e.message)); } }),
          `${a.label ?? label(a.provider)}　${a.email}`),
        a.provider === 'local' ? '' : el('button', { type: 'button', className: 'link', textContent: '登録を解除', onclick: async () => {
          if (!confirm(`${a.email} の登録を解除しますか？ 台帳ファイルは消えません。`)) return;
          try { await api('accounts/remove', { account: a.id }); await loadState(); } catch (e) { show(e.message); }
        } }))),
  );
  $('providers').replaceChildren(
    ...state.providers.filter((p) => p.ready).map((p) =>
      el('button', { type: 'button', textContent: `${p.label} を登録`, onclick: () => (location.href = `/auth/${p.id}`) })),
  );
  await loadLedgers();
}

async function loadLedgers(select) {
  memory.set('account', account);
  $('ledgerBox').hidden = !account;
  ledgers = [];
  fillLedgers();
  if (!account) return;
  const forAccount = account;
  const result = (await api('ledgers', { account })).ledgers;
  if (forAccount !== account) return; // 読み込み中に別のアカウントへ切り替えた
  ledgers = result;
  fillLedgers(select ?? memory.get('ledger'));
  await loadStores();
}

function fillLedgers(selected) {
  $('ledger').replaceChildren(
    ...(ledgers.length ? ledgers.map((l) => el('option', { value: l.id, textContent: l.name, selected: l.id === selected })) : [el('option', { value: '', textContent: '台帳がありません。下で作成してください' })]),
  );
  updateRead();
}

async function loadStores() {
  const id = $('ledger').value;
  $('open').hidden = !id;
  stores = new Map();
  if (id) {
    memory.set('ledger', id);
    $('open').textContent = account === 'local' ? '台帳のコピーをダウンロード' : '台帳を開く';
    $('open').href = ledgers.find((l) => l.id === id).url;
    const list = (await api('stores', { account, ledger: id })).stores;
    if (id !== $('ledger').value) return;
    // 台帳のVLOOKUPと同じく、番号が重複していれば先にある店舗を使う
    for (const s of list) if (!stores.has(s.no)) stores.set(s.no, s.name);
  }
  $('storeList').replaceChildren(...[...stores].map(([no, name]) => el('option', { value: no, textContent: name })));
  renderRows();
}

$('ledger').onchange = () => loadStores().catch((e) => show(e.message));
$('create').onclick = () =>
  busy($('create'), '作成中…', async () => {
    const { ledger } = await api('ledgers/create', { account, month: $('month').value });
    await loadLedgers(ledger.id);
    show(`${ledger.name} を作成しました。`, 'ok');
  });

// ---- 2. 写真・PDF ----
const isPdf = (f) => f.type === 'application/pdf';
async function encode(blob, name) {
  const url = await new Promise((resolve, reject) => {
    const f = new FileReader();
    f.onload = () => resolve(f.result);
    f.onerror = () => reject(new Error(`${name} を読み込めませんでした。`));
    f.readAsDataURL(blob);
  });
  return { type: blob.type, data: url.split(',')[1], url: URL.createObjectURL(blob), name };
}

async function toJpeg(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(`${file.name} を開けませんでした。JPEG・PNGの写真かPDFを選んでください。`);
  }
  // 2000pxあれば印字は十分読め、20枚でもAPIの上限(20MB)にほぼ収まる
  const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = el('canvas', { width: Math.round(bmp.width * scale), height: Math.round(bmp.height * scale) });
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8));
  return encode(blob, file.name);
}

async function addFiles(added) {
  show('');
  for (const f of added) {
    if (files.length >= state.maxFiles) { show(`一度に読み取れるのは${state.maxFiles}件までです。残りは保存後に追加してください。`); break; }
    try {
      const pdf = isPdf(f) || /\.pdf$/i.test(f.name);
      const file = pdf ? await encode(new Blob([f], { type: 'application/pdf' }), f.name) : await toJpeg(f);
      const size = files.reduce((sum, x) => sum + x.data.length, file.data.length);
      if (size > state.maxBytes) throw new Error(`${f.name} を加えると一度に送れる大きさを超えます。先に今の分を保存するか、PDFを分けてください。`);
      files.push(file);
    } catch (e) { show(e.message); }
  }
  renderFiles();
}

function renderFiles() {
  $('photos').replaceChildren(
    ...files.map((f, i) =>
      el('figure', { title: f.name }, isPdf(f) ? el('div', { className: 'pdf', textContent: 'PDF' }) : el('img', { src: f.url, alt: '' }), el('span', { className: 'filename', textContent: f.name }),
        el('button', { type: 'button', className: 'link', textContent: '外す', onclick: () => { files.splice(i, 1); renderFiles(); } }))),
  );
  updateRead();
}

$('files').onchange = async (e) => { const added = [...e.target.files]; e.target.value = ''; await addFiles(added); };
$('drop').ondragover = (e) => { e.preventDefault(); $('drop').classList.add('over'); };
$('drop').ondragleave = () => $('drop').classList.remove('over');
$('drop').ondrop = (e) => { e.preventDefault(); $('drop').classList.remove('over'); addFiles(e.dataTransfer.files); };
for (const id of ['company', 'person']) {
  $(id).onchange = () => memory.set(id, $(id).value);
}

$('read').onclick = () => {
  if (rows.length && !confirm('まだ保存していない内容があります。読み取り直すと消えますが、よろしいですか？')) return;
  return busy($('read'), '読み取り中…（1分ほどかかることがあります）', async () => {
    const used = [...files];
    const result = await api('read', { account, ledger: $('ledger').value, files: used.map(({ type, data }) => ({ type, data })) });
    if (!result.rows.length) throw new Error('集金の内容を読み取れませんでした。文字がはっきり写っているか確認してください。');
    rowFiles = used;
    rows = result.rows.map((r) => ({
      values: { ...Object.fromEntries(state.columns.map((c) => [c.key, r[c.key] ?? ''])), B: $('company').value, C: r.C || $('person').value },
      unsure: r.unsure,
      files: r.photos.map((n) => used[n - 1]).filter(Boolean),
      page: r.page,
      storeName: r.storeName,
    }));
    renderRows();
    $('review').scrollIntoView({ behavior: 'smooth' });
  });
};

// ---- 3. 確認 ----
const num = (v) => Number(String(v).normalize('NFKC').replace(/[,¥\\円\s]/g, '')) || 0;

function renderRows() {
  $('review').hidden = !rows.length;
  $('rows').replaceChildren(...rows.map(renderRow));
}

function preview(f, page) {
  if (!isPdf(f)) return el('a', { href: f.url, target: '_blank' }, el('img', { src: f.url, alt: `${f.name} を拡大` }));
  const src = `${f.url}#page=${Number(page) || 1}`; // 根拠のページを開く
  return el('div', {}, el('iframe', { src, title: f.name, loading: 'lazy' }), el('a', { href: src, target: '_blank', textContent: 'PDFを大きく開く' }));
}

function renderRow(row, index) {
  const title = el('h3');
  const total = el('span', { className: 'total' });
  const alert = el('p', { className: 'alert' });
  const refresh = () => {
    const v = row.values;
    const store = stores.get(v.F.normalize('NFKC').trim());
    title.textContent = `${index + 1}件目　${store ?? '店舗未確定'}`;
    total.textContent = `合計 ${(num(v.I) + num(v.J) + num(v.K) + num(v.M)).toLocaleString()}円`;
    const notes = [];
    if (!store) notes.push(v.F ? `店舗番号 ${v.F} は基本データにありません。` : `店舗番号を入力してください。${row.storeName ? `（読み取った店舗名: ${row.storeName}）` : ''}`);
    if (v.L && !v.K) notes.push('マルチ端末（C）が空欄です。実際の回収額を入れないと合計に含まれません。');
    if (v.L && v.K && num(v.K) !== num(v.L)) notes.push(`マルチ端末の回収額とデータに ${(num(v.K) - num(v.L)).toLocaleString()}円 の差があります。`);
    alert.textContent = notes.join(' ');
  };

  const input = (c) => {
    const props = {
      value: row.values[c.key],
      className: row.unsure.includes(c.key) ? 'unsure' : '',
      oninput: (e) => { row.values[c.key] = e.target.value; refresh(); },
    };
    if (c.type === 'stock') {
      const s = el('select', props, ...['', 'あり', 'なし', '－'].map((v) => el('option', { value: v, textContent: v })));
      s.value = row.values[c.key];
      row.values[c.key] = s.value; // 選択肢にない値は空欄に戻す
      return s;
    }
    if (c.key === 'T') return el('textarea', { ...props, rows: 2 });
    const i = el('input', { ...props, type: { date: 'date', time: 'time' }[c.type] ?? 'text', autocomplete: 'off' });
    if (c.type === 'date' || c.type === 'time') row.values[c.key] = i.value;
    if (c.type === 'int') i.inputMode = 'text'; // マイナスを入力できるキーボードにする
    if (c.key === 'F') i.setAttribute('list', 'storeList');
    return i;
  };

  const groups = Map.groupBy(state.columns, (c) => c.group);
  const fields = [...groups].map(([name, cols]) =>
    el('fieldset', {}, el('legend', { textContent: name }),
      el('div', { className: 'grid' }, ...cols.map((c) => el('label', { className: c.key === 'T' ? 'field wide' : 'field' }, c.label, input(c))))));
  const node = el('div', { className: 'row' },
    el('div', {}, ...row.files.map((f) => preview(f, row.page))),
    el('div', {},
      el('div', { className: 'head' }, title, total,
        el('button', { type: 'button', className: 'link', textContent: 'この件を削除', onclick: () => { rows.splice(index, 1); renderRows(); } })),
      alert, ...fields));
  refresh();
  return node;
}

$('save').onclick = () =>
  busy($('save'), '保存中…', async () => {
    const body = { account, ledger: $('ledger').value, rows: rows.map((r) => r.values) };
    let result;
    try {
      result = await api('save', body);
    } catch (e) {
      if (!e.duplicates || !confirm(`${e.message}\nそれでも保存しますか？`)) throw e;
      result = await api('save', { ...body, allowDuplicates: true });
    }
    const count = rows.length;
    files = files.filter((f) => !rowFiles.includes(f));
    rows = [];
    renderRows();
    renderFiles();
    show(`${count}件を台帳の${result.first}〜${result.last}行目に保存しました。`, 'ok');
  });

window.onbeforeunload = () => (rows.length ? true : undefined);

const now = new Date();
$('month').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
const error = new URLSearchParams(location.search).get('error');
history.replaceState(null, '', '/');
async function start() {
  const res = await fetch('/api/state');
  if (res.status === 401) return showAuth();
  await loadState();
  for (const id of ['company', 'person']) $(id).value = memory.get(id);
  $('settings').open = !state.apiKeyEnd;
}
start().catch((e) => show(e.message)).then(() => error && show(error));
