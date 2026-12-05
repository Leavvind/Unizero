# UniZero 链接与文献关系设计（Links & Uniconnection）

UniZero 横跨 Zotero（权威书目与附件存储）和 Obsidian（日常阅读与写作前端）。为了让笔记与论文之间、论文与论文之间建立持久可导航的关联，系统构建了两套互补的纯派生关系层：

1. **手写文档链接层（§1–§4）**：用户在 Vault 笔记、论文 Raw Markdown 或论文 Canvas 中显式写入 `unizero://` 链接。Obsidian 插件与 Zotero add-on 共用 `@unizero/links` 解析文档，派生出双向链接面板、论文摘抄（Key）以及跨论文的阅读关联。
2. **书目缓存反向索引层（§5–§6）**：Zotero add-on 从在线数据源缓存的 `References` 分片与历史 `unizero:excerpts` 子笔记中，在内存里构建库内反向引用与文献耦合（Relation），用于在尚未撰写笔记时发现潜在相关文献。

围绕这两套基础机制，§7 与 §8 说明两类跨端建链与捕获流程（Obsidian `@` 在线搜索入库、Zotero 阅读器高亮关联并暂存到 Canvas），§9 汇总跨进程边界与宿主内部接口兼容备忘。用户侧用法见 [Obsidian 插件说明](../apps/obsidian-plugin/README.md) 与 [Zotero add-on 说明](../apps/zotero-addon/README.md)，跨进程契约见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 代码落点

| 模块 | 主要路径 |
| --- | --- |
| URI 解析、文档扫描、证据单元与链接角色（§1–§2） | `packages/links/src/`（`linkTarget.ts`、`documentLinks.ts`、`roles.ts`、`vaultMentions.ts`） |
| Vault UID、链接打开与编辑器补全（§1.1–§1.2） | 插件 `src/vaultIdentity.ts`、`src/linkTarget.ts`、`src/linkOpening.ts`、`src/linkCompletion.ts`、`src/suggest.ts` |
| 双端链接索引与 Vault 提及同步（§3） | 插件 `src/linkIndex.ts`、`src/vaultIndex.ts`、`src/externalIndex.ts`、`src/vaultMentionSync.ts`；add-on `src/modules/paperLinkIndex.ts`、`src/modules/vaultMentionIndex.ts`、`src/zotero/paperLinkSources.ts` |
| Zotero Uniconnection 与项目画布（§4.1、§4.3） | add-on `src/ui/unizeroHome*.ts`、`src/ui/paperSection*.ts`、`src/ui/projectCanvas.ts`、`src/projects/projectCanvas*.ts` |
| Obsidian 关系与反链面板（§4.2） | 插件 `src/detailView.ts`、`src/paperRelations.ts`、`src/backlinksView.ts`、`src/outgoingLinks*.ts`、`src/unlinkedMentions.ts` |
| 书目反向索引与文献耦合（§5） | add-on `src/modules/uniConnection.ts`、`src/modules/uniConnectionSync.ts` |
| 引用摘句兼容读写（§6） | add-on `src/zotero/excerptNote*.ts`、`src/zotero/excerptAnnotations.ts` |
| `@` 在线搜索与入库（§7） | add-on `src/modules/paperDiscovery.ts`、`src/zotero/paperImport.ts`；插件 `src/onlineImport.ts`、`src/importModal.ts` |
| 阅读器高亮暂存到 Canvas（§8） | add-on `src/ui/readerLinkMenu.ts`、`src/modules/inTextCitations.ts`、`src/modules/canvasStaging.ts`、`src/zotero/citationCandidates.ts`、`src/zotero/highlightStaging.ts`；插件 `src/capture/stagingArea.ts`、`src/capture/canvasStagingSync.ts` |

---

## 1. 目标身份、URI 与链接角色

文档链接表达的是用户在正文中明确写下的引用意图，不等于论文书目里的 References / Citations，也不从标题相似度自动推断。为了让链接在笔记改名、目录调整或文献元数据更新后依然有效，系统将“持久身份”与“文件路径或展示别名”彻底分离，并在此基础上定义统一的 URI 语法与关系角色。

### 1.1 目标身份与 Vault UID

Zotero 目标通过 `libraryID + itemKey` 唯一标识（指定特定子附件时附加 `attachment=<attachmentKey>`），不使用可能变化或重名的 citekey 作为持久主键。Obsidian Vault 笔记则通过逻辑库标识与笔记唯一标识 `vaultID + UID` 定位；文件路径仅作为运行期动态维护的 `vaultID + UID → 当前路径` 映射，因此同一 Vault 内笔记重命名或移动目录只需更新内存映射，无需改写引用方文档。

- **附件作用域隔离**：`attachment` 参数仅在目标所属 Zotero 条目的子附件内解析，不在其他条目或其他文库中猜测回退。
- **Vault 逻辑标识管理**：`vaultID` 保存在插件设置中并随同步传播。当用户将某个文件夹复制成另一个独立 Vault 时，需显式执行 **Treat as a new Vault…** 生成新的 `vaultID`，插件不会在后台自行重置；遇到指向其他逻辑 Vault 的链接时，仅提示打开对应 Vault，不扫描本机磁盘目录。
- **复用已有 UID 体系**：插件默认读取笔记 frontmatter 的 `uid` 字段，也支持按用户配置的正则表达式从文件名提取 UID。UID 全程按不透明字符串处理，不做日期或数字解析，保留前导零。
- **仅在显式动作时写入 UID**：只有用户主动执行“设置当前文档 UID”、创建指向无 UID 笔记的链接、或在 Unlinked mentions 中点击 **Link** 时，插件才会向目标笔记写入 `uid` frontmatter。渲染、建索引与打开面板期间不改动笔记，也不运行后台自动编号器，避免与 Templater 等用户侧工具冲突。
- **重复与改绑处理**：若同一 Vault 内检测到重复 UID，导航立即中止并列出全部冲突文件供用户排查，不按路径字母序或最近打开顺序任选一个。用户手动修改某篇笔记的 UID 即视为更换其身份，旧链接不会按标题自动改绑到新 UID。

### 1.2 URI 协议与定位降级

内部链接统一采用两类格式：`unizero://paper/<libraryID>/<itemKey>[.pdf|.md][?attachment=…&page=N][#标题|#%5E块ID]` 与 `unizero://note/<vaultID>/<UID>[#标题|#%5E块ID]`。`unizero://` 仅在安装了插件的 Obsidian 内部生效，不注册为操作系统级协议；从 Zotero 等外部应用跳入 Obsidian 时使用 `obsidian://unizero?target=<编码后的目标>`（或带条目身份参数），二者在插件内汇入同一套目标解析逻辑。所有插入入口（`@`、`-@`、侧栏按钮、搜索弹窗、拖拽）共用同一个序列化器，生成的链接标签作为普通 Markdown 文本归用户所有（自动转义方括号），后续不会随 Zotero 元数据改动而自动重写。

解析与打开遵循**“目标身份严格校验，文档内锚点优雅降级”**的原则：只要目标文档本身存在且身份无冲突，就优先打开该文件；文档内部的标题或块 ID 失效时仅弹出轻提示，不把整条链接当作死链拦截，也不自动改写原文链接。

| 场景 | 打开行为 |
| --- | --- |
| 标题或显式块 ID 存在 | 打开目标文件并滚动定位（块正文修改后只要 `^id` 仍在即可正常定位） |
| 标题已改名、删除或存在同名歧义 | 正常打开目标文件，轻提示标题定位不可用或存在多个候选 |
| 块 ID 已删除 | 正常打开目标文件，轻提示块定位不可用 |
| `.md^`、`.md#^` 等未写完的尾部锚点 | 打开对应文件并保留已指定的 `attachment` 参数 |
| 目标笔记 UID 重复 | 展示冲突文件列表，不打开任何一篇 |
| 目标条目、文件或显式指定的 `attachment` 缺失 | 报错提示缺失或尚未同步，不回退打开其他附件，也不自动新建同名文件 |

- **单次编码与严格语法边界**：URI 的路径段、查询参数与锚点片段分别编码，解析时只解码一次。非法身份、冲突参数、非正整数页码（`page` 固定表示 PDF 物理页，不引入 `.pdf.N` 等第二套写法）或未知目标类型直接拒绝；普通网页链接、`zotero://`、`obsidian://` 与原生 `[[...]]` 保持宿主默认行为，不引入 `[[@...]]` 语法（0.11.0 之前的裸 `@libraryID/itemKey` 现按普通文本处理）。
- **块定位与 Raw 编辑方式**：块级跳转只依赖文档中已有的显式 `^block-id`，不把易变的行号当作持久锚点；论文的 `unizero:raw` 附件直接由 Obsidian 原生编辑器打开原文件定位，插件不再内置独立 Raw 编辑器，也不复制第二份 Raw 副本。

### 1.3 链接角色模型

并非所有 `unizero://` 链接都代表同等权重的学术关联。系统根据插入前缀（`@` 与 `-@`）以及链接两端的文档身份，将手写链接划分为不同角色：

- **计入关系（`@`）与仅作导航（`-@`）**：通过 `@` 插入的链接计入索引与关系面板；通过 `-@` 插入的链接在同一 URI 后附加 Markdown title `"nocite"`（后续继续链式补全标题或块锚点时保留该 title），在编辑器和阅读视图中渲染为可点击的灰色虚线标签，但完全不进入任何索引或关系列表。将 `nocite` 放在 link title 而非 URI 查询参数中，是为了让旧版插件与 MCP 仍能按既有 URI 规则无障碍解析链接目标。
- **论文笔记的归属边界**：只有带 `unizero:raw` 或 `unizero:canvas` 标签的 Zotero 附件才视为该论文自身的阅读笔记；指向某篇论文的 PDF 或任意子附件的链接，在统计关系时统一归并到所属论文条目上。
- **Key / Papers / Notes 三类角色分组**：
  - **Key（论文自链）**：论文 X 自己的 Raw 或 Canvas 指向 X 自身（含其 PDF 页码），代表读者从原文中提炼的核心摘抄。双端将其单独列为 **Key**，不混入 References 或 Citations，也不在项目画布中绘制自环连线（若同一条目下非 Raw/Canvas 的普通 Markdown 附件指向 X，仍归入 Citations 的 Notes）。
  - **Papers（论文间关联）**：论文 A 的 Raw / Canvas 指向另一篇论文 B，代表阅读笔记中建立的跨论文关联，在 Obsidian 与 Zotero 双端一致展示。
  - **Notes（笔记关联）**：其余来源或目标涉及普通 Vault 笔记或普通附件的链接归为 **Notes**。这类关联默认只在 Obsidian 侧展示；唯一同步到 Zotero 的例外是“Vault 笔记 → 论文”，由插件汇总后作为该论文的 Citations 快照推送至 Zotero（见 §3.2）。

---

## 2. 证据单元与 PDF 锚点

在笔记中讨论某篇文献时，同一段落往往既包含论文链接，又紧跟着若干处指向原文具体页码的引用，甚至在同一句话里多次提及该论文。如果按字符级链接出现次数机械统计，不仅会重复计数，还会丢失链接前后的论述语境。

为此，`@unizero/links` 按 Markdown 结构块切分**证据单元（evidence unit）**：正文中的一个自然段、单个列表项、标题行或表格行各算一个独立单元；Canvas 文本卡片内部同样按上述 Markdown 块切分，分组标题与连线标签各自独立成单元。

- **同单元提及去重**：在同一证据单元内，无论指向同一目标论文或笔记多少次，双端均将其合并计为**一条提及（mention）**，并以该单元的纯文本作为上下文摘要。
- **同单元 PDF 锚点配对**：同一证据单元内出现的 `zotero://open-pdf/…` 链接自动归属为该条提及的原文页码/批注锚点，不在相邻段落之间跨单元配对；点击打开前会严格校验链接中的文库与附件归属，只打开对应文库下的 PDF。
- **随文派生、不反向改写**：证据单元与锚点关系完全在扫描文档时实时计算，修改或删去段落即同步更新关系，系统不在后台自动补全链接或修补失效锚点。

---

## 3. 共享解析、双端索引与写入边界

Zotero 与 Obsidian 分属两个独立进程且职责不同：Zotero 持有书目数据库与附件目录，无法直接读取用户的 Obsidian Vault；Obsidian 负责日常编辑，但收不到 Zotero 内部状态变更通知，也不应绕过桥接直接遍历 Zotero 的私有 `storage/` 目录。更重要的是，同一份论文 Canvas 或 Raw 可能正在 Obsidian 标签页中处于编辑状态，如果两边同时改写文件就会发生覆盖冲突。

围绕这一现实约束，系统的核心设计是：**解析逻辑共享、索引各自可重建、跨端只传最小快照、文件内容只由 Obsidian 单端写入**。

### 3.1 Obsidian 文档链接索引

Obsidian 插件在本地维护一份可随时删除重建的文档链接索引（`link-index-v1.json`），覆盖当前 Vault 内的 Markdown / Canvas 文件，以及用户显式开启 **Index Zotero documents** 后通过桥接 `GET /link-sources` 拉取的可链接 Zotero 文档。

- **有向记录与按需 UID**：出链与入链分开建模（A 链接 B 不代表 B 链接 A），底层保留每次链接出现的精确位置与证据单元，文档级或条目级计数均在查询时聚合得出。尚未分配 UID 的 Vault 笔记照常按路径索引其出链，只有当某篇笔记被选作链接目标时才需要具备 UID。
- **结构化扫描与来源去重**：Markdown 解析自动跳过代码块与 HTML 注释；Canvas 仅读取文本卡片、分组标签与连线标签，忽略其他 JSON 元数据字段。Zotero 附件即使在 Obsidian 窗口中打开，也始终只按 Zotero 来源统计一次，不会重复算作 Vault 文件；附件列表只从 `GET /link-sources` 获取（Raw Backup、转换导出文件与摘要不纳入来源）。
- **容错保旧与代次隔离**：全量重建与增量重扫均携带递增代次（generation），异步慢任务返回时不会覆盖更新的扫描结果，插件卸载后立即停止写入。只有成功读到空内容或完整跑完一轮清单确认文件移除时，才清理对应来源的旧出链；遇到文件读取失败、暂未同步、分页扫描中途返回 `409` 或桥接离线时，保留上次记录并标为过期。
- **显式暴露覆盖状态**：索引状态细分为未建立、更新中、完成、部分覆盖（如旧版 add-on 缺少某项能力）、离线缓存与失败；未开启 Zotero 文档索引或尚未完成首轮扫描时，界面明确显示“未索引”而非 `0`。

### 3.2 Zotero 论文链接索引与 Vault 提及同步

Zotero 侧的 Uniconnection 不能以“Obsidian 必须同时运行”为前提。因此 `@unizero/links` 完全使用纯 TypeScript 编写，不依赖任何宿主 API 或 Node 内置模块，可直接打包进 Zotero 的 Firefox 特权环境独立运行。

- **按需增量重扫**：由于 Obsidian 修改磁盘上的 Raw 或 Canvas 文件时 Zotero 不会收到文件系统推送，Zotero 在打开、切回或手动刷新 Uniconnection 时增量检查附件变更（未改动的文件跳过重读，读取失败时保留旧结果），内存索引随时可清空重建。
- **Vault 提及快照推送（`POST /vault-mentions`）**：为了让 Zotero 也能在论文的 Citations 中展示来自 Obsidian 笔记的引用，插件在检测到 Vault 内指向论文的链接变化后，按 `vaultID` 将当前 Vault 的提及快照整份推送给 add-on，保存在 `<dataDir>/unizero/vault-mentions.json`。每次推送原子替换对应 `vaultID` 的记录（空快照即清除该 Vault 条目；格式非法或超出体积上限时整批拒绝，且内容未变前不重复重试）。该文件仅作为 add-on 的派生缓存，不触碰 Zotero 条目；其中携带的笔记相对路径仅作展示和回跳提示，从 Zotero 经 `file=` 跳回 Obsidian 时仍由插件核对目标 `vaultID`。

### 3.3 单端写入边界

所有对既有笔记与 Canvas 内容的编辑统一收敛在 Obsidian 侧执行，避免跨进程并发覆写。Zotero add-on 侧允许执行的本地文件写操作严格限定在以下四处：

1. 用户显式点击 `+ Canvas`（或 `POST /canvas`）时，为尚无 Canvas 的论文创建空 `unizero:canvas` 附件；
2. 用户显式触发 **Convert** 时，生成首次 `unizero:raw` 或更新 `unizero:raw-backup`；
3. 保存 Zotero 自身独有的项目画布文件（`<dataDir>/unizero/project-canvases/*.json`，Obsidian 不读写该目录）；
4. 在阅读器中将选中的高亮写入暂存队列 `canvas-staging.json`，交由 Obsidian 插件拉取并写入论文 Canvas（见 §8）。

---

## 4. 界面与宿主边界

双端界面按照各自宿主的使用重心分工：Zotero 侧聚焦于跨文献的宏观脉络梳理（项目画布与轻量条目摘要），Obsidian 侧聚焦于单篇精读、正文写作与细粒度双向链接检视。所有视图组件只订阅并渲染本地索引与缓存状态，不自行发起文件扫描、网络抓取或缓存策略判断。

### 4.1 Zotero Uniconnection 标签页

Zotero 工具栏打开的 Uniconnection 标签页现在只承载**项目画布（§4.3）**这一种视图，论文详情内嵌在画布右侧抽屉中打开并支持抽屉内后退（Back），不再为每篇论文单独开新标签页。早期的按最近活动排序的 Overview 双栏视图、旧版条目侧栏及独立 `UniConnection full` 窗口均已退役：文献库规模增大后全局活动流缺乏筛选价值，整理文献关系的实际工作已收归项目画布完成（旧会话遗留的 `mode: "overview"` 状态自动按画布模式恢复）。

除独立标签页外，Zotero 文库列表与阅读器侧栏的条目面板注册了轻量的 **UniZero** 分区（`paperSection.ts`），复用同一套论文链接索引与 Vault 提及快照，展示当前论文的 Raw / Canvas 快捷操作及相关链接；在菜单或面板中点击 **Open in Uniconnection** 会切换到项目画布并在抽屉中展示该论文（若已在画布上则同时选中对应节点，不在画布上也可直接浏览并按需点击加入）。

- **不在抽屉重复堆叠书目面板**：画布抽屉专注于展示手写链接关系（Key / References / Citations），不再内嵌完整的 provider Bibliography 折叠区（留给 Obsidian Item pane）；抽屉标题栏仅保留显式的 **Fetch References** 按钮，用于按需抓取当前论文的参考文献以供画布虚线和 Related 列表使用。
- **跨应用跳转只传身份**：从 Zotero 点击打开论文 Raw、Canvas 或关联的 Vault 笔记时，统一调用 `obsidian://unizero` 并只携带条目身份或 Vault 标识，由 Obsidian 插件经桥接解析实际文件路径并定位到目标行或 Canvas 卡片。
- **持久化名称兼容**：标签页类型 `unizeroHome`、相关偏好键以及 feature ID `literature.relations` 属于对外稳定状态（[AGENTS.md](../AGENTS.md#stable-state)），保持命名不变。

### 4.2 Obsidian 面板

Obsidian 提供三个互补面板，数据每次均从共享链接索引与桥接缓存实时派生，不在面板层另存副本：

- **Item pane（论文详情面板）**：展示当前论文元数据及四个页签——**Key**（本论文 Raw/Canvas 指向自身的摘抄）、**References** 与 **Citations**（手写出链与入链，各按 §1.3 分为 `Papers` 与 `Notes` 两组，展示证据单元原文及行内 PDF 页码跳转），以及 **Bibliography**（只读展示本地缓存的 provider References、Citations 与文献耦合 Relation，仅在用户显式点击抓取时请求数据源）。`-@` 写入的 `nocite` 链接不出现在任何页签中。
- **UniZero Backlinks（反向链接面板）**：跟随最后激活的 Vault 笔记（点击侧栏或设置界面不会清空当前目标；若当前激活的是 Zotero 附件，则自动切换为展示所属论文的入链）。面板将指向该笔记的 `unizero://` 入链与 Obsidian 原生已解析入链（wikilink、嵌入、Markdown 链接、frontmatter 属性链接）同屏展示，但不解析 Zotero 附件内部的 wikilink。若当前 Vault 笔记尚未设置 UID，面板会提示原因并仅隐藏 UniZero 入链部分，避免让用户误以为没有任何笔记引用它。
- **UniZero Outgoing links（出链与未链接提及面板）**：作为 Backlinks 的正向对应面板跟随同一文档（源笔记自身无需具备 UID），用于替代 Obsidian 自带出链面板。它将当前文档的 UniZero 出链与原生出链按目标合并进 **Papers**、**Notes**、**Unresolved** 三组（打开 Zotero 附件时仅列其 UniZero 出链）；若目标 UID 缺失、存在冲突或属于其他逻辑 Vault，则归入 Unresolved 并注明具体原因，不替用户猜测候选。底部的 **Unlinked mentions** 默认折叠，仅在用户展开时才拿其他笔记的标题与别名匹配当前正文；同名笔记各自成组，用户显式点击 **Link** 后才写入链接并在必要时为目标笔记分配 UID。

### 4.3 Zotero 项目画布

项目画布是用户围绕某个研究主题手工排布相关论文的想法板，采用“左栏论文列表（`Related` | `All`）、中间自由画布、右侧论文抽屉”三栏结构。用户通过左栏浏览和筛选候选文献，把值得跟进的论文逐篇摆放到画布上，借助空间位置与颜色标记组织阅读脉络。

- **独立的用户作品（非派生态）**：每张项目画布独立存储为 `<dataDir>/unizero/project-canvases/<id>.json`。节点持久化可移植的文库作用域标识与 `itemKey`（不绑定本机局部 `libraryID`）；遇到未知字段或无法解析的文件时原样保留不覆盖，删除画布须经确认。
- **成员与位置完全由用户掌控**：不启用力导向图或任何自动重排算法——随着论文与引用边增多，自动布局不仅会把画面挤满，还会打乱用户苦心经营的空间分区。向画布拖入论文或点击 `+` 时只添加当前这一篇（置于拖放坐标或当前选中节点旁边的空位，无选中时置于视口中央），不会自动拉入关联对端或生成幽灵节点。
- **按聚焦节点按需绘制连线**：画布默认不渲染全局连线网；指针悬停节点时临时预览其连线（同时联动展开右侧抽屉中涉及对端论文的段落），点击节点后锁定选中。连线只绘制聚焦节点与画布上已有其他节点之间的关系，箭头统一从引用方指向被引方：**实线**代表 Raw / Canvas 中的 `@` 手写链接，**虚线**代表缓存 `References` 中的库内引用（若同一对论文之间已有手写实线，则不再重复叠画虚线）。
- **画布私有的节点颜色标记**：用户可在抽屉标题行或节点右键菜单中为节点设置调色板颜色（保存在该画布 JSON 节点的 `color` 字段中，未着色节点显示为灰色空心圆以示未读；左栏已上画布的条目同步显示同色圆点）。颜色含义完全由用户自定义（如已精读、核心基线、待查等），既不写回 Zotero 条目属性，也不用颜色编码不同关系类型。
- **左栏 `Related | All` 与界面偏好**：选中节点时左栏自动切至 `Related`，取消选中时回到 `All`（两个页签各自独立保留搜索框过滤词）。为防止核心候选淹没在几百篇库存文献里，`Related` 只列出**尚未摆上当前画布**的相关论文，按 `@` 手写关联（实线左边框）、`References`、`Cited by`（后两组虚线左边框）分组折叠，每篇论文只归入首个命中的分组，并在列表末尾提示已在画布上的相关论文数量。右侧抽屉支持拖拽左缘调整宽度（双击恢复默认宽度），宽度保存在用户偏好 `uniconnection.drawerWidth` 中并保留画布最小可视宽度。整个画布渲染只读本地状态，仅在显式点击 **Fetch References** 时请求外部数据源。

---

## 5. 书目反向索引与文献耦合

手写链接（§1–§3）反映的是用户已经读过并记下笔记的显式关联；但在探索新课题或刚导入一批论文时，用户往往还没来得及写笔记，就需要知道“库里哪些论文引用了这篇文献”或“库里哪些论文和它引用了同一批基础文献”。这正是内存反向索引 `UniConnection`（`src/modules/uniConnection.ts`）负责的第二套关系层，它同时支撑 Obsidian Bibliography 页签中的 `Relation`（文献耦合）、桥接 `GET /relations`、MCP 查询以及项目画布的虚线引用和 `Related` 推荐。

当用户为某篇论文抓取过在线书目关系后，Zotero 会将该论文的参考文献列表缓存在本地 `References-Resolved-v4` 分片中。`UniConnection` 在启动时直接扫描这些本地分片与 `unizero:excerpts` 子笔记，在内存中建立从被引文献指回库内施引论文的反向映射，并在运行期监听条目与缓存变化做增量更新。

- **建在 References 而非 Citations 之上**：一篇论文的参考文献（References）数量固定且已在本地按条目缓存；而外部施引文献（Citations）随时间无界增长，不适合全量拉取建图。索引在内存中记录分片内的全部引用边，查询时再按目标 `libraryID` 过滤出当前文库已收录的论文（同库内的引用摘句即使缺少 provider 引用边也计入 `relationsOf`）。
- **只用稳定学术标识符建边**：引用边键（`edgeIdentity`）只采信 `doi:`、`arxiv:`、`s2:` 三类持久标识符；缺少稳定标识符的参考文献行直接跳过，不退回用论文标题拼接键值，防止因同名异文、缩写或预印本改名造成错误合并。
- **纯内存派生与读写一致性**：索引内部只存储带文库作用域的条目键、边键和摘句快照，不冗余保存标题、作者等 Zotero 展示字段（由视图层在查询时实时补齐），也不把反向边写回缓存分片或 Paper catalog。冷启动批量建索引时直接读取磁盘分片以绕过小容量常驻缓存 LRU；运行期条目身份改动通过 `retract` + `ingest` 原子更新，刷新某篇论文的 References 时必须等待分片写盘与 `ingestItem` 全部完成后才向调用方返回。

---

## 6. 引用摘句

早期版本的 UniZero 支持将施引论文 A 中提及被引论文 B 的原句摘录保存在 A 下方带 `unizero:excerpts` 标签的 Zotero 子笔记里。随着论文精读与跨文献摘录全面转向 Raw 与 Canvas（§1、§8），Zotero 侧原有的摘句界面已移除，目前代码中写入摘句笔记的函数暂无界面调用入口；但系统完整保留了既有子笔记的读取、内存索引纳入以及桥接 `GET /relations` 返回值中的 `excerpts` 字段，确保历史笔记数据不丢失且可供后续只读展示使用。

- **单子笔记归属与容错存储**：每篇施引论文至多持有一条带 `unizero:excerpts` 标签的子笔记（按标签判定所有权，被引论文一侧只读聚合）。笔记内按 `<h2>` 标题中的 `zotero://select` 链接区分被引目标小节（仅认同一文库内的条目链接，忽略跨库链接），单条摘句以 PDF 批注的 `annotationKey` 为唯一身份，同时在笔记正文中保存原文文本与页码，即使原 PDF 批注日后被删除仍能正常展示。
- **宽松解析与隔离统计**：解析器对用户手写的不符合固定结构的段落原样保留、定点跳过；历史摘句不会自动迁移进 Canvas，也不混入 §1 的手写文档链接计数。

---

## 7. `@` 在线搜索与入库

在 Obsidian 写作或记笔记时，用户经常会引用一篇手头尚未收入 Zotero 的外部论文。为了不打断写作流，系统将在线检索与入库做成显式两步链路，计算与网络请求全部交由 Zotero add-on 执行，Obsidian 插件只通过桥接调用：

1. 用户在编辑器输入 `@关键词` 时，补全列表始终优先展示本地文库匹配结果；只有用户主动选中列表底部的 **Search online…** 或 **Look up DOI / arXiv…** 时，插件才调用桥接 `GET /discover` 发起在线检索，并在同一补全弹窗内原位替换为检索结果。
2. 用户选中某条外部候选后，弹出入库确认框选择目标文库与分类（在论文 Raw / Canvas 中编辑时默认优先选中当前论文所在的文库与分类；取消确认则直接退出，不在文档中留下半截文本）。确认后插件调用 `POST /items`，由 add-on 拉取权威元数据入库并返回最终的 `libraryID + itemKey`，插件随即在原光标处插入标准 `unizero://paper/…` 链接。

- **区分上游故障与无结果（`GET /discover`）**：接口只读，支持按 DOI / arXiv 精确查询或检索 Semantic Scholar / OpenAlex；当所有上游数据源均请求失败时返回 `502`，与“正常检索但无匹配文献（返回空数组）”严格区分，避免将网络异常误导为查无此文。
- **服务端重解析与保守查重（`POST /items`）**：桥接只接收外部标识符（`doi`、`arxiv`、`semanticScholarPaperId`）和目标位置，不采信前端传入的标题或作者字段，统一由 add-on 重新向数据源解析权威元数据；若解析失败则直接报错，不创建空壳占位条目。同一文库内的入库请求串行执行查重：优先比对持久标识符；若仅靠标题命中已有条目，则必须年份一致且双方不存在冲突的标识符才复用已有条目（返回 `200`），否则新建条目（返回 `201`）。当目标文库只读或不可写时直接返回 `403`，不会静默回退写入个人文库。

---

## 8. 高亮暂存到 Canvas

在 Zotero 阅读器中精读论文 X 时，读者常会划出一段包含文献引用的高亮，希望把它归集到 X 自己的 Canvas 笔记中代表被引论文 A 的卡片上。由于 Zotero 不能直接修改可能正在 Obsidian 中打开的 `.canvas` 文件（§3.3），系统通过持久化暂存队列在两端之间完成无感交接：

1. **阅读器内选择目标**：用户在 Zotero 阅读器中右键一条或多条高亮，点击 `Link to…`，在展开的自绘菜单中直接点选从高亮正文识别出的被引论文 A（或点 `Another paper…` 搜索其他库内论文 / 选择论文 X 自身记为 Key）。
2. **Zotero 侧入队落盘**：add-on 将源论文 X、目标论文 A、批注 `annotationKey`、高亮文本、批注评论、物理页码及 `zotero://open-pdf/…` 链接写入 `<dataDir>/unizero/canvas-staging.json`。若 X 此时还没有 Canvas，这一显式用户动作会先通过 `+ Canvas` 为 X 创建空的 `unizero:canvas` 附件；队列已满或不可读时在创建 Canvas 之前就拒绝，不留下多余附件。
3. **Obsidian 侧拉取写入并确认**：插件在后台轮询 `GET /canvas-staging`，通过 `/artifacts` 找到 X 的 Canvas，在准备区（**Linked papers** Group）定位或创建代表 A 的卡片并追加高亮，保存成功后调用 `POST /canvas-staging/ack` 通知 add-on 删除已处理的队列项。队列为空时轮询间隔逐步放宽（4 秒至 30 秒），Obsidian 窗口重新获得焦点时立即拉取一次。全程既不占用系统剪贴板（不冲掉用户复制的内容），也不调用 `obsidian://` 抢走阅读器焦点，与剪贴板捕获模式（`Add to the map`）和编辑器 `@` 链接互不干扰。

具体环节的关键取舍如下：

- **暂存队列按用户数据持久化**：不同于可随时丢弃重建的索引缓存，暂存请求在被 Obsidian 写入 Canvas 之前别处没有任何副本，记录的是用户的明确归档选择。因此 `canvas-staging.json` 跨 Zotero 重启持久保留，仅凭插件的 `ack` 移除。同一 `(X, A, annotationKey)` 再次暂存时原地覆盖更新；当积压未消费请求达到上限（1000 条）时拒绝新请求并提示，不丢弃尚未写入的旧请求。队列文件无法读取时，先将其改名为 `canvas-staging.json.unreadable-<时间>` 保留再继续；连改名也失败则本次运行拒绝暂存，绝不覆盖原文件。
- **按需构建引文表与保守匹配**：为保证阅读器日常右键响应零开销，右键菜单只挂一个 `Link to…` 入口，不做任何预查询；点击 `Link to…` 后才在内存里为论文 X 建立引文候选表——读取 X 本地缓存的 `References` 分片，提取分片与高亮文本中出现的作者姓氏对文库做一次按姓氏检索（不扫全库、不请求在线数据源；当 `UniConnection` 通知所属文库有条目或缓存变动时将该表标脏，下次点击再重读；表未过期时只为新出现的姓氏补充检索）。每条高亮单独识别引文，不会把上一条末尾与下一条开头拼成一条引文。正文引文识别仅针对作者–年份格式（如 `Cohen and Lou (2012)`、`(Bali et al., 2021)`，不猜 `[12]` 数字标号；部分 PDF 文字层把括号存成 `~`、`!`，如 `Barberis et al. ~1998!`，含年份的 `~…!` 按括号识别），综合核对年份、作者人数与姓氏：无歧义命中直接列出（多篇均无歧义时提供一键关联全部），存在多篇同名同年候选时全部列出供用户判断且不提供一键全选；缓存 References 中存在但尚未入库的文献显示为外部网页打开项（DOI 优先，不自动入库）；菜单外层排除 X 自身（归入自身 Key 的入口放在 `Another paper…` 选择器中）。
- **按打开状态分流安全写回**：插件始终写入源论文 X 自己的 `unizero:canvas`，而非当前偶然激活的其他 Canvas。若 X 的 Canvas 正打开在某个标签页中，插件经 Obsidian Canvas 运行时接口修改节点，完整保留用户的撤销栈与自动保存机制；若未打开，则直接读取并更新磁盘 JSON（原样保留未知字段）。一旦检测到 Canvas 正在加载、读写期间文件发生并发修改，当轮立即放弃留待下一轮重试；若附件尚未同步到本机、打开中的 Canvas 不支持写入或写入出错，则将该论文暂缓 60 秒，期间轮询以 `skip` 参数请 add-on 跳过它的请求，避免积压在队首挡住其他论文的高亮（命令 “Take highlights linked in Zotero now” 会立即重试被暂缓的论文）。
- **按首行链接认卡片、同段落聚合为单条提及**：目标卡片 Card A 通过 `@unizero/links` 解析卡片第一行是否为指向论文 A 的计入链接（排除 `nocite`）来识别身份，不依赖标题文字匹配；若有多张指向 A 的卡片，优先选用准备区 Group 内的卡片，否则取阅读顺序第一张（即便用户已将 Card A 拖出准备区整理到别处，后续高亮仍会准确追加到这张卡片上）。若卡片已有相同 `annotationKey` 的 PDF 链接则跳过写入并直接 `ack`。新增高亮紧接在首行链接所在段落末尾换行追加（段内不留空行，并对评论里可能开启新 Markdown 块的行首符号做反斜杠转义），使整张卡片按照 §2 规则自然成为**一条携带多个 PDF 页码锚点的 `X → A` 提及**；若用户已在首段下方手动插入了列表等其他块结构，则改为在卡片末尾另起新段落追加，不强行破坏用户排版。
- **准备区布局只增不减**：准备区优先定位含论文卡片最多的既有 Group（含 Card X 者优先，其次标签为 `"Linked papers"` 的 Group），均没有时在画布现有内容最右侧新建 `"Linked papers"` Group。新卡片在 Group 内纵向排列（Card X 置顶，其余追加在底部）；当追加内容使卡片变高或插入新卡片时，仅将同一容器下方且横向范围重叠的节点向下推开并同步拉高 Group，拉高后再推开 Group 正下方的外部节点（以免因位置重叠把外部卡片误吞进 Group），绝不缩小已有卡片或重排用户在别处布置好的节点。

---

## 9. 系统边界与宿主兼容备忘

### 9.1 全局边界与明确不做的功能

- **无静默副作用**：渲染视图、扫描链接索引和打开面板的全过程均为只读操作——不修改笔记 frontmatter，不主动访问外部学术数据源，也不唤醒或调用本地转换运行时（链接与文献关系模块完全不触碰运行时 `/api/v1` 接口）。
- **派生层单向可重建**：Obsidian 的 `link-index-v1.json`、Zotero 的 `vault-mentions.json`、论文链接内存索引与 `UniConnection` 反向索引均属于可随时删除重建的派生层，不反向回写 Zotero 条目字段、References 缓存分片、子笔记或 Paper catalog。
- **明确不纳入的范围**：不把 Zotero `storage/` 目录直接挂载成 Obsidian Vault；不向 Obsidian 原生反链或全局关系图注入自定义协议节点；不扫描 PDF 内部超链接与 Zotero 富文本子笔记中的普通链接；不支持 `![](unizero://…)` 块嵌入与悬停预览；不为 Vault Canvas 内部单张卡片定义独立的持久 URI。

### 9.2 宿主内部接口与兼容备忘

以下几处实现受限于 Obsidian 或 Zotero 的底层宿主机制，升级宿主版本或调整相关入口代码时须重点复查：

- **Obsidian 编辑器内部钩子（基于 Obsidian 1.15 源码核对）**：Live Preview 模式下点击 `unizero://` 链接需在 `onEditorClick` 中精确判定并截断默认事件传递，否则 Obsidian 会将该未知协议交由操作系统处理；链式目标补全（选定论文后无缝衔接 `#` 标题或 `^` 块 ID 列表，以及选中在线搜索后原位刷新候选列表）调用了未公开的 `editorSuggest` 内部接口，当内部接口不可用时自动退回需用户继续输入字符后才触发弹窗。
- **Zotero 标签页类型命名与会话恢复**：Uniconnection 注册的标签页类型 `unizeroHome` 不能包含连字符 `-`（Zotero 内部按 `-` 切分标签页类型字符串）；同时每个主窗口需成对包装与还原 `Zotero_Tabs.getState`，防止 Zotero 在重启恢复会话时因加载早于插件注册而报错（详见 [ARCHITECTURE.md](ARCHITECTURE.md#host-surface-uniconnection)）。
- **Zotero 阅读器菜单绘制与异步开窗**：Zotero 11 阅读器的批注右键菜单由内部 HTML 自行渲染，插件传入的原生嵌套 `groups` 子菜单无法正常展开，因此 `readerLinkMenu.ts` 仅在原生菜单中放置单条 `Link to…`，点击后在同位置弹出 add-on 自绘菜单；此外，从菜单回调中打开论文选择器窗口必须推迟到下一个异步微任务/宏任务执行——在菜单命令栈帧内同步打开窗口曾直接触发 Zotero 崩溃。
