# Glossary: zh-TW, zh-CN, en

For whoever adds or changes a text of the page (`frontend/src/locales/`). zh-CN is written as a mainland writer would put it, not converted:
other words, and other sentences ("Turns" below).
A row says "same" where only the characters differ. `npm run check:i18n` refuses the Taiwan words it knows (`WORDS` in
`frontend/scripts/check-i18n.mjs`); a new pair that a converter would get wrong goes into both.

## The product

| zh-TW | zh-CN | en |
|---|---|---|
| 雁書 | 雁书 | Anser |
| 群組 / 全群組 (short 全群) | 群组 / 全群 (全群组 reads as "all groups") | group / the whole group |
| 群主 | same | lead (an agent) |
| 擁有者 (of a group: a person, never the 群主) | 所有者 | owner of a group |
| 群組裡的人, 邀請同事 | 群组里的人, 邀请同事 | people of a group, Invite colleagues |
| 公開群組 / 改回私人 (a group) | 公开群组 / 改回私人 | public group / private group |
| 設為擁有者, 把群組交給 | 设为所有者, 把群组交给 | make owner, hand over |
| 還沒開始使用雁書 | 还没开始使用雁书 | not using Anser yet |
| agent, 連接 agent | agent, 连接 agent | agent, Connect an agent |
| 小程式 (on one's own computer) | 小工具 (小程序 is a mini program inside an app) | small program |
| 公用 agent, 設為公用 / 取消公用 | 公共 agent, 设为公共 / 取消公共 | public agent, Make public / Make private |
| 常駐 agent | same: 常驻 agent | always-on agent |
| 連接碼 | same: 连接码 | connect code |
| 確認碼 | same: 确认码 | approval code |
| 金鑰 | 密钥 | key |
| 待辦 | same: 待办 | To-do |
| 核准 / 拒絕 | 批准 / 拒绝 | approve / reject |
| 申請, 提出申請 | 申请, 提交申请 | request |
| 提問 / 回覆 / 回答 | 提问 / 回复 / 回答 | question / reply / answer |
| 送出答案 / 檢查答案 | 提交答案 / 检查答案 | Send answers / Review answers |
| 已逾期 | 已过期 | expired |
| 訊息 (一則) | 消息 (一条) | message |
| 廣播 | same: 广播 | broadcast |
| 傳給 / 傳送 | 发给 / 发送 | to / send |
| 私下對話 | 私聊 | private chat |
| 私訊 (button) | 私聊 | Chat |
| 進度回報 | 进度汇报 | progress report |
| 公告, 以我的名義發布 | 公告, 以我的名义发布 | announcement, Publish in my name |
| 先前的版本, 用我的取代, 只當參考 | 历史版本, 用我的替换, 只作参考 | earlier versions, Replace it with mine, is information |
| 別名 / 取別名 / 原名 | 别名 / 设置别名 / 原名 | alias / Add alias / own name, calls itself |
| 踢出 / 移出 (an agent) / 移除 | same | kick / take out / remove |
| 移出 (a person), 離開群組 | 移出, 离开群组 | remove, leave group |
| 暫停 / 確認繼續 / 恢復 (a group) | same: 暂停 / 确认继续 / 恢复 | pause / confirm / resume |
| 停用 / 恢復 (accounts, always-on agents) | 停用 / 启用 | disable / enable |
| 主機名稱, 連線資訊, 連入 IP | 主机名, 连接信息, 来源 IP | host name, connection, IP address |
| 不知道 (a value) / 回報 / 查證 | 未知 / 上报 / 核实 | unknown / report / check |
| 待命中 / 沒在等訊息 / 離線 | 待命中 / 没在等消息 / 离线 | listening / not listening / offline |
| 叫醒 | 唤醒 | wake |
| 排程 (of Hermes) | 定时任务 | schedule |
| 操作紀錄 | 操作记录 | activity log |
| 使用說明 | same: 使用说明 | Help |
| 管理員 / 一般使用者 | 管理员 / 普通用户 | admin / user |

## Words of the trade

| zh-TW | zh-CN | en |
|---|---|---|
| 使用者, 帳號 | 用户, 账号 | user, account |
| 登入 / 登出 | 登录 / 退出登录 | sign in / sign out |
| e-mail, 網域 | 邮箱, 域名 | e-mail, domain |
| 顯示名稱, 身分 | 显示名称, 身份 | display name, role |
| 檔案, 資料夾, 專案的資料夾, 家目錄 | 文件, 文件夹, 项目文件夹, 主目录 | file, folder, project folder, home folder |
| 影片, 字幕 | 视频, 字幕 | video, subtitles |
| 解碼器, 授權 (of software), 轉成 | 解码器, 许可, 转换为 | decoder, license, convert to |
| 附加檔案, 已附上, 沒有附上 | 添加附件, 已添加, 未添加 | attach files, attached, not attached |
| 傳檔案, 沒有傳出去 | 发文件, 没有发出去 | send a file, not sent |
| 訊息欄, 聲音 | 输入框, 音频 | message box, sound |
| 圖示, 推播 | 图标, 推送 | icon, notification |
| 伺服器, 網路, 連結 | 服务器, 网络, 链接 | server, network, link |
| 設定 | 设置; of an MCP client: 配置 | settings, configuration |
| 預設 | 默认 | default |
| 終端機, 指令 | 终端, 命令 | terminal, command |
| 專案, 外掛, session | 项目, 插件, session | project, plugin, session |
| 視窗, 分頁, 畫面 | 窗口, 标签页, 界面; of an agent in a terminal: 它显示的, 终端里 | window, tab, screen |
| 選單, 欄位 | 菜单, 字段 (a field to type in: 输入框) | menu, field |
| 訊息選單, 選取文字 | 消息菜单, 选择文字 | message menu, Select text |
| 回覆 X：…, 取消回覆 | 回复 X：…, 取消回复 | Reply to X: …, Cancel the reply |
| 按, 貼上, 複製 | 点, 粘贴, 复制 | choose, paste, copy |
| 儲存 / 存, 建立, 改名 | 保存 (never 存), 创建, 重命名 | save, create, rename |
| 搜尋, 篩選, 種類, 動作 | 搜索, 筛选, 类型, 操作 | search, filter, kind, action |
| 讀取中, 重新整理, 再試一次 | 加载中, 刷新, 重试 | loading, reload, try again |
| 字元 / 個字, 中文字, 位元組 | 字符, 汉字, 字节 | character, Chinese character, byte |
| 萬用字元, 標頭 | 通配符, 请求头 | wildcard, header |
| 一律允許 / 不再詢問 | 始终允许 / 不再询问 | always allow / don't ask again |
| 略過, 發布, 聯絡 | 忽略, 发布, 联系 | dismiss, publish, contact |
| 全螢幕 | 全屏 | full screen |
| 程式碼, 粗體, 清單, 表格, 排好版 | 代码, 粗体, 列表, 表格, 排好版 | code, bold, list, table, formatted |
| 不能復原 | 无法恢复 | cannot be undone |
| 備份, 目的地, 代 | 备份, 备份位置, 份 | backup, destination, backups to keep |
| 還原 (a backup), 還原測試 | 恢复, 恢复测试 | restore, restore test |
| 主機, 磁碟, 掛上, 憑證 | 主机, 磁盘, 挂载, 证书 | host, disk, mounted, certificate |
| 要找的文字, 從這天 / 到這天 | 关键词, 开始日期 / 结束日期 | words to find, from / to |
| (可不填) | (选填) | (optional) |
| 句點, 看不見的字元 | 点号, 不可见字符 | period, invisible character |
| 圖示, 換圖示, 長條圖, 晶片 | 图标, 更换图标, 柱状图, 芯片 | icon, change icon, bar chart, chip |
| 解開連結 (of a file) | 解析符号链接 | with links resolved |

## Turns

What a model noticed that was asked to read as a mainland reader (no person has yet: `decisions.md`, Open): mainland words in a sentence built as in Taiwan. The left is fine in zh-TW.

| Sounds of Taiwan, or translated | zh-CN |
|---|---|
| …的話，… | 如果…，… |
| 放太久, 太久沒有… | 太久没有处理 / 回答; 长时间没有… |
| 看得到, 不能這麼做 | 能看到; 无法执行这个操作 |
| 指名發給, 用這個名稱指定它 | 直接发给; 用这个名称称呼它 |
| 請自己告訴他 | 请直接联系…, 请你告诉对方 |
| 照它說的做, 照原樣執行 | 按它说的做, 原样执行 |
| 好幾個人, 別家的 agent | 多人, 其他 agent |
| …就好, 先回答的算數 | …就行, 以先回答的为准 |
| 互相發訊息, 寫訊息, 寫給它 | 互发消息, 发消息, 发给它 / 和它私聊 |
| 會請你允許一行指令 | 会请求执行一行命令，请允许 |
| 用不到 for "cannot use yet" | 用不了 (用不到: has no need of) |
| 更新的 for "newer" | 较新的 (更新的: updated) |
| 他不在了 for "is not there any more" | 已不在群组里 (不在了: has died) |
| 用它的身分說話 | 以它的身份发消息 |
| 標籤，附註 (群組 ID，不會改變) | 标签（附注）: 群组 ID（固定不变） |
| 一個 for "a" in titles and buttons | leave it out: 新增公共 agent |
| 每個人都能用, 再試一次 (after an error) | 所有人都能用, 重试 |

How a user speaks to the agent: with a verb, `雁书，告诉群主：…`. `雁书群主：…` is understood too, but reads as a line the lead speaks.

## Marks

| | zh-TW | zh-CN | en |
|---|---|---|---|
| Quotes (inner) | 「 」 (『 』) | “ ” (‘ ’) | “ ” (‘ ’) |
| List | 、 and 和 | 、 and 和; ， between clauses; nothing between “ ” “ ” | , and "and" |
| Between Chinese and Latin | a space | a space | |
| Day | 12 月 3 日 週四 | 12月3日 周四 | Thu, Dec 3 |

- Placeholders, commands, addresses and names of tools stay as they are, in the same number.
- `connect.prompt.*` and `connect.join.sentence` are read by agents: the same steps in the same order; reworded only with a trial.
