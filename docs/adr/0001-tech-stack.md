# 0001 技術選型：TypeScript 介面 + Three.js + Rust/WASM 核心

- 狀態：已接受（2026-12-29）；渲染 API 與吸附的位置由 [ADR 0007](0007-builder-core.md) 修改

## 背景

要做到「介面像 Studio、操作更流暢」，還要在桌機、平板、手機上完整建模。Studio 有大量面板（零件面板、步驟清單、屬性、說明書編輯），同時吸附搜尋、碰撞、接合圖、STEP 解析都是重運算。

## 決定

- **介面**：TypeScript + React。面板類介面用網頁 DOM 最好做，也最好做響應式。
- **3D 視窗**：Three.js，優先用 WebGPU 渲染器，不支援時自動退回 WebGL2。場景以命令式管理（不用 react-three-fiber），同種零件用 InstancedMesh / BatchedMesh 合批，才能達到 2000 零件 60fps。
- **重運算**：Rust 編成 WebAssembly（`crates/core`，wasm-bindgen），在 Web Worker 執行，不卡住畫面。負責 STEP 解析與接點辨識、`.conn` 解碼、吸附搜尋、碰撞（parry3d）、接合圖分析。同一份 Rust 也原生執行，給測試和驗收工具用。

## 不採用

- **全 Rust（Bevy / egui）**：效能最好，但 Studio 那種複雜面板與三種響應式版面很難做，開發也慢。
- **純 TypeScript**：開發最快，但碰撞、吸附在 2000 零件規模可能不夠快，之後再改寫成本更高。

## 影響

- 開發環境需要 Rust（含 `wasm32-unknown-unknown` 目標）與版本對應的 `wasm-bindgen-cli`。
- JS 與 WASM 之間傳資料要設計成批次傳輸（例如 Float32Array），避免逐筆呼叫的開銷。

> 補充（2026-12-30）：吸附（ADR 0007）、碰撞與接合圖（ADR 0010）實際放在 TypeScript；Rust 核心負責 STEP 解析、接點辨識與 `.conn` 解碼。
