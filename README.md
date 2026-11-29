# Tinduh

英単語をスワイプで学ぶ、スマートフォン向けのWebアプリです。

## ローカル起動

Node.js 22.22以降の22系、または24以降とnpmを使用します。

```sh
npm ci
npm run dev
```

起動時に表示されるローカルURLを開きます。既定は `http://127.0.0.1:3000` です。WindowsでPowerShellの実行ポリシーが `npm.ps1` をブロックする場合は、`npm.cmd` を使用してください。

## 操作

- カードの左右をタップするか、上部のインジケーターを押して4ページを切り替えます。
- 右スワイプはDope、左スワイプはNopeです。下のボタンでも判定できます。Rewindで直前の判定を取り消せます。
- Page 1とPage 4の丸いスピーカーで手動再生できます。上部のスピーカーは自動再生の切替です。自動再生は最初の操作以降に有効になります。
- MODEからJSONLの貼り付けとファイル選択ができます。Preview Importで追加、重複、エラーの件数を確認してから登録します。正式な `senses` 配列と、単一の意味をトップレベルに持つ従来形式の両方に対応します。フォームの「サンプル投入」で両形式を確認できます。

ローカル版は5語のサンプルから始まります。学習状態と追加データは開いているページのメモリに保持され、再読み込みすると初期状態に戻ります。環境変数の設定は不要です。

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

語彙本文はローカルの語彙ストアが管理し、学習セッションはID順・判定・閲覧時刻などを管理します。将来は表示カードと先読み分を取得する処理を、出題順やRewindとは独立して追加できます。

## 確認コマンド

```sh
npm run typecheck
npm test
npm run build
```
