# 畫面草稿

玩法文件用來試手感與規則的畫面草稿。每一份都是獨立的單檔網頁，用現成的函式庫畫，不是跑在專案的引擎上；除了 `fight-juice.html`，也都不在 `prototype/` 的建置流程裡。效能數字沒有參考價值。

| 檔案 | 內容 | 對應 |
| --- | --- | --- |
| `first-wave.html` | 第一波敵軍：跟著軍隊打，自動攻擊，玩家只管走位 | happy path 路徑一第 4 步 |
| `contest.html` | 一局爭奪戰：打敵軍、升級三選一、庇護聚落、蓋奇觀、摧毀對方祭壇 | 路徑一第 4 到 9 步 |
| `defence.html` | 一局防守戰：沒有殘響，靠信仰之力放技能與出兵，打退規定的波數。開局選有經營的地盤或空城 | 路徑三第 5 到 9 步 |
| `world-map.html` | 世界地圖：選地區、全球時間、對手擴張、反攻。不打實際的戰鬥，一局的結果由使用者指定 | 路徑一第 2、10 步，路徑二第 3、8 步，路徑三 |
| `fight-juice.html` | 戰鬥手感調整場：30 對 30 的混戰，玩家操作一個遠強於小兵的角色，有橫掃、突進、躍擊震地三招。十組手感預設可以即時切換，一百多個參數各有滑桿 | 還沒對應到玩法文件 |
| `sim.cjs` | 不畫圖跑 `world-map.html` 的規則，九種自動打法各 300 場 | |
| `busy.cjs` | 量反攻實際發生的次數與丟掉地盤的比例 | |

同一個場景的十種畫面風格與戰鬥節奏不在這裡，在 [prototype/first-scene/](../first-scene/README.md)：它也是草稿，但在建置流程裡，會部署到 GitHub Pages。

## 怎麼用

- 網頁直接用瀏覽器開啟。字型從 Google Fonts 載入，沒有網路時會換成系統字型。
- 模擬腳本要把草稿的路徑當參數：

```
node prototype/drafts/sim.cjs prototype/drafts/world-map.html
node prototype/drafts/busy.cjs prototype/drafts/world-map.html
```

- 兩支腳本的副檔名是 `.cjs`：`prototype/package.json` 把 `.js` 當成 ES module，而腳本用的是 `require`。

## 戰鬥手感調整場

`fight-juice.html` 用來調打擊感：打擊停頓、衝擊畫格、鏡頭震動、敵人的體力與重量、重力、聲音。

- 操作：`W` `A` `S` `D` 移動，`J` 橫掃、`K` 突進、`L` 躍擊震地（滑鼠左鍵、右鍵、空白鍵也可以）。數字鍵 `1` 到 `0` 換預設，`R` 重來，`P` 暫停，`M` 靜音，`Tab` 收合面板。
- 十組預設各參考一個遊戲系列的手感，數值是依印象調的近似值，不是從遊戲裡量的。在某一組預設上改過的數值會記在那一組，切走再切回來還在；「還原這組預設」才會丟掉。
- 沒有輸入時兩軍會自己打到分出勝負。量過 60 場，最短 157 秒、中位數 174 秒。長度由面板「戰場」那一組決定；小兵互砍的傷害用體力的比例算，所以調敵人體力不會改變這個長度。
- 玩家出招後的 10 秒內才會被敵人盯上，站著不動不會被打。
- 網址可以加 `?preset=3` 指定開啟時的預設、`?seed=5` 固定開局。
- 它是這個資料夾裡唯一在建置流程裡的草稿（`vite.config.ts` 的 `fightJuice`），會跟著部署到 GitHub Pages：<https://pomodorozhong.github.io/vessel/drafts/fight-juice.html>。Vite 只是原樣搬過去，直接用瀏覽器開檔案也一樣能跑。
- 聲音全部是程式合成的，沒有音檔。

## 注意

- 每一項做了什麼、哪些等作者挑，記在 [docs/game-design/backlog.md](../../docs/game-design/backlog.md)。
- `world-map.html` 已經改成作者 2026-12-07 決定的規則；還沒對上文件的地方列在待挑清單的 G10。`contest.html` 與 `first-wave.html` 沒有動。
- `defence.html` 是從 `contest.html` 複製出來改的，兩份各自獨立；改了其中一份的手感，另一份不會跟著變。
