# 0011 套件模式與零件清單（M4、M5）

- 狀態：已接受（2026-12-30）

## 背景

M4 要讓使用者選一個 MATRIX 套組，零件面板只顯示套組裡的零件與剩餘數量，用超過會提醒。M5 要依商品代號彙總零件，匯出 Excel 與 PDF，並一鍵帶入 MATRIX 商店購物車。使用者交代不用再問、速度要快，由 Claude 依判斷決定。

## 決定

### 套件資料：`public/kits/index.json`

- 格式：`{ kits: [{ id, name, product, source, parts: [{ part, qty }], missing }] }`。`qty` 是套組裡的數量；**null 代表在套組裡、但數量還不知道**，此時不設上限。
- 現有資料裡**沒有任何套組的數量**：商店 `products.json` 的 BUNDLE 商品沒有內容清單，Studio 零件面板檔（`MATRIX-Studio2.0-parts/Folder/…`）只列出零件，每筆的第三行 `2 15` 是顏色，不是數量。
- `pnpm kits:import <面板檔> --id … --name … --product …` 把 Studio 面板檔轉成套件；Studio 零件名與 STEP 檔名不同的用對照表處理（例如 `METT-MG001` → `MTT-MG001`，TT 輪胎與輪框是同一個 STEP）。重新匯入會保留已經填好的數量。
- 目前只有 **MATRIX MissionGo Set（MA321）**：27 個零件可用，3 個還沒有 3D 零件（6 Cell AA Battery Box、MATRIX Color Sensor V3、RC Servo Bracket），面板上列出名稱。
- **數量要由 MATRIX 人員填進 `index.json`**（把 `null` 改成數字），填了之後超量提醒就會生效。

### 套件模式

- 零件面板頂端選套組；選了之後面板只顯示該套組的零件，搜尋也只在套組內。每個零件顯示用量（`×2`，或有數量時 `2/4`，超過變紅）。
- 選的套組存在模型裡（`model.kit`，選填欄位，`formatVersion` 不變），可以 undo，存檔後下次打開仍是同一個套組。
- Checks 面板多一組「Beyond the kit」：不在套組裡的零件、用量超過套組數量的零件，點一下選取。
- 一鍵鎖付：套組裡有螺絲時，只用套組裡的螺絲螺帽；套組沒有螺絲時（例如 MissionGo 用快拆連接件）照常用全部零件庫，加入的螺絲會被列為不在套組裡。之後可以讓鎖付在套件模式改用快拆連接件。

### 零件清單（BOM）

- 整個模型（含子模型）依**商品代號**彙總；沒有商品的零件放在最後、標「not in store」。
- 一個商品對應多個 STEP（左右一對的 TT 馬達支架 07-0008）時，套數 = 用得最多的那個檔案的數量（2 個左、1 個右 = 2 套）。
- **訂購數量**至少是商店的最低訂購量（MOQ）：螺絲螺帽一包 100，用 5 顆也訂 100。小計 = 單價 × 訂購數量，與商店購物車算法相同。商店單價為 0 的商品列為「洽詢」，不計入總價。
- 匯出：Excel（ExcelJS，含零件圖）與 PDF（jsPDF，A4，含零件圖、自動分頁）。兩個函式庫只在按下匯出時才下載，不影響開啟速度。零件圖沿用零件面板的縮圖。
- 一鍵加入商店購物車：開新分頁到 `MATRIX-BOM-GENERATOR/#cart/<代號>:<數量>,…`（代號經過 URI 編碼）。商店端在 `shopscript.js` 的 `handleHashRoute` 加 `#cart/`：已知代號填入數量、未知代號忽略、移除網址的 hash（重新整理不會重複加入），並打開購物袋。

## 不採用

- **把套組數量寫死在程式裡**：數量會變，放在 JSON 由人員維護。
- **自己產生 XLSX**：ExcelJS 已經是商店在用的函式庫，含圖片支援；按需載入，不影響一般使用者。

## 影響

- 驗收：`e2e/bom.spec.ts`（套件面板、用量、Beyond the kit；零件清單、總價、購物車連結、Excel / PDF 下載），單元測試 `bom.test.ts`。
- 商店端的 `#cart/` 改動在 MATRIX-BOM-GENERATOR repo，需要推上去購物車按鈕才會在線上生效。
