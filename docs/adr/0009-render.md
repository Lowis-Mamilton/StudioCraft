# 0009 擬真渲染（M7）

- 狀態：已接受（2026-12-30）

## 背景

M7 要在瀏覽器裡用路徑追蹤產生擬真圖片：依 STEP 顏色與分類對應材質，提供燈光與背景預設，匯出高解析 PNG，手機上只要能跑。使用者交代不用再問，由 Claude 依判斷決定；以下是決定與理由。程式在 `apps/web/src/render/`。

## 決定

### 路徑追蹤器

- **three-gpu-pathtracer 鎖在 0.0.28。** 0.0.29 起移除了 WebGL 版（`WebGLPathTracer`），只剩 WebGPU 版；0.0.28 是最後一個有 WebGL 版、又相容 three 0.188 與 three-mesh-bvh 0.10 的版本。它在 0.0.28 已標為 deprecated，console 會出現一行警告，功能正常。
- 渲染用**自己的 WebGL2 context**，不共用 3D 視窗的。關閉對話框時整個 context 丟掉（`forceContextLoss`），GPU 資源一次釋放。
- 需要 WebGL2 和 `EXT_color_buffer_float`（32-bit float 累積）。沒有時對話框直接說明原因。
- **延遲載入**：`RenderDialog` 打開時才用 `import()` 載入 `session.ts`（路徑追蹤器、BVH worker 都在這一塊），路徑追蹤器不會進建模器的啟動 bundle。`RenderDialog` 本身也有 default export，可以再用 `React.lazy` 延遲載入。

### 場景

- 每個可見零件把世界變換烘進頂點，**依材質合併成一個 mesh**；一個模型通常不到 20 個 mesh，BVH 只建一次，而且在 Web Worker 裡建（`bvh.worker.ts`），頁面不會卡。
- **三角形預算 300 萬**（`detail.ts`）：超過時螺絲螺帽改用低精度網格（螺紋很細，遠看看不出來），還不夠就全部用低精度。手機與平板一律用低精度（同 ADR 0007）。
- **地板**：模型下方的大圓盤，中間不透明、往外漸淡到背景。關掉地板時不從 BVH 移除，而是讓光線直接穿過，切換不用重建。

### 材質（`materials.ts`）

依「分類 → 顏色明暗 → 名稱」查一張小表，第一條符合的規則決定：

| 規則 | 材質 | metalness / roughness |
|---|---|---|
| 輪子（WHEEL）或名稱有 tire / belt 的深色部分 | 橡膠 | 0 / 0.9 |
| 名稱有 Quick Connector、Nylon、Plastic | 塑膠（保留顏色） | 0 / 0.45 |
| SCREW、NUT、D SHAFT、LEADSCREW | 鋼（統一鋼色），深色為黑氧化 | 1 / 0.25；0.7 / 0.45 |
| 馬達的灰色部分（外殼、金屬齒輪箱） | 鋼 | 1 / 0.25 |
| 樑、板、支架、軸套、齒輪等鋁件 | 有顏色：陽極處理（保留色相）；灰白：鋁本色；深色：黑色陽極 | 0.9 / 0.35；0.95 / 0.3；0.6 / 0.4 |
| 其他（電子、馬達、輪子） | 塑膠 | 0 / 0.45 |

沒有商店分類的零件（商品目錄讀不到、或不在商店裡）從名稱猜鋼件或鋁件。近乎全黑的顏色會稍微提亮，白色鋁件會稍微壓暗，避免變成黑洞或完美鏡面。

### 燈光與背景

- **Studio**：明亮的室內環境（地平線一圈亮帶、頭頂大柔光箱）＋左前上方主光、右側補光。
- **Outdoor**：藍天、亮地平線、暖色地面＋太陽（清楚的陰影）。
- **Dark**：近黑的環境、上方柔光＋模型後方兩條冷色長條燈勾出輪廓，地板略有光澤。
- 環境貼圖繞 Y 軸對稱，燈光依相機方向擺放，所以從哪個角度看都一樣好看。
- **背景**：路徑追蹤一律輸出透明背景；白色與漸層在預覽和下載 PNG 時才合成上去，所以背景顏色精確，不受色調映射影響；選「透明」就直接輸出透明 PNG（預設關掉地板）。

### 不讓頁面卡住

- 每個 animation frame 只追蹤幾個 tile（每個約 384×384 像素），數量看前一個 frame 的間隔調整：順就多做一點（最多每 frame 兩個 sample），慢就減少；只做一個 tile 還是慢（大模型、慢 GPU）就把 tile 切小。（試過用 WebGL2 fence 等 GPU 做完再送下一批，但 Windows 上 fence 要好幾個 frame 才回報，反而太保守。）
- renderer 本身輸出線性、不做色調映射，色調映射（Khronos PBR Neutral，與 3D 視窗相同）和 sRGB 在自己的顯示 pass 裡做。原因：three 依「畫到畫布或畫到 render target」產生不同的 shader 版本，背景非同步編譯的版本若和實際用的不同，第一個 sample 會同步重新編譯，Windows 上整頁卡住 20 秒以上。
- **減噪**：顯示 pass 內建 5×5 的保邊濾波，只平均顏色相近的鄰點；容許的色差隨 sample 數的平方根縮小，sample 越多濾得越少。可以關掉（Reduce noise）。

## 已知限制

- Windows（Chrome 的 ANGLE/D3D11）第一次編譯路徑追蹤 shader 要 30–45 秒，期間頁面正常，對話框顯示「Compiling shaders…」；同一個瀏覽器再開約 5 秒（Chrome 快取了 shader）。
- 很大的模型準備時仍有不到一秒的停頓（three-gpu-pathtracer 內部合併幾何、把 BVH 打包成貼圖），1000 個零件約兩次各 0.9 秒。
- 4K 以 32-bit float 累積，約需 400 MB 顯示記憶體；手機預設用「目前視窗」大小和 64 samples。記憶體不足造成 context 遺失時，對話框會提示改用較小尺寸。

## 不採用

- **WebGPU 版（0.0.29 以後）**：手機與平板的 WebGPU 支援仍不一致，而且要另一套 renderer（`three/webgpu`）。WebGPU 普及後再換；`session.ts` 是唯一碰路徑追蹤器的地方。
- **每個零件一個 mesh 交給路徑追蹤器**：1000 個以上的 mesh 時，它逐個 mesh 處理幾何和材質，慢很多。
- **只留陰影的透明地板（shadow catcher）**：WebGL 版不支援，要多渲染一次才做得到。

## 影響

- 新增依賴：three-gpu-pathtracer 0.0.28（連帶 peer 依賴 xatlas-web，沒有用到）。
- ADR 0007「路徑追蹤只支援 WebGLRenderer」：新版改成只支援 WebGPU，但鎖在 0.0.28，0007 的決定不受影響。
- 建模器要加「Render」按鈕，以 `flatten(model, assemblyId)` 和 3D 視窗的相機開啟 `RenderDialog`。
