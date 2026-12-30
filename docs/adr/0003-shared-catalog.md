# 0003 共用 MATRIX 商店的商品目錄

- 狀態：已接受（2026-12-29）

## 背景

MATRIX-BOM-GENERATOR 已經有 `products.json`（313 個商品，含代號、名稱、分類、價格、重量、MOQ、CAD 檔名）與 `categories.json`（30 個分類），並有自己的 admin 工具維護。STEP 檔名就是商品代號。

## 決定

StudioCraft 不另存商品資料：執行時從 BOM 產生器的 GitHub Pages 讀取 `products.json`、`categories.json` 與商品圖片，再以商品代號跟 `public/parts/index.json`（3D 與接點）合併。

## 影響

- 商品名稱、價格、分類只在一個地方維護。
- StudioCraft 依賴 BOM 產生器網站可連線；要做離線快取（Service Worker）避免斷線時無法使用。連線很慢時，已有上次的目錄就最多等 3 秒，先用舊的開啟，新的存起來下次用。
- `products.json` 的欄位改名會影響 StudioCraft，改之前要同步。
