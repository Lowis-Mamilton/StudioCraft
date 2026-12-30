# StudioCraft 規格

> 狀態：**已確認**（2026-12-29）。
> 決策的來龍去脈在 `docs/adr/`，本文件只寫「要做什麼」和「做到什麼程度算完成」。

## 1. 目的

MATRIX Robotics 的零件目前要裝進 BrickLink Studio 2.0 才能建模。客戶得另外安裝 Studio、手動複製 `CustomParts` 檔案，而且 Studio 無法跟 MATRIX 商店的 BOM 與購物車串接。

StudioCraft 是一套**只給 MATRIX 零件用**的網頁建模工具：打開網址就能用，介面與操作邏輯接近 Studio，功能一樣或更好、更流暢，並直接串接 MATRIX 商店。

名稱、Logo、圖示一律自製，不使用 BrickLink / LEGO 的商標與素材。

## 2. 使用者

- **MATRIX 客戶**（學生、老師、競賽隊伍）：設計機器人、產生說明書、算出要買的零件並加入購物車。
- **MATRIX 員工**：做產品設計與教材，並用 admin 頁維護零件庫。

## 3. 範圍

| 項目 | 決定 |
|---|---|
| 零件 | 只有 MATRIX 零件；不支援 LDraw / LEGO |
| 平台 | 純靜態網站（GitHub Pages），無後端、無帳號 |
| 裝置 | 桌機、平板、手機**都要能完整建模** |
| 介面語言 | 英文 |
| 顏色 | 預設用 STEP 原色；錯的由管理者在零件管理頁修正（ADR 0015），使用者不能改色 |
| 存檔 | 自有格式 `.scft`；能匯入 Studio `.io` |

**不做（第一版）**：帳號與雲端存檔、LEGO 零件、改色、重力或機構運動模擬、多國語言、完全自由排版的說明書編輯器（固定格子上可以預覽、拖動與修改，見 ADR 0012）。

## 4. 名詞

| 名詞 | 英文（程式用） | 意思 |
|---|---|---|
| 商品代號 | product code | `products.json` 的 `code`，如 `01-0005`；也是 STEP 檔名 |
| 零件 | part | 有 3D 模型與接點、可以放進模型的商品 |
| 接點 | connector | 零件上可以接合的位置：一條軸線 + 類型（如 Ø4.2 螺絲孔、Ø4 軸） |
| 接合 | connection | 兩個零件的接點對齊並鎖上 |
| 鎖付 | fasten | 在對齊的孔放入螺絲與螺帽 |
| 模型 | model | 使用者做的作品，存成 `.scft` |
| 子模型 | submodel | 模型裡可重複使用的一組零件 |
| 步驟 | step | 說明書的一步，含這一步新增的零件與視角 |
| 套件 | kit | 一個套組的零件清單與數量（如 Mission Go Set） |

## 5. 資料來源

- **商品目錄**：共用 MATRIX-BOM-GENERATOR 的 `products.json` 與 `categories.json`（313 個商品、30 個分類），執行時從它的 GitHub Pages 讀取。StudioCraft 不另存一份商品資料。
- **3D 與接點**：STEP 檔（目前在 `MATRIX-BOM-GENERATOR/cad/`）經 admin 頁轉換後，產出 `public/parts/<id>.glb`（另有低精度 `<id>.lod.glb`）、`public/parts/<id>.json`，並記錄在 `public/parts/index.json`，隨網站一起發布。零件 ID 取自 STEP 檔名（一個商品可以有多個 STEP，例如左右版本），再對應到商品代號。
- **驗收答案**：`MATRIX-Studio2.0-parts/connectivity/*.conn`（164 個零件），解碼後用來量測自動抓接點的準確率。
- **套件**：從 Studio 零件面板檔（如 `MATRIX Mission Go Set`）轉成 `public/kits/kits.json`。

## 6. 功能與完成標準

開發順序：M0 → M1 全部完成 → M2 → … → M8。

### M0 基礎
- Monorepo（pnpm）、Rust → WASM 建置、單元測試、端對端測試、GitHub Actions 部署到 Pages。
- **完成標準**：`pnpm test`、`pnpm e2e` 全部通過；網頁在桌機、平板、手機三種尺寸都載得到 WASM 核心。

### M1 零件庫
- STEP → 三角網格（保留面顏色）→ 壓縮 GLB。
- 從 STEP 的精確幾何自動抓接點（孔、軸的軸線、半徑、深度、方向）。
- `.conn` 解碼器 + 驗收報告（逐零件的召回率與準確率）。
- Admin 頁：選資料夾 → 批次轉換 → 3D 檢視接點 → 新增、刪除、移動、改類型 → 標記「已審核」→ 寫回專案資料夾。
- **完成標準**：
  - 驗收報告中標準 Ø4.2 孔的召回率 ≥ 98%。
  - 所有有 STEP 的零件都轉換並審核完；沒有 STEP 的商品（`cadNA`、套組、線材）標記為不適用。
  - 審核可以由 Claude 先做（`pnpm parts:review`，零件檔記錄審核者），使用者在 admin 抽查並確認（ADR 0006）。

### M2 建模核心
- 3D 視窗與相機（滑鼠、觸控手勢）、零件面板（分類、搜尋、縮圖）。
- 拖放 + 接點吸附、旋轉工具、單選 / 多選 / 框選、移動與旋轉操作桿、複製、刪除、隱藏 / 隔離。
- 群組與子模型、undo/redo、`.scft` 存檔開檔、瀏覽器自動存檔。
- 桌機、平板、手機三套版面，共用同一套編輯核心。
- **完成標準**：三種裝置都能完成「放零件 → 吸附 → 存檔 → 重新開啟」；達到第 7 節的效能目標。
- 設計見 ADR 0007，外觀與 MATRIX 品牌見 ADR 0014。驗收：`pnpm e2e`（`e2e/builder.spec.ts`、`e2e/tools.spec.ts`、`e2e/workspace.spec.ts`）與 `pnpm perf`。

### M3 鎖付與檢查
- 一鍵鎖付：算出孔軸上疊層的厚度，從 SCREW / NUT 分類挑出長度正確的螺絲與螺帽。
- 接合圖分析：漂浮零件、只靠一顆螺絲會轉動的零件。
- 碰撞偵測（已鎖付在孔內的螺絲不算穿插）。
- 問題清單面板，點一下跳到該零件。
- 設計見 ADR 0010。驗收：`e2e/checks.spec.ts`、`joints.test.ts`、`collide.test.ts`。

### M4 套件模式
- 選一個套組後，零件面板只顯示套組裡的零件與剩餘數量，用超過會提醒。
- 設計見 ADR 0011。套組數量目前未知（Studio 面板檔只有零件清單），由 MATRIX 人員填入 `public/kits/index.json`；使用者也能輸入自己手上的數量。

### M5 BOM
- 依商品代號彙總，匯出 Excel 與 PDF（圖片、代號、名稱、用量、訂購包數、每包價格）。商店以包計價，用量無條件進位成整包。
- 「Add to MATRIX Store cart」按鈕：開啟商店並帶入數量（商店端需支援 `#cart/<code>:<packs>,…`）。
- 設計見 ADR 0011。驗收：`e2e/bom.spec.ts`、`bom.test.ts`。

### M6 說明書
- 依接合關係由下往上自動分步；可拆併步驟、調整每步視角；支援子模型步驟。
- 每步列出新增的零件；手機可逐步瀏覽。
- 橫式頁面可以先預覽，並直接在頁面上改步驟編號、角度、零件數量、備註與版面，再匯出一樣的 PDF。
- 設計見 ADR 0012。驗收：`steps.test.ts`、`e2e/instructions.spec.ts`。

### M7 擬真渲染
- 瀏覽器內路徑追蹤；依 STEP 顏色與分類對應材質（陽極鋁、塑膠、橡膠、金屬）。
- 燈光與背景預設，匯出高解析 PNG。手機上只保證能跑。
- 設計見 ADR 0009。入口：工具列「Render」（寬平板是圖示，窄平板與手機在選單），渲染目前編輯中的組件（隱藏與單獨顯示照畫面）。驗收：`src/render/*.test.ts`、`e2e/render.spec.ts`；這台筆電（RTX 3050）12 個零件 1920×1080、64 samples 約 15 秒，Windows 第一次編譯 shader 另需 30–45 秒。

### M8 .io 匯入
- 解開 Studio `.io`，把 `MX<code>.dat` 對應到商品代號，換算單位與座標軸，依接點重建接合關係。
- 設計見 ADR 0008。入口：工具列「Import Studio model」、平板與手機選單，或直接把 `.io` / `.ldr` / `.mpd` 拖進視窗。接合關係不另存，由 M3 的接合圖從幾何重新計算。驗收：`src/io/importIo.test.ts`、`e2e/io.spec.ts`。
- **完成標準**：匯入一個實際的 Studio 模型，零件數量與位置正確。

### PWA：安裝與離線使用
- 可以安裝到桌機、平板、手機，有自己的圖示與視窗；安裝後可以直接從檔案總管開啟 `.scft`。
- 開過一次之後，沒有網路也能開啟，用過的零件都在；選單「Install and offline use」可以一次存下全部零件。
- 有新版本時提示重新載入，不會自己打斷使用中的畫面；只下載有變的檔案。
- 設計見 ADR 0016。驗收：`e2e/pwa.spec.ts`。

## 7. 效能目標

模型零件數包含螺絲與螺帽。

| 裝置 | 零件數 | 畫面更新率 |
|---|---|---|
| 桌機 | 2000 | 60 fps |
| 平板 | 1000 | 60 fps |
| 手機 | 1000 | 30 fps |

拖曳與吸附不能有可察覺的延遲。用自動產生的場景加上 Playwright 量測。
