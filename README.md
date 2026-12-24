# 高雄 CDC 2026 尾牙遊戲站

一個放在手機上就能玩的多人即時小遊戲網站，尾牙時大家掃碼進同一個房間開玩。首頁是羊年一頁式，點中間的羊進入遊戲大廳，大廳裡有三款遊戲，每款都是 6 碼房號、房主、玩家清單，最多可以有觀眾旁觀。

完整規格在 [SPEC.md](SPEC.md)（含修訂紀錄與各章驗收項目）。

## 三款遊戲

| 遊戲 | 網址 | 玩法 | 規格 |
|---|---|---|---|
| 射龍門 | `/gate/` | 撲克牌下注：翻兩張龍門牌，再猜下一張是否落在兩張之間。有莊家、籌碼、每局底注、三段膽量的電腦玩家與離線代打，最多 12 人同房。 | SPEC 第 1～19 章 |
| 臨摹大賽 | `/draw/` | 兩位玩家看同一張名畫（蒙娜麗莎、戴珍珠耳環的少女、向日葵、車站、芭樂、鳳梨，隨機抽一張）在 3 分鐘內臨摹，由伺服器計算相似度，高者勝。其他人當觀眾，最多 12 人。手機直拿、橫拿都能玩。 | SPEC 第 20 章 |
| 火眼金睛心臟病 | `/halli/` | 每 3 秒出一張牌，大家從 1 數到 13，數字與牌面相同時搶拍，前三名得 10／5／1 分，拍錯或拍到鬼牌扣 3 分。2～10 人，可加電腦玩家。 | SPEC 第 21 章 |

其他頁面：`/` 是尾牙首頁，`/lobby/` 是遊戲大廳，`/healthz` 是健康檢查。

三款遊戲共用同一個裝置 cookie（`sid`）辨認玩家，所以重新整理或短暫斷線後可以回到原來的房間。各自的房間互不相通。

## 需求與啟動

需要 Node.js ≥ 22.18（直接執行 TypeScript，不需編譯）。

```bash
npm install
npm start           # http://localhost:3000（改程式後需重啟）
npm run dev         # 開發用：改程式會自動重啟伺服器（射龍門的狀態存檔會恢復進行中的牌局）
npm test            # 單元、房間、WebSocket 端對端與 UI（jsdom）測試
```

真實瀏覽器檢查（需要本機安裝 Chrome，使用 puppeteer-core 操作）：

```bash
npm run rwd         # 以多種手機／平板／桌面寬度實測射龍門有沒有橫向捲動（含翻牌動畫期間）；可加截圖目錄參數
npm run stability   # 檢查射龍門「輪到誰」那一區在各種狀態下位置完全不動
npm run drawcheck   # 臨摹大賽整場流程：兩位玩家＋一位觀眾、直式與橫式版面、單指作畫、油漆桶、認輸、斷線
```

另一個工具：

```bash
npm run drawref     # 換圖或調整計分用的比對資料時，重新產生 src/draw/refs/*.json
```

`test/` 與 `data/` 不納入 git（見 `.gitignore`）。

## 專案結構

| 路徑 | 內容 |
|---|---|
| `src/engine/` | 射龍門的牌組、判定與遊戲規則（純邏輯，沒有網路）。 |
| `src/server/rooms.ts` | 射龍門的房間、房主、剔除、電腦玩家、操作驗證與持久化。 |
| `src/server/server.ts` | HTTP 靜態檔案伺服器（含 ETag）與三個 WebSocket 入口：`/ws`（射龍門，含 30 秒計時、離線代打、cookie 重連、狀態存檔）、`/ws/draw`、`/ws/halli`。 |
| `src/draw/` | 臨摹大賽：`scoring.ts` 相似度裁判、`rooms.ts` 房間與流程、`hub.ts` WebSocket；`refs/*.json` 是各張名畫的比對資料。 |
| `src/halli/` | 火眼金睛心臟病：`rooms.ts` 房間、牌組與搶拍計分，`hub.ts` WebSocket。 |
| `public/` | 前端（原生 JavaScript，手機優先）。`index.html` 首頁、`lobby/` 遊戲大廳、`gate/`、`draw/`、`halli/` 各自的遊戲畫面、`home.css` 首頁與大廳樣式、`nav.js` 換頁動畫、`loading.css` 載入畫面、`img/` 圖片。 |
| `scripts/` | 開發用工具：`make-draw-ref.mjs` 產生比對資料、`draw-rescore.mjs` 用實際對局重算分數。 |
| `test/` | 自動測試（不進 git）；`test/e2e/` 是上面的真實瀏覽器檢查。 |

## 參與開發

```bash
git clone https://github.com/khRay13/YearEndPartyCDC2026.git
cd YearEndPartyCDC2026
npm install        # 需要 Node.js ≥ 22.18；不用編譯、不用建置，直接執行 .ts
npm run dev        # http://localhost:3000，改程式會自動重啟
```

不需要資料庫或額外服務：房間狀態都在記憶體，`data/` 會在第一次需要時自動建立。要測多人，開兩三個不同的瀏覽器（或一般視窗加無痕視窗，裝置 cookie 才不會相同）各自加入同一個房號。

開發時請注意：

- **直接執行 TypeScript**：Node 只會去掉型別，不支援 `enum`、建構子參數屬性（`constructor(private x)`）等需要轉譯的語法，請改用一般寫法。
- **改規則先改 [SPEC.md](SPEC.md)**：規格是基準；每次調整都在修訂紀錄表新增一列並更新版本號。
- **前端是原生 JavaScript、手機優先**：沒有框架也沒有打包步驟，檔案在 `public/`，改完直接重新整理。任何畫面都不應出現橫向或整頁捲軸。
- **文字與註解用繁體中文（台灣用語）**。

> 目前 `test/`（含 `npm test` 與 `test/e2e/` 的真實瀏覽器檢查）依 `.gitignore` **不在版本庫內**，clone 下來後沒有這些測試可跑。

## 環境變數

| 變數 | 預設 | 說明 |
|---|---|---|
| `PORT` | `3000` | 伺服器埠號。 |
| `STATE_FILE` | `data/state.json` | 射龍門房間的存檔位置。 |
| `DRAW_LOG_DIR` | `data/draw-results` | 臨摹大賽每局完成後的紀錄（兩邊的畫、分數、勝負），用來校準計分。 |
| `COOKIE_SECURE` | 未設 | 設為 `1`：放在 HTTPS 後方時啟用 Secure cookie。 |

## 部署注意事項

目前部署在 Render（Node 網頁服務，啟動指令 `npm start`）：

- **只能跑 1 個實例**：房間狀態在單一行程的記憶體內。臨摹大賽與心臟病的房間完全不存檔，伺服器重啟時進行中的房間會消失；射龍門會定期存到 `STATE_FILE`，重啟後恢復。
- **WebSocket**：前面若有負載平衡器或代理，需啟用 WebSocket，閒置逾時建議 ≥ 120 秒；健康檢查路徑用 `/healthz`。
- **存檔位置**：`STATE_FILE` 與 `DRAW_LOG_DIR` 若要在重啟後保留，需放在持久化磁碟；沒有的話重啟就會遺失，但不影響遊戲運作。
- **HTTPS**：放在 HTTPS 後方時設 `COOKIE_SECURE=1`。
- **要水平擴充**：需把 `RoomManager` 狀態移到 Redis 並以房號做 sticky routing；`toJSON()` / `load()` 已提供序列化的邊界。其他兩款遊戲的房間目前沒有這層。
