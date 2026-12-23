# 畫面草稿

玩法文件用來試手感與規則的畫面草稿。每一份都是獨立的單檔網頁，用現成的函式庫畫，不是跑在專案的引擎上，也不在 `prototype/` 的建置流程裡。效能數字沒有參考價值。

| 檔案 | 內容 | 對應 |
| --- | --- | --- |
| `first-wave.html` | 第一波敵軍：跟著軍隊打，自動攻擊，玩家只管走位 | happy path 路徑一第 4 步 |
| `contest.html` | 一局爭奪戰：打敵軍、升級三選一、庇護聚落、蓋奇觀、摧毀對方祭壇 | 路徑一第 4 到 9 步 |
| `defence.html` | 一局防守戰：沒有殘響，靠信仰之力放技能與出兵，打退規定的波數。開局選有經營的地盤或空城 | 路徑三第 5 到 9 步 |
| `neutral-mission.html` | 中立任務：靠近揭曉、暫停看卡片、接或不接、完成目標、拿獎勵。四種任務各一 | 路徑二第 5 步 |
| `world-map.html` | 世界地圖：選地區、全球時間、對手擴張、反攻。不打實際的戰鬥，一局的結果由使用者指定 | 路徑一第 2、10 步，路徑二第 3、8 步，路徑三 |
| `sim.cjs` | 不畫圖跑 `world-map.html` 的規則，九種自動打法各 300 場 | |
| `busy.cjs` | 量反攻實際發生的次數與丟掉地盤的比例 | |
| `extra.cjs` | 補跑幾個單項的數字：對手第一塊地盤與擴張的時間、只進攻與混合打法的分數、地盤帶來的信仰之力 | |

同一個場景的十種畫面風格與戰鬥節奏不在這裡，在 [prototype/first-scene/](../first-scene/README.md)：它也是草稿，但在建置流程裡，會部署到 GitHub Pages。

## 怎麼用

- 網頁直接用瀏覽器開啟。字型從 Google Fonts 載入，沒有網路時會換成系統字型。
- 模擬腳本要把草稿的路徑當參數：

```
node prototype/drafts/sim.cjs prototype/drafts/world-map.html
node prototype/drafts/busy.cjs prototype/drafts/world-map.html
node prototype/drafts/extra.cjs prototype/drafts/world-map.html
```

- 腳本的副檔名是 `.cjs`：`prototype/package.json` 把 `.js` 當成 ES module，而腳本用的是 `require`。

## 注意

- 每一項做了什麼、哪些等作者挑，記在 [docs/game-design/backlog.md](../../docs/game-design/backlog.md)。
- `world-map.html` 已經改成作者 2026-12-07 決定的規則；還沒對上文件的地方列在待挑清單的 G10。`contest.html` 與 `first-wave.html` 沒有動。
- `defence.html` 和 `neutral-mission.html` 都是從 `contest.html` 複製出來改的，三份各自獨立；改了其中一份的手感，另一份不會跟著變。
