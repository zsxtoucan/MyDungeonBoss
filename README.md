# 職場地下城・真心不騙（Cocos Creator 3.8.5 版）

由 `職場地下城多人桌台.html` 移植而來。可以和電腦玩（你 ＋ 2–4 隻電腦水豚），也可以線上開房和朋友玩（3–5 人，空位由電腦補上）。

線上版：https://bow-capybara.ow-apybara.workers.dev/capybara-dungeon/

## 開啟
用 Cocos Dashboard 加入專案資料夾 `C:\workspace\game\work`，打開 `assets/scenes/Main.scene` 預覽。

## 結構
- `assets/scenes/Main.scene`：Canvas ＋ `DungeonGame` 元件，整個畫面在執行時用程式建出來。
- `assets/scripts/GameData.ts`：20 隻怪物、5 隻角色、戰力計算（特殊規則）、AI 決策，邏輯與 HTML 版一致。
- `assets/scripts/DungeonGame.ts`：遊戲流程（出牌宣告、質疑、信用破產、結案表態、結算、洗牌重發、最終排名）與畫面、動畫、音樂。
- `assets/scripts/UIKit.ts`：面板／文字／按鈕／輸入框／Sprite 小工具。
- `assets/scripts/DungeonRules.ts`：線上對局的規則（伺服器和遊戲共用），不含畫面。
- `assets/scripts/DungeonNet.ts`：連到房間伺服器（斷線自動重連、記住座位）。
- `server/`：房間伺服器（`DungeonRoom.ts`）與大廳接口（`hub.ts`），跑在水豚大廳的 Cloudflare Worker 裡。
- `assets/resources/`：圖卡、怪物角色、水豚角色、場景圖、BGM（由全專案包與 HTML 內嵌圖轉出）。

## 設計解析度
1920×1080 橫式、SHOW_ALL。手機直式版面尚未做。

## 命令列建置（web-mobile）
```
CocosCreator.exe --project "C:\workspace\game\work" --build "platform=web-mobile;startScene=d6890ffb-32ce-4cff-b7e1-498de6623ed1"
```
結束碼 36 代表成功，輸出在 `build/web-mobile`。


## 線上多人（介面參考逆時孤島）
- 線上大廳：左邊建立房間（暱稱、房名、3／4／5 人），右邊房間列表（輸入代碼加入、篩選、快速加入）。
- 茶水間（等待室）：房間代碼、複製邀請、座位、選角色和暱稱；同事按「準備完成」，室長按「開始遊戲」。
- 遊戲中斷線有 8 秒可以回來（重新整理會回到原座位），超過就由電腦代打；室長離開會換人當室長。
- 結束後室長按「再玩一局」，大家回到茶水間。
- 伺服器決定一切，每個人只看得到自己的手牌。

## 發布到水豚大廳
1. 先照上面建置 web-mobile。
2. 執行 `node tools/sync-hub.mjs`：把遊戲和房間伺服器複製到 `C:\workspace\game\TestGame\web-deploy`，並接好大廳設定（只會改一次）。
3. 在 web-deploy 用 wrangler 部署整個大廳。
