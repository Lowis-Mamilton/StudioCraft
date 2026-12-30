# 0013 讓搜尋引擎找得到

- 狀態：已接受（2026-12-30）

## 背景

網站原本只有「StudioCraft」這個標題，沒有說明文字；沒有 WebGL 的瀏覽器（許多爬蟲就是）打開會因為 Three.js 建不出畫面而整頁空白，搜尋引擎沒有東西可以收錄。

## 決定

- **首頁**：`apps/web/index.html` 放標題、說明、canonical、Open Graph 與 WebApplication 結構化資料。`#root` 裡放一段靜態介紹，載入後由 React 取代；**沒有 WebGL 2 時不啟動 React，保留這段介紹**並說明原因。
- **介紹頁**：`public/about.html`（英文）與 `public/zh-tw.html`（繁體中文），純 HTML、互相以 `hreflang` 標示。操作介面仍然只有英文；中文頁是給用中文搜尋的人看的。
- `public/sitemap.xml` 列出這三頁。`admin.html` 標 `noindex`。
- **不放 `robots.txt`**：它只在網域根目錄有效，而專案網站在 `/StudioCraft/` 底下；沒有它就是允許收錄。
- **IndexNow**：`public/<金鑰>.txt` 是公開的驗證檔（不是秘密），內容改版後可通知 Bing 等搜尋引擎重新收錄。Google 不支援 IndexNow，要用 Search Console。
- 介紹頁的圖（`public/about/*.jpg`）是實際的 StudioCraft 畫面與渲染圖。文案不使用 BrickLink／LEGO 的名稱。

## 影響

- 網址改變（例如換成自訂網域）時，`index.html`、兩個介紹頁與 `sitemap.xml` 裡的絕對網址要一起改。
- 驗收：`e2e/seo.spec.ts`。
