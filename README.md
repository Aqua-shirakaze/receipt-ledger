# レシート集金台帳

レシートの写真やPDFをAI(Google Gemini)が読み取り、「集金管理台帳」と同じ形の Google スプレッドシート または Excel(OneDrive)に1行ずつ追記するサイトです。利用者ごとにログインし、APIキーと保存先は各自のものを使います。

## 起動

```
npm start
```

Node.js 22以降が必要です。追加のインストールはありません。

ブラウザで http://localhost:3000 を開きます。停止は Ctrl+C です。

### 初めて使うPCでの準備

店舗情報を含む `template/ledger.xlsx` はGitHubに入れていません。元の集金管理台帳のExcelから作ります。

```
python scripts/build-template.py 元ファイル.xlsx template/ledger.xlsx
```

### このPCで常に動かす(Windows)

```
powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1
```

サインインすると自動で起動し、止まっても1分以内に起動し直します。`.env` やプログラムを変えたときも、同じコマンドで起動し直せます。記録は `data/server.log` に残ります。やめるときは末尾に ` -Remove` を付けます。`npm start` とは同時に使えません。

## 初回の設定(管理者)

1. 起動してすぐに、自分の利用者登録をします。**最初に登録した人が管理者**になります。
2. `.env.example` を `.env` という名前でコピーし、使う保存先を下の手順で設定して、起動し直します。この設定は全員で共用です。
3. 使ってもらう人に、サイトのアドレスと「設定」に出る招待コードを伝えます。

AIのAPIキーは `.env` ではなく、利用者がそれぞれサイトの「設定」で登録します。料金は各自のキーに請求されます。無料枠のキーでは、送った写真やPDFをGoogleが製品の改善に使い、担当者が見ることがあるため、業務ではお支払いを設定したキーを使ってください。使うモデルは `receipt.js` の `MODEL` で変えられます。

### Google スプレッドシートに保存する場合

1. https://console.cloud.google.com/ でプロジェクトを作り、「Google Drive API」と「Google Sheets API」を有効にする
2. 「Google Auth Platform」でアプリ名などを入力し、対象を「外部」にして「アプリを公開」する(テスト中のままだと7日ごとに再登録が必要)
3. データアクセス(スコープ)に `drive.file` を追加する
4. クライアントを種類「ウェブ アプリケーション」で作り、承認済みのリダイレクト URI に `http://localhost:3000/auth/google/callback` を入れる
5. クライアントIDとシークレットを `.env` に入れる

### Excel(OneDrive)に保存する場合

1. https://entra.microsoft.com/ の「アプリの登録」で新規登録し、「任意の組織のアカウントと個人用 Microsoft アカウント」を選ぶ
2. リダイレクト URI に種類「Web」で `http://localhost:3000/auth/microsoft/callback` を入れる
3. 「API のアクセス許可」で Microsoft Graph の委任 `Files.ReadWrite` を追加する
4. 「証明書とシークレット」でシークレットを作り、アプリケーション(クライアント)IDとシークレットの「値」を `.env` に入れる

職場・学校アカウントのOneDriveを想定しています。個人用OneDriveはMicrosoftの資料で対応可否の記載が分かれているため、先に1件保存して確認してください。

## 使い方

0. 初回だけ、招待コードで登録し、「設定」で自分のAPIキーを入れる(Google Gemini のキー。 https://aistudio.google.com/apikey で作成)
1. 保存先のアカウントを登録し、年月を選んで「台帳を作成」する
2. 写真やPDFを選び(一度に20件・合計約13MBまで、複数店舗や複数ページでも可)、「AIで読み取る」を押す
3. 写真やPDFと見比べて直し、「台帳に保存」を押す

- 店舗名と合計は台帳の数式が自動で出します。
- マルチ端末のレシートの金額は「（C）データ」に入ります。実際の回収額「マルチ端末（C）」は、写真やPDFに書かれていなければ自分で入力します。
- 選べる台帳は、Googleではこのサイトで作ったものだけです。Excelでは OneDrive の「集金管理台帳」フォルダにある .xlsx も選べます。

## ファイル

- `template/ledger.xlsx` 空の台帳。様式や基本データを変えたら、元のExcelから作り直します: `python scripts/build-template.py 元ファイル.xlsx template/ledger.xlsx`
- `data/` 利用者、APIキー、接続情報(暗号化済みの `db.enc` と、その鍵 `secret.key`)。両方そろうと中身を読めるので他人に渡さないでください。バックアップは2つ一緒に取ります。
- `npm test` 動作確認

## 利用者の管理

- パスワードを忘れた人には、管理者が「設定」で再発行します。
- 利用者を削除すると招待コードも新しくなります。
- 管理者自身がパスワードを忘れると再発行できません。その場合は `data` フォルダを別の場所に移して最初から登録し直します(台帳ファイルは消えません)。

## 公開する場合(ほかのPCやスマホから使う場合)

初期状態では、起動したPCのブラウザからだけ使えます。ほかの端末から使うにはHTTPSのアドレスが必要です。

1. HTTPSを受けて `http://127.0.0.1:3000` に転送する仕組み(Caddy、nginx、Cloudflare Tunnel など)を用意する。`Host` ヘッダーは元のまま渡す
2. `.env` の `BASE_URL` に `https://` のアドレスを入れる
3. Google・Microsoft のリダイレクト URI に `https://アドレス/auth/google/callback` と `https://アドレス/auth/microsoft/callback` を追加する
4. 公開する前に、管理者の登録を済ませておく

`SECRET_KEY` を設定すると、`data/secret.key` の代わりにその値を暗号化の鍵に使います。長いランダムな文字列にし、**利用者を登録する前に**決めてください。途中で変えると保存済みのデータを読めなくなります。

台帳のテンプレートには店舗の基本データが含まれ、登録した人は誰でも台帳を作れます。招待コードは店舗情報を見せてよい人にだけ渡してください。
