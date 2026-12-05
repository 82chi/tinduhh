# Phase 6.1の隔離検証

`TINDUH_MULTI_USER` と `TINDUH_INVITES_ENABLED` の既定値は `false`。Phase 6.1の移行・実行経路は本番接続を拒否する。`DATABASE_MIGRATION_URL` は隔離Neonの直接接続、`DATABASE_URL` は同じ隔離Neonの `tinduh_runtime` 接続にする。`TINDUH_ISOLATED_DB_HOST` と `TINDUH_ISOLATED_AUTH_HOST` を確認し、Owner IDとメールアドレスは移行元の認証データと一致させる。セッションとレート制限に使う秘密は個別環境に設定する。Gitやログには出力しない。

## 移行と比べ方

1. 移行元の復元点を残し、専用の隔離先で `TINDUH_MULTI_USER=true` を指定して `npm run db:migrate` を実行する。`002` が新しいテーブルとOwnerの対応付け、`003` がパスワード変更との競合防止を含む認証補助を追加する。旧テーブルとNeon管理のテーブルはそのまま残る。
2. `tinduh_runtime` を専用の隔離接続で使えるようにする。ロールにテーブル所有権、DDL、`BYPASSRLS`、認証資格情報の直接読み取り権限を与えない。所有者とランタイムは別の資格情報を使う。
3. 旧・新テーブルをOwner IDで絞り、同じ列を順序固定でハッシュする。チェックポイントと後続操作を再生し、学習状態、リビジョン、Rewind、設定が一致することを確認する。
4. Memberのテストは既存Ownerを含まない専用受信箱とテスト用パスワードで実施する。Neon Authで自由登録を閉じ、メール確認はMemberの招待確定時に判定する。

## 招待と同期の境界

Ownerの発行・取消は `/api/members/invitations`、停止・再開は `/api/members/status`。招待の受け付けは `/join`、初回と通常のパスワード設定は `/reset-password`。自動のID作成には隔離先に限定した管理資格情報が必要。隔離環境ではNeon管理APIであらかじめ作成したテストIDも利用できる。新規の認証IDだけでは学習セッションを発行しない。

`GET /api/auth/session` から本人のIDを得る。Memberの判定は、同じ本人IDの `X-Tinduh-Account` とv2コマンドが必須。ヘッダーは取り違えの検知にだけ使い、認証にはCookieを使う。分割同期の署名付きキーは本人・学習リビジョン・語彙世代・形式・圧縮方式に限定される。既存UIと端末outboxの統合はPhase 6.2で行う。

## 切り戻し

Member登録前は隔離先で旧接続と `TINDUH_MULTI_USER=false` を使って旧Ownerの状態を照合できる。登録後は `TINDUH_INVITES_ENABLED=false` にして発行と登録を止める。ユーザー別のテーブル、利用中のMember、保留操作を維持し、旧Owner専用版には戻さない。DB復元が必要になった場合は、別ブランチに復元して照合してから接続先を判断する。
