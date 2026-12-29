# 0005 純靜態網站，部署在個人帳號的 GitHub Pages

- 狀態：已接受（2026-12-29）

## 背景

第一版不需要帳號、雲端存檔或分享。BOM 產生器已經用 GitHub Pages 部署。

## 決定

- 無後端。模型存成本機檔案，並用 IndexedDB 自動存檔。
- 放在個人 GitHub 帳號，GitHub Actions 測試通過後建置並部署到 Pages。

## 影響

- **免費帳號的 Pages 需要公開 repo**，程式碼會公開。如需保密，改用 GitHub Pro（私有 repo 也能用 Pages）或其他託管方式。
- 之後要加雲端功能時，需要另外的後端服務。
