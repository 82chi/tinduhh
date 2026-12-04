# 選択式学習の本番反映と復旧

## 反映前

1. 対象のVercelプロジェクトとNeon本番ブランチを照合する。反映直前は学習と語彙投入を止め、確認が終わるまで既存タブの操作を控える。
2. 本番ブランチの復元可能期間を確認し、直前の時刻・復元点と現在のデプロイIDを控える。長期保存が必要なら直接接続で `pg_dump --schema=tinduh --format=custom` を実行し、機密扱いで保管する。Neon Authは別の復旧対象とする。
3. 下記の照合値を保存する。隔離先で接続・認証・学習状態・復元点を一度照合してから公開する。
4. 初回同期の応答サイズを隔離環境で測る。20,000語の多数を判定済みとし、Dope復習中の長いIDとRewindを含むケースも確認する。分割応答の上限は512 KiBで、Vercel Functionsの4.5 MBに対して余裕を確保する。 [Vercelの応答サイズ上限](https://vercel.com/docs/functions/limitations#request-body-size)

```sql
SELECT revision, checkpoint_revision, checkpoint->>'version' AS format
FROM tinduh.study_state WHERE singleton;
SELECT (SELECT count(*) FROM tinduh.words) AS words,
       (SELECT count(*) FROM tinduh.word_senses) AS senses,
       (SELECT count(*) FROM tinduh.word_progress) AS progress,
       (SELECT count(*) FROM tinduh.prestige_stamps) AS stamps,
       (SELECT count(*) FROM tinduh.request_receipts) AS receipts;
```

## 段階的に有効化する

1. 新旧のチェックポイントと操作を読める版を `TINDUH_SELECTIVE_STUDY=false` で公開する。
2. 所有者のサインイン、既存の件数・達成日・出題位置、保護APIの認証を確認する。各端末の保留操作を同期してブラウザを更新する。
3. `TINDUH_SELECTIVE_STUDY=true` を反映したデプロイに切り替える。PCとiPhoneで選択・判定・Rewindを試し、二重加算や別の語への誤適用がないことを確認する。

## 選択式学習を一時停止する

1. 新旧互換のサーバー版を使い、環境変数を `false` に変更して反映する。
2. 開いている画面では次回の同期確認、または再読み込みで選択を解除し、通常学習へ戻る。再開前に最新の件数、スタンプ、リビジョンを照合する。
3. 再度 `true` にする場合は再反映し、通常状態の出題位置を保ったままカテゴリに入れることを確認する。

新形式を書き込んだ後に旧リーダーだけの版を接続する場合、新しい操作や選択中の状態を正しく復元できない。データの巻き戻しが必要な場合は、まず一時停止し、復元先を別ブランチに作る。リビジョンと上記の件数に加えて、復元点以降の語彙追加・判定・スタンプを照合してから接続先を選ぶ。公開中のDBを直接上書きする手順は使わない。

## 初回同期の切り戻し

同期の保存形式は従来と共通。小さい状態は先頭カードと一緒に取得する。分割時は全チャンクのリビジョン、位置、サイズ、ハッシュを照合し、最新のリビジョンを確認してから画面へ適用する。再取得に失敗した場合は画面のRetryで最初からやり直せる。

従来の `/api/study` が4,000,000バイト以内で返ることを確認できる場合は、`TINDUH_SPLIT_SYNC=false` で取得方式を切り戻せる。大きい状態では分割同期を有効に保ち、選択式学習に問題がある場合は `TINDUH_SELECTIVE_STUDY=false` を使う。旧クライアントがHTTP 413を受けた場合は、Safariまたはホーム画面のTinduhを開き直し、最新版に更新する。

## iPhone実機での最終確認

1. 隔離プレビューをSafariで開き、ログイン後に最初のカードと4ページを確認する。長い例文をカード内でスクロールし、画面全体は縦に動かず操作ボタンが見えることを確認する。
2. 選択・解除と両方向のスワイプを試し、音声を手動で再生して、初回操作後の自動再生も確認する。
3. 共有メニューからホーム画面に追加し、アイコンから開く。PCでカテゴリとページを変え、iPhoneを前面に戻して反映を確認する。
4. 機内モードでキャッシュ済みのカードを数枚判定し、通信を戻して再送と件数を確認する。未先読みのカードでは再接続案内とRetryを確認する。
5. 起動時の `Synchronizing…` が見えている間に通信を切る。通信を戻し、エラー画面のRetryで正しいカードへ戻ることを確認する。同期中にアプリを閉じた場合も、開き直してから操作が可能になることを確認する。
