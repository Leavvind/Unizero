# Uniconnection — 论文关系、书目索引与引用摘句

> 中文设计约束文档：只记规则及其理由；交互细节、数值与字段以代码为准。

两套纯内存派生层：

1. **笔记链接关系**（§1–§4）：论文 Raw / Canvas 中的 `unizero://` 链接 → 论文间提及。
2. **书目反向索引**（§5–§6）：provider References 分片与 `unizero:excerpts` 子笔记 → 库内反向引用与文献耦合。

§7 为 `@` 在线搜索与入库。链接语法见 [UNIZERO_LINKS_DESIGN.md](UNIZERO_LINKS_DESIGN.md)，架构见 [ARCHITECTURE.md](ARCHITECTURE.md)，未完成项见 [ROADMAP.md](ROADMAP.md)。

## 代码落点

| 部分 | 落点 |
| --- | --- |
| 链接角色、证据单元（§1–§2） | `packages/links` |
| 链接索引、Vault 提及（§3） | add-on `src/modules/paperLinkIndex.ts`、`vaultMentionIndex.ts`；插件 `src/vaultMentionSync.ts` |
| Zotero 界面（§4.1、§4.3） | add-on `src/ui/unizeroHome*.ts`、`paperSection*.ts`、`projectCanvas.ts`，`src/projects/projectCanvas*.ts` |
| Obsidian Paper pane（§4.2） | 插件 `src/paperRelations.ts`、`src/detailView.ts` |
| 书目反向索引（§5） | add-on `src/modules/uniConnection.ts` |
| 引用摘句（§6） | add-on `src/zotero/excerptNote*.ts` |
| `@` 在线搜索与入库（§7） | add-on `src/modules/paperDiscovery.ts`、`src/zotero/paperImport.ts`；插件 `src/onlineImport.ts` |

## 1. 链接角色模型

- `@` 写普通链接，计入关系；`-@` 写带 title `"nocite"` 的链接，可打开但**不进任何索引**。标记放在 title 而非 URI，旧插件与 MCP 才仍能解析。
- **论文笔记只认 `unizero:raw` / `unizero:canvas` 附件**，按所属条目归属；指向论文 PDF / 附件的链接按论文聚合。
- 分组：论文 Raw / Canvas → 另一论文为 **Papers**（双端都显示）；其余来源或目标为 **Notes**（只在 Obsidian 显示，例外是“Vault 笔记 → 论文”作为该论文的 Citations 进入 Zotero，见 §3）。

## 2. 证据单元与 PDF 锚点

- 单元 = 一个段落、列表项、标题块、表格行，或 Canvas 中的一张卡片 / 标签。**同一单元内多次链接同一论文只算一条提及**（三端同一规则）。
- 同一单元中的 `zotero://open-pdf/…` 是这条提及的 PDF 锚点，**不跨单元配对**；打开前严格解析，只打开对应文库的 PDF。
- 纯派生、不回写：改写段落即改写关系，不自动补链接或修复锚点。

## 3. 共享解析与双端索引

- **`packages/links` 独立于宿主**（无宿主 API、无 Node 内置）：Zotero 的 Uniconnection 不能依赖 Obsidian 运行。
- **Zotero 侧链接索引**在打开、切回、刷新标签页时重扫（Obsidian 改文件时 Zotero 收不到通知）；未变文件不重读，读失败保留上次结果并计数，可删除重建。
- **Obsidian 侧索引**需开启 **Index Zotero documents**；未开启显示“未索引”而非 `0`。
- **Vault 提及由插件推送**（`POST /vault-mentions`），因为 Zotero 读不到 Vault：按 `vaultID` 整份替换，空快照即删除；超限或格式错误整份拒绝，被拒快照内容不变前不重发。存储是派生缓存，不碰 Zotero 条目；路径只作标签，回 Obsidian 用 `file=` 并由插件核对 Vault。
- **写入只在 Obsidian**：两边同时写同一 Canvas 会互相覆盖。Zotero 侧写操作只有 `+ Canvas` 与 **Convert**；项目画布只写自己的文件。

## 4. 界面与宿主边界

### 4.1 Zotero Uniconnection 标签页

- tab 类型 `unizeroHome`、偏好键与 feature ID `literature.relations` 不改名（[Stable state](../AGENTS.md#stable-state)）；tab 类型不能含 `-`。会话恢复见 [ARCHITECTURE.md](ARCHITECTURE.md#host-surface-uniconnection)。
- **标签页只有项目画布一个视图**（§4.3）。按活动排序的 Overview 两栏已删除：库一大就用不上，读论文的工作在画布上做。移到其他窗口的标签带着文库范围、当前画布和抽屉中的论文；旧版本写下的 `mode: "overview"` 一律按画布打开。
- **论文页只在画布的抽屉里**，并在抽屉内导航（Back），不为每篇论文开新标签。条目菜单与条目面板的 “Open in Uniconnection” 打开画布并在抽屉中显示该论文：在画布上就选中它的节点，不在也照样显示（标题行可把它加入画布）。
- **论文页不再有 Bibliography（providers）折叠区**：provider 的 References / Citations 与库内 Relation 列表留给 Obsidian Paper pane（§4.2）。标题行保留 **Fetch References**，因为画布虚线只来自缓存 References。
- 渲染只读本地状态（链接索引、Vault 快照、缓存）；只有显式点击 **Fetch References** 才请求数据源。
- 打开 Raw / Canvas 的 `obsidian://unizero` 只带 Zotero 标识，插件经桥接找文件。
- 旧的条目面板 UniConnection sidebar 与 `UniConnection full` 窗口已退役，不恢复。

### 4.2 Obsidian Paper pane

- References / Citations 每次从共享链接索引重算，不另存；Bibliography 同样只读缓存。

### 4.3 Zotero 项目画布

Uniconnection 唯一的视图，用户手动摆放论文的想法板：慢慢加入可能相关的论文、读它们、找灵感。左栏论文列表（Related | All 两个页签），中间画布，右侧抽屉显示论文页（References / Citations 默认折叠，指针移到另一节点时展开抽屉中关于它的段落）。

- **画布是用户作品，不是派生态**：每个画布一个 `<dataDir>/unizero/project-canvases/<id>.json`，节点存可移植文库范围 + `itemKey`（不存本机 `libraryID`）；读不懂的文件原样保留，删除须确认。
- **位置只由用户决定**：没有力导向或任何自动布局，拖入的论文落在放下的位置，`+` 放在选中节点旁（没有选中时放在视图中央）的空位。自动布局在论文和连线变多后会把图挤满，也打乱用户的摆放。
- **不自动加入任何节点**：拖入或 `+` 只加这一篇，不带入 Raw / Canvas 对端，也没有幽灵节点；相关论文由用户从 Related 页签挑选。
- **连线只为聚焦的节点画**：没有选中或悬停时画布上一条线都没有；悬停是临时预览，点击锁定选中。只画它与画布上其他节点的关系，箭头一律从引用方指向被引方：**实线 = Raw / Canvas 中的 `@` 链接，虚线 = 缓存 References 中的库内引用**（§5.2：引用读 `libraryReferences`，被引读 `relationsOf`，后者也算引用摘句子笔记）。同一对论文已有链接时不再画虚线。
- **节点颜色是各画布自己的标记**（已读、重要……含义由用户定）：调色板编号存进该画布 JSON 节点的可选 `color` 字段，旧文件照常解析，不写 Zotero 条目。没有颜色的节点画成灰色空心，表示未读。在抽屉标题行（PDF / Raw / Canvas 旁）和节点右键菜单中设置；左栏已上画布的行以同色圆点显示。颜色只用于这个标记，不用来区分关系。
- **左栏 Related | All**：选中节点自动切到 Related，取消选中回到 All；搜索只在当前页签内生效（各页签各自保留）。Related 只列**还不在画布上**的相关论文，以免淹没在几百篇里：`@`（`@→` / `@←`，实线左边框）、References（`→`）、Cited by（`←`）三组（后两组虚线左边框），可折叠、带计数，每篇只列在第一个适用的组，末行写出已在画布上的相关论文数。All 列出标签页文库 / 分类范围内的论文，相关的行带同样的小标记。排序：作者（默认）、标题、年份、添加时间、修改时间、链接最多（Raw / Canvas 对端数），缺该字段的排在最后。点一行在抽屉里打开它，点 `+` 把它加到选中节点旁。
- **抽屉宽度是用户偏好**：拖抽屉左缘调宽（双击恢复默认），存在偏好 `uniconnection.drawerWidth`，有上下限并给画布留出最小宽度。
- **渲染只读本地**；只有 **Fetch References**（画布右上角、Related 页签、论文页标题行）请求数据源。

## 5. 书目反向索引与文献耦合

`UniConnection` 服务 Bibliography 的 Relation、桥接 `GET /relations` 与 MCP，以及项目画布的虚线与 Related 列表（§4.3）。

### 5.1 关键约束

1. **纯派生、不抓取、不写回**：只读 References 分片与 `unizero:excerpts` 子笔记。
2. **哑边不当端点**：无 DOI / arXiv / S2 ID 的条目不拼标题 key，以免合并同名异文。
3. **索引建在全部边上，库内过滤在查询时**；索引不含 Zotero 显示字段。
4. **多库隔离**：键一律含 `libraryID`。
5. **身份变更走 `retract` + `ingest`**；缓存写入与 ingest 完成后才返回，单篇读缓存前先 `load`。

### 5.2 查询

- `relationsOf(P)` 库内谁引用 P；`coupledWith(P)` 与 P 共享参考文献最多的论文；`libraryReferences(A)` A 引用的库内论文；`excerptsFrom` / `excerptsAbout` 摘句。
- **建在 References 而非 Citations 上**：References 有界且已缓存，Citations 无界。

### 5.3 明确不做

- 反向边写回分片、拉全量 Citations 建图、跨库摘句、全库力导向图谱。

## 6. 引用摘句

Zotero 已无摘句界面，写入代码暂无调用方；已有摘句不迁移、不计入 §1，子笔记、索引与 bridge `excerpts` 字段保留。

- 每篇引用方至多一条 `unizero:excerpts` 子笔记（按标签认所有权），被引方只读。
- 节身份是 `<h2>` 中的 `zotero://select` 链接，句身份是 `annotationKey`（另存文本与页码以防批注删除）。
- 宽松解析、定点编辑：不认识的段落原样保留，不整篇重写。

## 7. `@` 在线搜索与入库

由 add-on 执行，Obsidian 只调桥接。

- **`GET /discover`** 只读，调用即视为显式请求；数据源全失败返回 502，与“没找到”区分。
- **`POST /items`** 只接受标识与目标位置，元数据由 add-on 重新解析；无法解析不建占位条目；查重命中返回现有条目（仅凭标题命中时，年份须一致且任一标识不得冲突）；目标库不可写时不回退到个人库。
- **Obsidian `@`** 本地结果优先，只有选中 **Search online** 才请求；入库须确认，取消不插入。

## 8. 全局不变量

- 渲染、索引、打开面板不写 frontmatter，不触发数据源请求、运行时启动或转换。
- 只接管严格解析通过的 `unizero://`，不引入第二套语法。
- 所有派生结果可删除重建，不写回分片、附件、子笔记或 Paper catalog。
