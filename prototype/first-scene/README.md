# 第一個場景：十種畫面風格與戰鬥節奏

happy path 路徑一第 4 步「跟著軍隊打第一波敵軍」的十個版本，用來挑畫面方向與戰鬥節奏。每個版本的說明與要判斷的事在 [docs/game-design/first-scene-styles.md](../../docs/game-design/first-scene-styles.md)。

**這是畫面草稿，不是引擎程式，也不是最終美術。** 它用現成的 three.js 畫，不跑在專案的引擎上（引擎的原型在 `prototype/src/`），效能數字沒有參考價值。和 [prototype/drafts/](../drafts/README.md) 的草稿不同的地方只有一個：它在 `prototype/` 的建置流程裡，所以會跟著部署到 GitHub Pages。

所有東西都在程式裡產生：基本幾何、shader、用 canvas 畫的貼圖。沒有外部的美術、模型、貼圖或字型，也沒有從 CDN 載入的東西；介面的字用系統字型。

## 網址

- `first-scene.html?prototype=n`：第 n 個版本（1 到 10），同時決定畫面與節奏。
- `&style=n&pacing=m`：第 n 版的畫面配第 m 版的節奏。
- 截圖用：`&at=秒數` 快轉到那個時間點的前 2 秒再開始播；`&pause=1` 到了就停住；`&ui=0` 隱藏介面。

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `../first-scene.html` | 頁面與介面的樣式 |
| `main.ts` | 讀網址、切換版本、主迴圈、停格與慢動作、介面 |
| `sim.ts` | 場景的規則：2D、固定步長（每秒 30 步）、同一個種子每次跑出同一場。沒有輸入時由自動走位代打 |
| `pacing.ts` | 十種節奏的參數表 |
| `styles.ts` | 十種風格：配色、單位造型、打光、地面的畫法、佈景、後製 shader、介面主題 |
| `render.ts` | three.js 的繪製：一支共用的單位 shader、畫到離屏的畫面後再做每種風格各自的後製 |
| `../scripts/first-scene-shots.mjs` | 開十個版本、檢查主控台有沒有錯誤、截圖、拼成總覽圖 |

## 怎麼跑

在 `prototype/` 底下：

```
pnpm install
pnpm run dev
```

然後開 <http://localhost:5173/vessel/first-scene.html?prototype=1>。這一頁不需要先建 Rust/WASM。

重做總覽圖（開發伺服器要開著）：

```
node scripts/first-scene-shots.mjs results/first-scene --at 32 --sheet results/first-scene/sheet.png --mix 3x5,5x3
```

`docs/game-design/first-scene-styles.png` 是這張總覽圖再降成 256 色的版本，讓檔案小於 1 MB。

## 加一種風格或節奏

- 節奏：在 `pacing.ts` 的 `PACINGS` 加一筆。所有節奏共用同一組參數，所以任何風格都能配。
- 風格：在 `styles.ts` 的 `STYLES` 加一筆。後製寫在 `post` 欄位，是一段 GLSL 的 `vec3 stylize(vec2 uv)`，可以用的函式（`scene`、`blur`、`edge`、`ld`、`noise`、`fbm` 等）在 `render.ts` 的 `POST_HEAD`。
- 版本的數量寫死在 `main.ts`（1 到 10 與數字鍵），要超過十個得一起改。
