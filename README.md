# Tinduh

英単語をスワイプで学ぶ、スマートフォン向けのWebアプリです。

## ローカル起動

Node.js 22.22以降の22系、または24以降とnpmを使用します。

```sh
npm ci
npm run dev
```

起動時に表示されるローカルURLを開きます。既定は `http://127.0.0.1:3000` です。WindowsでPowerShellの実行ポリシーが `npm.ps1` をブロックする場合は、`npm.cmd` を使用してください。

### Neonと所有者の初回設定

1. `.env` が未作成の場合は `.env.example` をコピーします。Tinduh専用ブランチのプール接続を `DATABASE_URL`、直接接続を `DATABASE_MIGRATION_URL`、Managed Better Auth URLを `NEON_AUTH_BASE_URL` に設定します。接続情報はサーバーだけが読み込みます。
2. スキーマ未適用のブランチでは、対象を確認して `npm run db:migrate` を実行します。
3. `.env` の `TINDUH_OWNER_EMAIL` を自分のアドレスに設定します。同じブランチのNeon Authで、メール・パスワード認証を有効にし、所有者の初回登録中だけ新規登録を許可します。ローカルの初回登録ではメール送信・メール確認をオフにした設定を使用します。
4. 次のPowerShellでパスワードを入力します。登録スクリプトはNeon Authが返したユーザーIDを `.env` に記録します。登録後はNeon Authで新規登録を無効に戻します。

```powershell
$tinduhPassword = Read-Host 'Tinduhのパスワード（16文字以上）' -AsSecureString
[PSCredential]::new('tinduh-owner', $tinduhPassword).GetNetworkCredential().Password | npm.cmd run auth:enroll
```

起動または再起動後、メールとパスワードでサインインします。アプリは登録済みの所有者IDだけに学習・登録APIを許可します。ログアウトはMODE画面から行えます。スマートフォンから使う場合は同じサーバーをHTTPS経由で開き、実際のHTTPSオリジンを `TINDUH_ORIGIN` とNeon Authの信頼済みオリジンに設定します。

### Vercelでの公開とiPhoneからの利用

- VercelのProductionに `DATABASE_URL`、`NEON_AUTH_BASE_URL`、`TINDUH_ORIGIN` を設定します。所有者登録後に `TINDUH_OWNER_EMAIL` と `TINDUH_OWNER_ID` もProduction環境変数に設定し、再デプロイします。Previewには本番DBの接続情報を設定しません。
- iPhoneのSafariで本番URLを開き、共有メニューで「ホーム画面に追加」を選びます。「Webアプリとして開く」が表示される場合はオンにしてから追加します。アイコンから開いてサインインしてください。
- タップでカードのページを切り替え、左右スワイプとRewindを試します。最初に画面を操作してから音声の自動・手動再生を確認してください。ホーム画面に戻り、アプリを終了して開き直した後、カード・ページ・進捗が復元されることを確認します。最後にPCで進めた状態がiPhoneに反映されることを確認します。

## 操作

- カードの左右をタップするか、上部のインジケーターを押して4ページを切り替えます。
- 右スワイプはDope、左スワイプはNopeです。下のボタンでも判定できます。Rewindで直前の判定を取り消せます。
- 上部にPrestige 1〜10のスタンプと達成日を表示します。Prestige 11以降も周回と達成履歴の記録は続きます。
- 進捗欄には現在のPrestigeのDope・Nope・Unseenの件数と割合を表示します。項目を選ぶと現在の対象を一巡し、通常学習の続きへ戻ります。同じ項目を再タップすると途中でも通常学習に戻れます。
- 選択式学習を一時停止する場合は、サーバー環境変数 `TINDUH_SELECTIVE_STUDY=false` を設定します。保存済みの操作・履歴を読めるこの版を使い、画面では通常学習に戻ります。 [本番反映と復旧・iPhone確認手順](docs/study-ui-release.md)
- Page 1とPage 4の丸いスピーカーで手動再生できます。上部のスピーカーは自動再生の切替です。自動再生は最初の操作以降に有効になります。
- MODEからJSONLの貼り付けとファイル選択ができます。Preview Importで追加、重複、エラーの件数を確認してから登録します。正式な `senses` 配列と、単一の意味をトップレベルに持つ従来形式の両方に対応します。フォームの「サンプル入力」で両形式をプレビューできます。

新規DBには語彙が入っていません。サインインし、MODEからファイルを選択または貼り付け、Preview Import → Add / Apply の順で登録します。音声設定、ページ、進捗、直前のRewindはNeonへ保存されます。接続障害時の学習操作は端末に保持されます。ファイル登録の結果が不明な場合は同じ内容を選択し、Preview Import → Retry Import を実行すると、同じリクエストIDで結果を照会・再送できます。

## 語彙JSONL

1行に1単語を記載します。既存の `source` とルートの `pos`、従来の単一意味形式も使えます。新しい形式では各意味に `senseKey` と `pos` を付け、`sources` に複数の出典、`cefr` に推定の A1〜C2 を指定できます。`exampleSource` は作品名などの出典、`exampleType` は `verified_quote`、`inspired`、`original` のいずれかです。

新規語には任意の安定した `id` を指定できます。省略時は正規化された単語から `word:単語` を作ります。旧形式で意味のキーが省略されている場合は `sense-1`、`sense-2` のように採番します。

```jsonl
{"id":"exam-set-out","word":"set out","cefr":"C1","sources":["Past Exam","Reading"],"senses":[{"senseKey":"begin","pos":"phrasal verb","synonyms":["begin"],"definition":"To begin with a purpose.","meaning":"着手する","example":"They set out to compare the results.","translation":"彼らは結果の比較に着手した。","exampleSource":null,"exampleType":"original"}]}
```

通常のインポートでは、正規化した単語が既存語と一致するとスキップします。`"operation":"UPDATE"` を明示すると、既存の `id` または単語を指定して更新できます。指定した意味の `senseKey` と入力フィールドで対象を絞り、他の意味、単語ID、学習状態を保持します。複数の意味を持つ単語の意味更新ではキーの指定が必要です。未登録の意味キーを追加する場合は、その意味の必須項目をすべて指定します。

```jsonl
{"operation":"UPDATE","id":"exam-set-out","senses":[{"senseKey":"begin","example":"They set out to compare two methods.","translation":"彼らは2つの手法の比較に着手した。"}]}
```

初期利用は英検1級過去問から抽出済みの728語を想定しています。収録目標は10,000語で、20,000語以上への拡張を想定しています。リリース時の必須件数やアプリ固有の語数上限はありません。

行単位の機械可読な定義は [tinduh-vocabulary.schema.json](schemas/tinduh-vocabulary.schema.json)、入力例は [tinduh-vocabulary.sample.jsonl](examples/tinduh-vocabulary.sample.jsonl) にあります。ID、正規化単語、意味キーは各1,024 UTF-8バイトまでです。語彙数の上限はありません。インポートAPIは1リクエストの原文を24,000,000文字まで受け取り、DBへ200単語ずつ書き込みます。更新の途中で失敗した場合は登録全体をロールバックします。

別チャットにはスキーマとサンプルを添付し、UTF-8のJSONLとして1行に1オブジェクトを出力するよう指定してください。投入前に、ファイルをローカルで行単位に検証できます。

```sh
npm run vocab:validate -- examples/tinduh-vocabulary.sample.jsonl
npm run vocab:validate -- "path/to/your-vocabulary.jsonl"
```

ファイル検証ではJSON構文と正式スキーマを確認します。Preview Importでは、正規化した語のファイル内・DB内重複、既存IDや意味キーを使った更新可否も確認します。収録総数を照合するときは、対象ブランチのSQL Editorで投入前後に `SELECT count(*) FROM tinduh.words;` を実行し、差分が追加件数と一致することを確認してください。学習画面の分母は、達成済みPrestigeを表示中は当時の出題数を示します。

Vercel本番のリクエスト本文の上限は4.5 MBです。大きな初回データは行単位で複数のJSONLファイルに分け、各ファイルのプレビューと登録を順に行います。まず検証済みの100〜1,000語単位を目安にし、サイズの大きいファイルはさらに分けてください。登録はNeonへ反映され、語彙追加時のVercel再デプロイは不要です。

## Phase 3のデータとAPI

- `words` は正規化見出しのUNIQUE制約を持ち、`word_senses` は `(word_id, sense_key)` を主キーにしています。`word_progress` と `prestige_stamps` は語彙本文と別のテーブルです。
- `study_state` は学習チェックポイントとリビジョンを保存します。`request_receipts` は再送照合とチェックポイント以後の操作復元に使用します。登録と学習操作は同じ状態行をロックして整合性を保ちます。
- `GET /api/study` はIDキューと学習状態を取得します。カード本文は `POST /api/cards` で通常32語分を先読みし、端末内で再利用します。`GET /api/study/revision` で別端末の保存を検知します。
- `POST /api/study/commands` は判定、Rewind、次Prestige、ページ、音声設定を保存します。`POST /api/vocabulary/preview` と `POST /api/vocabulary/import` はDBに照らして検証・登録します。
- 通常の判定ではコマンドを送り、保存リビジョンだけを受け取ります。学習状態全体は、初回表示・再読み込み・次のPrestige開始・語彙登録・他端末での変更や競合からの復帰時に取得します。前景では約15秒間隔でリビジョンを確認し、再接続時や画面に戻った際も変更を確認します。確認の開始時と応答時で端末のリビジョンが一致するときに、応答を全体同期の判定に使います。

## バックアップと復元

1. 通常はTinduhのNeonコンソールで、変更前のブランチまたは保持期間内の復元点から検証用ブランチを作ります。まず検証用ブランチへ接続し、語彙数、スタンプ、学習画面と認証を確認します。
2. 長期保存には直接接続用のPostgreSQLサービス `tinduh_backup` をローカルに設定し、`pg_dump --dbname=service=tinduh_backup --schema=tinduh --format=custom --file=tinduh.dump` を実行します。ダンプは機密扱いで保管します。
3. 別の空の復元用DBを `tinduh_restore` サービスとして設定し、`pg_restore --dbname=service=tinduh_restore --exit-on-error --no-owner --no-acl tinduh.dump` を実行します。検証後に接続先を切り替えます。TinduhスキーマのダンプとNeon管理のAuthは別の復旧対象です。復元後にアプリを再起動してチェックポイントのキャッシュを更新します。

切り替え前は、書き込みを止めて最後の復元点を記録します。復元先で `words`、`word_senses`、`word_progress`、`prestige_stamps`、`request_receipts` の件数と、`study_state` の `revision`・`checkpoint_revision` を照合し、サインインと学習再開を確認します。分岐元の接続設定は、切り替え後の検証が終わるまで安全に保管してください。

## 確認コマンド

```sh
npm run typecheck
npm test
npm run build
```
