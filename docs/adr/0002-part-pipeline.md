# 0002 零件管線：STEP 轉換 + 幾何規則抓接點 + 人工審核

- 狀態：已接受（2026-12-29）

## 背景

零件來源是 SolidWorks 匯出的 STEP（AP214，264 個檔）。實測結果：每個檔都有顏色，約兩成是多色零件，約一成是組件。圓柱面半徑以 2.1mm（Ø4.2，M4 通孔）佔絕大多數，其次是 2.0、1.5。

現有 Studio 零件庫（`MATRIX-Studio2.0-parts`）有 164 個零件的 `.conn` 接點檔：二進位、每筆固定 60 bytes（`u16 0`、`u16 類型`、3×3 旋轉矩陣、位置和參數），類型以 10、11 為主。

## 決定

1. **網格與顏色**：occt-import-js（OpenCascade WASM）把 STEP 轉成三角網格並保留面顏色，輸出 meshopt 壓縮的 GLB，加一層 LOD。
2. **接點辨識**：Rust 直接解析 STEP Part-21 文字（`CYLINDRICAL_SURFACE`、`AXIS2_PLACEMENT_3D`、組件變換），取得精確的軸線、半徑、凹（孔）或凸（軸）、深度，再用幾何規則分類成接點類型。不從網格猜測。
3. **人工審核**：在 admin 網頁裡 3D 檢視接點，可新增、刪除、移動、改類型，標記「已審核」後寫回專案資料夾（File System Access API，沿用 MATRIX-BOM-GENERATOR admin 的資料夾權限記憶做法）。
4. **驗收**：解碼 `.conn` 當標準答案，`pnpm oracle` 比對自動結果並輸出逐零件的召回率與準確率。目標：標準 Ø4.2 孔召回率 ≥ 98%。

## 不採用

- **訓練機器學習模型**：只有 164 筆訓練資料，維護成本高，結果也不如精確幾何穩定。
- **用 LLM 判斷接點**：規則加人工審核已足夠；之後若特殊零件太多可再考慮。
- ~~**CLI 批次轉換**~~：原本不採用（審核需要畫面）。2026-12-29 改為：審核仍只在網頁 admin，但另外提供 `pnpm parts:convert` 做批次轉換，因為瀏覽器的資料夾選擇視窗無法自動化。兩者共用同一份轉換程式（`src/parts/pipeline.ts` 的 `assemblePart`），寫出的零件檔完全相同。

## 影響

- occt-import-js 約 7MB，只在 admin 頁載入，一般使用者不會下載到。
- 特殊零件（伺服機、感測器、輪胎）預期要靠人工補接點。
- `public/parts/` 的產出物要 commit 進 repo，網站部署時一起發布（Vite 的 `publicDir` 指向 repo 根目錄的 `public/`）。

## 實作細節（M1，2026-12-29 補充）

- **零件 ID**：取自 STEP 檔名（`07-0008 L.STEP` → `07-0008-L`），不是商品代號。一個商品可以有多個 STEP（左右版本、輪子有無螺絲）；沒有商品指向的 STEP 也會轉成零件，`productCode` 為 `null`，在 admin 列為「沒有商品」。商品與 STEP 的對應規則跟商店相同：`cadNA` → `cad` 清單 → `<代號>.step`。
- **零件檔**：`public/parts/<id>.json`（格式定義在 `apps/web/src/parts/partFile.ts`），記錄來源 STEP 的 SHA-256、網格檔名與三角形數、顏色、接點（每個有 `id`、類型、位置、軸向、長度、半徑、來源 `auto` / `manual`）、審核狀態。`index.json` 依 ID 排序，方便看 diff。
- **重新轉換**：STEP 沒變、已審核的零件保留審核結果；STEP 改了就重新辨識，人工加的接點保留下來，並標回「待審核」。
- **網格與接點對齊**：零件的外框用網格（實際外形）；Rust 只看邊線，外框會比曲面鼓起的零件（輪子、滾子）小。對齊檢查是「Rust 的點必須在網格外框內，且涵蓋至少七成」，不符合就在審核備註寫明，`pnpm parts:check` 也會列出。
- **單位**：長度單位取自形狀表示所用的 `GLOBAL_UNIT_ASSIGNED_CONTEXT`；英制檔案的 `INCH` 依它的換算係數計算，不能隨便取檔案裡第一個 `LENGTH_UNIT`（英制檔案同時定義了 `METRE`）。
- **可重現**：讀 STEP 時一律依實體編號順序走訪，結果不受 HashMap 順序影響。
- **曲面本體**：有些檔案用 `SHELL_BASED_SURFACE_MODEL`（開放或封閉殼）而不是實體；每個殼當成一個本體處理。
- **已知限制**：occt-import-js 無法三角化整片電路板匯出成一個曲面模型的檔案（`MA-000.STEP`，82 MB、2238 個殼，結果是 0 個三角形）。轉換會明確失敗並提示「從 CAD 重新匯出成實體（或簡化）」，不會產生空的零件。
- **速度**：轉換時間幾乎都花在 OpenCascade 讀 STEP（調整網格精度沒有差別）。少數有螺紋或複雜曲面的檔案要 1–5 分鐘，只在 admin 轉換時發生一次，使用者只下載轉好的 GLB。
- **平行轉換**：admin 和 `pnpm parts:check` 都同時開多個轉換程序（邏輯核心數的一半，最多 4 個；每個 OpenCascade 讀大檔可能用到 1–2 GB），大檔先轉。處理過 8 MB 以上的檔案或累積 25 個之後，程序會換新，把記憶體還回去。全部 264 個從約 23 分鐘降到約 8 分鐘（實測 486 秒；4 個同時跑時單一檔案會變慢，最慢的 18-0256 約 6.5 分鐘，是下限）。沒變的檔案重跑約 2 秒。
- **只重做變了的部分**：零件檔記錄 `pipeline`（WASM 核心的指紋 + `MESH_VERSION`）。STEP 或 `MESH_VERSION` 變了才重轉網格；只有核心變了就只重新辨識接點（每個不到 0.1 秒）；都沒變就跳過。核心指紋是建置時 WASM 檔的雜湊（`tools/build-wasm.mjs` 產生），所以改了辨識規則一定會被偵測到。改了網格輸出（精度、LOD、材質、編碼）時要手動把 `MESH_VERSION` 加一。admin 面板裡單一零件的「Re-convert」一律整個重轉。`pnpm parts:check` 用同樣的規則把結果快取在 `apps/web/node_modules/.cache/studiocraft/`（`--no-cache` 可停用）。
