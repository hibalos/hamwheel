[English](README.md) | **日本語**

# Hamwheel

ハムスター向けのオープンソース回し車活動量ロガーです。**Cloudflare Void**（Workers + D1）、マイコン向けポータブルファームウェア、パラメトリック 3D プリントパーツ、そして実機不要の Python シミュレータで構成されています。

> [!WARNING]
> **実機・生体検証ステータス: シミュレータ先行の `v0.1.0`（実機・生体での未検証版）**
> - 印刷・設置の前に必ず **[`docs/safety.md`](docs/safety.md)**（英語）をお読みください。すべての電子部品・電源・ケーブルは**ケージの外側**に配置し（ケーブルは金網から **15 mm 以上**離隔）、磁石は**1 個のみ**を回し車の**外側（非走行面）**へ完全封入して取り付けます。
> - **医療・獣医療の代替ではありません**: 活動量や異常アラート（`low_activity` / `high_spike` / `offline`）はあくまで観察の補助指標であり、獣医学的診断ではありません。ペットの様子に異変を感じた場合は必ず動物病院を受診してください。

---

## Hamwheel とは（何ができるアプリ？）

ハムスターは飼い主が寝ている間や留守中に回し車で何キロも走ることがあり、「昨日どれくらい走ったのか」「普段より急に元気が落ちていないか」を目視だけで把握するのは簡単ではありません。**Hamwheel** は、ケージの**外側**に付けたセンサーで回し車の回転を自動計測し、毎日の運動量・推移・異変をわかりやすく可視化・通知するオープンソースの Web アプリ＆計測ツールキットです。

**このアプリでできること:**

- **自宅サーバー不要で毎日の運動量を自動記録**: 1 日（初期値 `00:00–24:00`、任意で正午区切りの夜行性集計にも対応）の走行距離（m / km）・回転数・活動時間・セッション数・最高速度を自動集計します。データは **Cloudflare Void**（Workers + D1）へ直接 HTTPS 送信されるため、常時稼働の PC・Raspberry Pi・`cloudflared` トンネルは不要です。
- **日本語 / 英語・タイムゾーン・ダークモード対応の軽量ダッシュボード**: PC やスマホのブラウザから、最新日のサマリー、過去 7 日間の走行距離と「前 7 日中央値」の比較グラフ、24 時間活動ヒートマップ、センサーの稼働状況を一目で確認できます。**`@ui-sdk/react` + `cn` + Tailwind CSS v4** で組んだ再利用可能な UI コンポーネント層（`app/ui/primitives/`）を採用し、画面右上から **EN / 日本語**（`?lang=`）・**IANA タイムゾーン**（`?tz=Asia/Tokyo` 等）・**ライト／ダークテーマ**を即座に切り替えられます。
- **普段との違いを自動検知して好きなツールへ通知**: 走行距離の急減（`low_activity`）、センサー異常スパイク（`high_spike`）、通信途絶（`offline`）を根拠付きで検知し、**Discord / Slack / ntfy / Grok Bot / 任意の Webhook** へ日次レポートを配信できます（任意で OpenAI 互換 LLM によるひとこと要約も追加可能・初期値 OFF）。
- **ハムスターの安全を最優先した外付け設計＆3D パーツ同梱**: 電子部品・電源・ケーブルはすべてケージ外側へ配置し（ケーブル離隔 `15 mm` 以上）、磁石は回し車外側に 1 個だけ完全封入する設計です。サポート材不要で印刷できるパラメトリック OpenSCAD モデル（`cad/`）と安全ガイド（`docs/safety.md`）を同梱しています。
- **ハードウェア購入前に 2 分で全体を体験可能**: 同梱の決定論的 Python シミュレータを使えば、7 日間の通常活動や異常検知シナリオを実機ゼロですぐ試せます。

---

## スクリーンショット

| 通常日の活動ログ（`sim-01`・`Asia/Tokyo`） | 活動量低下アラート表示（`sim-02`・`UTC`） |
|---|---|
| ![Hamwheel 日本語ダッシュボード：通常日の走行距離・7日間推移・24時間ヒートマップ・デバイス稼働状況](docs/images/dashboard-ja.png) | ![Hamwheel 日本語ダッシュボード：low_activity 活動アラートバナーとオレンジ色の強調バー](docs/images/dashboard-ja-alert.png) |
| 最新日の走行距離・活動時間・最高速度・7日中央値比、過去 7 日間の距離推移グラフ、24 時間ヒートマップ（`00:00–24:00`）、デバイス稼働状況を表示します。 | 走行距離が前 7 日中央値から大きく低下すると、根拠付きのアラートバナーとオレンジ色のバーでひと目で気づけるように強調表示します。 |

> 英語版 UI のスクリーンショットは [README.md](README.md)（`docs/images/dashboard-en.png` / `docs/images/dashboard-en-alert.png`）をご覧ください。

---

## アーキテクチャ

Hamwheel は、ケージ外側に設置したホール効果センサーまたはリードスイッチで回し車の回転数を計測し、1 分単位のテレメトリビンとして **Cloudflare Void**（Workers + D1）へ直接 HTTPS 送信します。日次 Cron で集計・異常検知・90 日パージを実行し、React 19 による SSR ダッシュボード（`@ui-sdk/react` + `cn` + Tailwind CSS v4 + インライン SVG チャート）の描画と汎用 Webhook へのレポート送信を行います。

```mermaid
flowchart TB
    subgraph Edge["エッジ / 計測ソース（すべてケージ外側のみ）"]
        ATOM["推奨: M5Stack ATOM Lite\n+ M5 Hall Unit (C++ pulsecore)"]
        PICO["代替: Pico 2 WH\n(MicroPython)"]
        MB["卓上検証: micro:bit V2\n(USB シリアル -> serial_bridge.py)"]
        SIM["シミュレータ: tools/sim\n(実機不要 Python CLI)"]
    end

    subgraph Cloud["バックエンド: Cloudflare Void アプリ (app/)"]
        API["API ルート\nPOST /api/v1/bins, /pulses, /mcp\nGET /api/v1/summary, /trend, /health, /openapi.json"]
        UI["再利用可能 SSR ダッシュボード\nGET / (@ui-sdk/react, cn, Tailwind v4)"]
        CRON["日次 Cron + /api/v1/internal/cron\n日次集計・アラート・Webhook・90日パージ"]
        CORE["純粋 TS コア (app/core/)\nフレームワーク非依存ドメインロジック"]
        D1[("Cloudflare D1 / SQLite\ndevices, minute_bins,\ndaily_summaries, webhook_queue")]
    end

    subgraph Notify["汎用通知"]
        WH["汎用 Webhook\n(JSON / Discord / Slack / ntfy / Grok Bot)"]
        LLM["任意 OpenAI 互換 LLM\n(デフォルト OFF)"]
    end

    ATOM & PICO & MB & SIM -->|"HTTP/HTTPS JSON"| API
    API & UI & CRON --> CORE --> D1
    CRON --> WH
    CRON -.任意.-> LLM
```

---

## ハードウェア不要 3 ステップ クイックスタート

Node.js 24.22+（または 26.12+）・pnpm 10+・Python 3.11+ があれば、2 分ほどでローカル D1・API・ダッシュボード・7 日間のシミュレーションを一気通貫で動かせます。

1. **ローカルの Cloudflare Void アプリを起動**（`http://127.0.0.1:5173` で API・UI・ローカル D1 が立ち上がります）:
   ```bash
   cd app
   pnpm install
   cp env.sample .env
   pnpm exec void db migrate
   pnpm run dev
   ```
2. **別ターミナル（リポジトリ直下）から 7 日分の仮想回し車データを送信**:
   ```bash
   python3 -m tools.sim --fast --token replace-with-sim-token
   ```
   異常検知シナリオも試せます: `--scenario low_activity` / `--scenario spike` / `--scenario offline` / `--scenario noisy`
3. **ダッシュボードとサマリー API を確認**:
   - ローカルで日次集計を実行 — `POST /api/v1/internal/cron` を 1 回呼ぶと直近の完了日 1 日分が集計されます（`curl -X POST http://127.0.0.1:5173/api/v1/internal/cron`）。7 日分のベースラインと異常アラートをまとめて表示するには、以下の 1 行コマンドで全 7 日分をバックフィルします:
     ```bash
     python3 -c 'import datetime, json, urllib.request; t = datetime.datetime.now(datetime.timezone.utc).date(); [urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:5173/api/v1/internal/cron", data=json.dumps({"day": (t - datetime.timedelta(days=d)).isoformat()}).encode(), headers={"Content-Type": "application/json"})) for d in range(7, 0, -1)]'
     ```
   - ブラウザで `http://127.0.0.1:5173` を開くと、7 日間の距離グラフ・24 時間活動ヒートマップ（`00:00–24:00`）・デバイス稼働状況が表示されます。ヘッダーの **EN / 日本語 言語切替**（`?lang=en|ja`）・**IANA タイムゾーン選択**（`?tz=Asia/Tokyo` 等）・**ライト／ダーク切替**で表示を即座に切り替えられます。
   - `GET http://127.0.0.1:5173/api/v1/summary?device_id=sim-01&tz=UTC` を直接叩いて JSON を確認することもできます。

---

## 対応マイコンボード

| ボード | 位置づけ | センサー・接続方式 | ファームウェア | 補足 |
|---|---|---|---|---|
| **M5Stack ATOM Lite** | **第一推奨** | M5 Hall Sensor Unit (A3144E) を Grove PORT.A (`G32`) 接続・USB-C 給電・Wi-Fi HTTPS | `firmware/esp32-m5atom/` | はんだ付け不要、C++17 `pulsecore`、初回 AP 設定、夜行性に配慮した低輝度 LED、LAN OTA 対応 |
| **Raspberry Pi Pico 2 WH** | 代替構成 | `GP15` + `GND` にリードスイッチまたは 3.3V ホールセンサー接続・Wi-Fi HTTPS | `firmware/pico-w/` | 固定 22.5 KiB リングバッファ採用の MicroPython 実装。電源端子は **Micro-USB**（USB-C ではない点に注意） |
| **micro:bit V2** | 卓上検証 | 内蔵 LSM303AGR 磁気センサー、または `P0`/`GND` リードスイッチを USB シリアル転送 | `firmware/microbit/` + `tools/serial_bridge.py` | Wi-Fi 非搭載のため、USB シリアル（115200 8N1）経由で `tools/serial_bridge.py` が `app/` へ中継 |
| **Python シミュレータ** | 実機不要 | 決定論的乱数 (`random.Random(seed)`) | `tools/sim/` | 終日（初期値）または夜行性の活動プロファイル（`--profile all_day \| nocturnal`）と各種障害プリセットをローカル／本番環境へ送信可能 |

> **実機配線前の安全チェック（`HW-01`）**: M5 Hall Unit を ATOM Lite に接続する前に、単体へ 5V 給電した状態で白信号線（`G32`）をテスター測定し、HIGH 電位が **3.0〜3.4V** であることを確認してください（5V 出力の場合は分圧またはレベルシフタが必要です）。詳細は [`docs/spec-firmware-hardware.md`](docs/spec-firmware-hardware.md) を参照してください。

---

## 3D プリントパーツ（`cad/`）

すべてのパーツは OpenSCAD によるパラメトリック設計で、`Z = 0` に接地した**サポート材不要**の構造になっており、**Bambu Lab A1 mini**（造形サイズ `180 mm` 以下・PLA Basic・0.4 mm ノズル）でそのまま印刷できます。詳しい印刷設定は [`cad/README.md`](cad/README.md)、安全ルールは [`docs/safety.md`](docs/safety.md) をご確認ください。

| ファイル | 用途 |
|---|---|
| `cad/params.scad` | 共通公差、M2/M3 ネジ寸法、安全最小値（`wall >= 1.6 mm`、`standoff_mm >= 15.0 mm`）、サポート不要ヘルパー群 |
| `cad/mount.scad` | ケージ金網（`cage_bar`）または外部スタンド（`wheel_stand`）用センサーブラケット。`1 mm` 目盛り付きの `20 mm` スライド調整機構を搭載（`hall_unit` / `reed` / `microbit` 対応） |
| `cad/magnet_cap.scad` | 回し車外側に **1 個のみ** 取り付ける薄型・丸型マグネット完全封入キャップ（`bottom_pocket` + 3M VHB 封止 または `embedded_pause` 一時停止埋込）。180° バランス調整用ダミーおもり（`is_counterweight`）にも対応 |
| `cad/case_atom.scad` | M5Stack ATOM Lite 用外部ケース（単体 `atom_only` / M5 Hall Unit 一体型 `combined`）。USB-C・Grove 開口、LED/ボタン窓、M2 取付穴、通気スリット、結束バンド耳、スナップ／M2 ネジ蓋 |
| `cad/case_microbit.scad` | micro:bit V2 卓上検証用外部ケース。ワニ口クリップ用エッジ開口オプションと背面磁気センサー位置合わせ十字マーク付き |
| `cad/cable_guide.scad` | ケージ外側の金網にクリップ固定し、USB / Grove ケーブルを **15 mm 以上**（初期値 `18 mm`）離して配線するケーブルスタンドオフ |

---

## 汎用 Webhook・エージェント API・任意 LLM 連携

特定のチャット基盤に依存しない設計です。シークレットは環境変数（本番は `pnpm exec void secret put`、ローカルは `app/env.sample` をコピーした `app/.env`、Git 管理対象外）で設定します。

- `WEBHOOK_URL`: 通知先 URL（未設定なら通知をスキップ）
- `WEBHOOK_FORMAT`: `json`（標準）/ `discord` / `slack` / `ntfy`
- `WEBHOOK_LANG`: `en`（標準）/ `ja`（日本語のサマリー・アラート・免責文を配信、`ntfy` の `Title` ヘッダーは ASCII 維持）
- `WEBHOOK_AUTH_TOKEN`: 任意の `Authorization: Bearer <token>`
- `WEBHOOK_EXTRA_HEADER`: 任意の追加ヘッダー（例: Grok Bot ルーチン向けの `X-Automation-Key:<token>`）
- `WEBHOOK_SIGNING_SECRET`: 任意の HMAC-SHA256 署名鍵。設定時は `${timestamp}.${body}` に対する `X-Hamwheel-Timestamp` と `X-Hamwheel-Signature`（`sha256=<hex>`）を付与（ローカル確認は `python3 tests/mocks/webhook_mock.py --verify-secret <secret>`）
- `TIMEZONE` / `DAY_CUTOFF_HOUR`: 初期値は `UTC` / `0`（一日中 `00:00 → 24:00` の集計。夜行性向けに正午区切りにしたい場合は `DAY_CUTOFF_HOUR=12`、日本時間なら `TIMEZONE=Asia/Tokyo` 等に変更可能）
- **読み取り専用エージェント / Bot API**:
  - `POST /api/v1/mcp`: 読み取り専用 MCP エンドポイント（`get_device_health` / `get_daily_summary` / `get_activity_trend` の 3 ツール）。`VIEWER_TOKEN` 設定時は **Bearer 認証専用**（閲覧用 Cookie 不可）、未設定時はローカル開発用に開放。
  - `GET /api/v1/trend`: 複数日の活動量トレンド取得 API（`VIEWER_TOKEN` 設定時は Bearer 認証または閲覧用 Cookie、未設定時はローカル開発用に開放）。
  - `GET /api/v1/openapi.json`: 常に公開（認証不要）。エージェント向け読み取り専用 4 エンドポイント（`/api/v1/health`, `/api/v1/summary`, `/api/v1/trend`, `/api/v1/mcp`）のスキーマを配信。
- **任意 LLM ひとこと要約（`LLM_ENABLED=false` が初期値）**: `LLM_API_BASE_URL`・`LLM_API_KEY`・`LLM_MODEL` を任意の OpenAI 互換 API に向けて有効化できます。失敗しても `summary_text = null` として集計保存・Webhook 配信は継続します。

Discord / Slack / ntfy / 署名検証の具体例は [`examples/webhooks.md`](examples/webhooks.md)、MCP クライアント・OpenAPI・Grok Bot 連携手順は [`examples/agents.md`](examples/agents.md) をご覧ください。

---

## プロジェクト構成

```text
hamwheel/
├─ app/                  # Cloudflare Void バックエンド（純粋 TS app/core/、D1 スキーマ、API、Cron、再利用可能 @ui-sdk/react + Tailwind UI app/ui/）
├─ cad/                  # パラメトリック OpenSCAD パーツ（Bambu A1 mini <= 180 mm・サポート不要）
├─ docs/                 # 動物安全ガイド（safety.md）・ダッシュボード画像（images/）・設計書
├─ examples/             # 汎用 Webhook・MCP クライアント・Grok Bot・エージェント連携レシピ
├─ firmware/
│  ├─ pulsecore/         # ハードウェア非依存 C++17 デバウンス・60 秒ビン集計・リングバッファ + テスト
│  ├─ esp32-m5atom/      # 第一推奨 PlatformIO ファームウェア（M5Stack ATOM Lite + M5 Hall Unit）
│  ├─ pico-w/            # Raspberry Pi Pico 2 WH（Micro-USB）向け MicroPython ファームウェア
│  └─ microbit/          # micro:bit V2 卓上検証向け MicroPython ファームウェア（USB シリアル）
├─ tests/                # ゴールデンテストフィクスチャ・Python シミュレータ／ブリッジ単体テスト
└─ tools/                # 実機不要 Python シミュレータ（tools/sim/）・シリアルブリッジ・ポリシー検証スクリプト
```

---

## ライセンス

- **ソフトウェア・ファームウェア**: [MIT License](LICENSE)
- **3D CAD モデル（`cad/`）・ドキュメント（`docs/`, `README*.md`）**: [CC BY 4.0](LICENSE-hardware)
