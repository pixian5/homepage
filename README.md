# 我的首页（Chrome / Firefox / Safari 新标签页扩展）

> 项目说明按当前源码维护。查看[经验库](经验/README.md)，或查看[文档索引](文档索引.md)中的 docs 逐篇介绍。

## 下一步待实现

在当前 Cent Browser（百分浏览器）扩展管理页重载指向 `D:\00code\homepage\dist\chrome` 的 28.0.8 扩展，再开新标签页检查 Gmail 图标与抓取日志；Firefox（火狐浏览器）和 macOS（苹果系统）Safari（苹果浏览器）须在对应环境单独验收。详见[下一步待实现](docs/20261223-0021-下一步待实现-GPT-6.md)。

## 当前开发进度

源码版本 28.0.8。全量测试 923 项中 919 项通过、4 项平台跳过；Biome 检查 223 个文件通过；Chrome for Testing（谷歌浏览器测试版）冒烟 32 项通过。真实扩展页实测 Gmail 图片 128×128、压缩缓存 3,195 字符并写入 URL 与站点键。当前 Cent Browser 的运行扩展此前记录为 28.0.7，重载后才会应用新修复。详见[当前开发进度](docs/20261223-0021-当前开发进度-GPT-6.md)和[Gmail 图标修复记录](docs/20261223-0021-Gmail图标缓存上限与空缓存恢复修复-GPT-6.md)。

- **28.0.8** 修复 Gmail 自动图标候选与缓存上限问题。详见[Gmail 图标缓存修复记录](docs/20261223-0021-Gmail图标缓存上限与空缓存恢复修复-GPT-6.md)。

- **28.0.7** 清除与 Gmail 卡片当前生成的字母头像完全一致的旧占位缓存，并恢复现有 favicon 候选加载链；保留其他字母状态、真实图标缓存及自动获取关闭时的行为。详见[Gmail 字母占位缓存修复](docs/20261222-2244-Gmail字母占位缓存修复-GPT-6.md)。

- **28.0.6** 移除 Gmail 已失效的收件箱路径图标，子路径失败缓存清理后立即重试可用候选，并覆盖 Chrome、Firefox、隐私开关和失败缓存场景。详见[Gmail 图标修复记录](docs/20261222-1310-Gmail图标子路径候选修复-GPT-6.md)。

- **28.0.5** 修复失败图标缓存过了退避期却不再进入定时重试的问题；重试成功后刷新首页，并增加过期缓存与有效退避期回归测试。详见[图标失败缓存自动重试修复](docs/20261221-0247-图标失败缓存自动重试修复-GPT-6.md)。

- **28.0.4** 左侧分组栏滚动条统一为右侧的圆角样式，条目与滚动条间距 12px，侧栏默认宽度 200px、与右侧内容间距 24px，收起状态保持 64px 图标栏。详见[调整记录](docs/20261220-2328-侧栏滚动条与间距调整-GPT-6.md)。

- **28.0.3** 修复远程图标加载失败后未回退头像，以及单一边长不足时未识别小图标的问题。详见[图标加载修复记录](docs/20261219-2125-图标加载失败回退修复-GPT-6.md)。

- **28.0.0** 修正浏览器端 `getSubTree` 故障注入包装器后，GitHub Actions 运行 `50125510915` 全绿。Chrome 与 Firefox 的进度写入/目标核验故障恢复、万条书签完整性、正反顺序 7 轮测量通过，16 份报告完整上传。详见[当前进度](docs/20261218-0215-当前开发进度-GPT-6.md)、[CI 验收记录](docs/20261218-0245-大目录CI验收记录-GPT-6.md)和[故障注入修正记录](docs/20261218-0215-目标核验故障注入形状适配-GPT-6.md)。

- **27.9.8** 增加大目录迁移进度写入失败与目标核验失败的浏览器恢复注入，万条保留测量增至七轮并按 Chrome/Firefox 互换对照顺序，报告记录范围与中位数。本地 902 项全量测试无失败，浏览器 CI 首轮在核验故障注入读取次数断言失败。详见[当前开发进度](docs/20261218-0141-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261218-0141-下一步待实现-GPT-6.md)及[详细记录](docs/20261218-0141-大目录迁移故障注入与七轮测量-GPT-6.md)。

- **27.9.7** 修复网页备份清理使用仅键游标删除时触发 `InvalidStateError` 的问题，新增真实浏览器快照保留/过期删除验证，并修复网页存储测试异步断言失败无法及时上报的问题。CI 运行 50105995663 全绿；万条保留书签场景下，Chrome 和 Firefox 的千条迁移、创建中断恢复及删除中断恢复通过。Safari 原生验收按要求暂缓。详见[当前开发进度](docs/20261218-0105-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261218-0105-下一步待实现-GPT-6.md)、[CI 测量记录](docs/20261218-0105-CI全绿与大目录书签迁移测量-GPT-6.md)和[修复记录](docs/20261218-0031-网页备份清理与恢复测试修复-GPT-6.md)。

- **27.9.6** 修复保留书签夹具在浏览器启动阶段丢失目录的问题：预置前等待书签树稳定、根目录回读确认、单条创建重试。本机 Firefox（火狐浏览器）万条保留场景首次完整通过（202 秒），Chrome（谷歌浏览器）同场景 29.1 秒；持续集成运行 49605406096 全部通过，云端 16 份报告齐全，火狐万条保留移回 2,175→2,052 毫秒、读后检查 287→132 毫秒。详见[当前开发进度](docs/20261216-0136-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261216-0136-下一步待实现-GPT-6.md)和[启动竞态修复记录](docs/20261216-0136-书签夹具启动竞态修复-GPT-6.md)。

- **27.9.5** 扩充书签迁移对照：400 条场景互换运行顺序，并核对 10,000 条无关书签在往返与恢复后保持不变。新版在该大库场景读后检查从 182 至 240 毫秒降至 2 至 3 毫秒；小库提速不稳定。详见[当前开发进度](docs/20261215-2331-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261215-2331-下一步待实现-GPT-6.md)和[分阶段复测记录](docs/20261215-2331-书签迁移性能分阶段复测-GPT-6.md)。

- **27.9.4** 千条书签移回只注册一次删除监听，仍核对 1,001 份回执。补齐删除响应丢失后的中断恢复和侧栏刷新测试。本机两种运行顺序下千条总耗时分别下降 13.1% 和 7.8%，400 条耗时有波动。详见[当前开发进度](docs/20261215-1730-当前开发进度-GPT-6.md)和[书签移回监听复用与中断恢复](docs/20261215-1730-书签移回监听复用与中断恢复-GPT-6.md)。

- **27.9.3** 修复大字号按钮溢出和测试浏览器退出超时。云端同机对照中，千条移回总耗时中位数在谷歌浏览器降低 18.0%，在火狐开发者版降低 20.1%。893 项自动测试通过，三端扩展包 278 个文件已核对。详见[当前开发进度](docs/20261215-1507-当前开发进度-GPT-6.md)和[大字号按钮及测试浏览器退出修复](docs/20261215-1507-大字号按钮及测试浏览器退出修复-GPT-6.md)。

- **27.9.2** 移回含 1,000 个网址的目录时，逐项读取从 2,002 次降至 1,002 次。保留副本时显示本次移动剩余的临时标记数量。修正窄窗口工具栏换行。本机谷歌测试浏览器通过 31 项检查。详见[当前开发进度](docs/20261215-1429-当前开发进度-GPT-6.md)和[书签移回对照与保留副本提示](docs/20261215-1429-书签移回对照与保留副本提示-GPT-6.md)。

- **27.9.1** 移出千条书签的存储写入从 2,006 次降至 1,038 次，减少 48.3%。同级网址每批最多 32 条，无法确认创建结果时保留来源。远端 890 项测试通过，三个扩展包共 278 个文件已核对。详见[当前开发进度](docs/20261215-1334-当前开发进度-GPT-6.md)和[书签移动批次恢复与计时](docs/20261215-1334-书签移动批次恢复与计时-GPT-6.md)。

- **27.9.0** 三项持续集成任务通过，876 项自动测试全部通过。万条书签保留 30 份备份并重开恢复，离线跨区往返、全部首页关闭后补发以及千条目录中断恢复均通过。三个扩展包共 278 个文件已核对。苹果系统原生验收按要求跳过。详见[当前开发进度](docs/20261215-1227-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261215-1227-下一步待实现-GPT-6.md)和[区分移动后的有效书签与删除记录](docs/20261215-1227-区分移动后的有效书签与删除记录-GPT-6.md)。

- **27.8.9** 布局验收前关闭拖动子页，等存储稳定后向根目录写入 30 张卡片，逐个窗口宽度检查完整数量。 详见[当前开发进度](docs/20261215-1218-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261215-1218-下一步待实现-GPT-6.md)和[隔离双页拖动与布局测试](docs/20261215-1218-隔离双页拖动与布局测试-GPT-6.md)。

- **27.8.8** 根据持续集成颜色诊断，原生书签静态配色检查在测量期间关闭卡片过渡，完成后恢复原样式，避免 Firefox Developer Edition（火狐开发者版）无头绘制停在浅色背景过渡起点。Chrome（谷歌浏览器）159 与 Firefox（火狐浏览器）115 的导航冒烟已通过，开发者版和后续同步门禁待复验。macOS（苹果系统）原生验收按要求跳过。详见[当前开发进度](docs/20261215-1140-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261215-1140-下一步待实现-GPT-6.md)和[修复记录](docs/20261215-1140-Firefox主题静态配色验收修复-GPT-6.md)。

- **27.8.7** Chrome 159 与 Firefox 115 已通过嵌套目录、搜索、双向拖动和重载恢复。Firefox Developer Edition 在原生书签 dark 主题对比度等待阶段失败，新增失败时颜色、透明度、对比度和过渡属性诊断。Windows 构建、Biome、871 项测试及发行包检查通过，开发者版复验待新 CI。macOS 原生验收按要求跳过。详见[当前开发进度](docs/20261215-1101-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261215-1101-下一步待实现-GPT-6.md)和[诊断记录](docs/20261215-1101-Firefox开发版主题对比度失败诊断-GPT-6.md)。

- **27.8.6** Chrome 159 日志确认，夹具写入后被更晚的旧数据覆盖：读回时间戳比夹具新 20 毫秒，父子节点消失。浏览器冒烟现先等待前序保存队列稳定 400 毫秒，再写入夹具；修正待持续集成复验。Firefox 115、Windows 构建、Biome、871 项测试及扩展包门禁已通过。macOS 原生验收按要求跳过。详见[当前开发进度](docs/20261215-1029-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261215-1029-下一步待实现-GPT-6.md)和[修复记录](docs/20261215-1029-Chrome冒烟夹具被旧保存覆盖修复-GPT-6.md)。

- **27.8.5** Firefox 115 嵌套目录重载恢复通过；Chrome 读回诊断发现夹具被较晚写入的旧数据覆盖。27.8.6 在注入夹具前等待前序保存稳定。详见[诊断记录](docs/20261215-1003-Chrome冒烟夹具存储读回诊断-GPT-6.md)。

- **27.8.4** 加强嵌套目录浏览器冒烟的跨页面同步等待，先确认夹具结构已写入、原冒烟页面已显示夹具，再打开隔离页面；重载前等待所选嵌套目录写入存储。CI 49443000205 的 Windows 构建与 Firefox 115 冒烟通过，Chrome 在夹具数据读回断言失败，继续由 27.8.5 定位。详见[修复记录](docs/20261215-0935-嵌套目录冒烟跨页竞态诊断修复-GPT-6.md)。

- **27.8.3** 修正浏览器冒烟在侧栏父目录尚未渲染时立即操作的竞态，并在展开与选中目录恢复失败时记录存储和页面状态。工作流 49437194627 仍在 Chrome 夹具可见和 Firefox 选中目录恢复阶段失败，27.8.4 增加跨页面夹具同步与持久化等待。详见[修复记录](docs/20261215-0806-Firefox侧栏恢复冒烟竞态诊断-GPT-6.md)。

- **27.8.2** 为冒烟测试异步判断加阶段期限，并限制失败诊断读取。工作流 49422382420 的 Chrome 与 Firefox 115 冒烟继续暴露侧栏 fixture（测试夹具）等待和状态恢复问题。详见[修复记录](docs/20261215-0736-Firefox冒烟异步等待超时修复-GPT-6.md)。

- **27.8.1** 为 Firefox 双页并发拖动基线等待补充标签状态、页面可见性、视口、子页渲染数量及目标卡片诊断。工作流 49412367768 卡在基线等待，后续由 27.8.2 的运行记录确认测试已越过该阶段，并停在拖拽保存结果等待。详见[诊断记录](docs/20261215-0711-Firefox并发拖拽超时诊断-GPT-6.md)。

- **27.8.0** 布局冒烟前恢复第一张测试 iframe 的 1000 像素宽度，保留并发拖拽阶段的并排绘制。Chrome 布局冒烟由后续工作流通过；Firefox Developer Edition 双页并发拖动基线仍超时，详见[27.8.1 诊断记录](docs/20261215-0711-Firefox并发拖拽超时诊断-GPT-6.md)和[布局宽度修复](docs/20261215-0636-Chrome布局冒烟宽度回归修复-GPT-6.md)。

- **27.7.9 Firefox 并发拖拽调整**：两个测试页并排显示，并发拖拽失败时记录页面和存储诊断。持续集成通过 Firefox 115 与 Windows 构建，但 Chrome 在“缩放后卡片渲染”处失败。详见[当前开发进度](docs/20261215-0614-当前开发进度-GPT-6.md)和[复测修复](docs/20261215-0636-Chrome布局冒烟宽度回归修复-GPT-6.md)。

- **27.7.8 Firefox 无头冒烟调整**：Firefox 115 最低版本与 Windows 构建通过；Firefox Developer Edition 越过标签激活阶段，但在双页拖拽保存阶段超时，后续 CI（持续集成）步骤跳过。详见[27.7.8 当前开发进度](docs/20261215-0543-当前开发进度-GPT-6.md)和[复测记录](docs/20261215-0614-Firefox双页拖拽冒烟超时修复-GPT-6.md)。

- **27.7.7** Firefox（火狐浏览器）并发冒烟前重新激活测试标签页，并根据扩展标签的 `active` 状态确认切换完成，避免依赖无头环境不稳定的可见状态。本机静态检查和默认全量测试通过，871 项中 867 项通过、4 项平台跳过。修复后的 Firefox 开发者版及后续同步、目录和发行包验收待持续集成确认，macOS（苹果系统）原生验收按要求跳过。详见[当前开发进度](docs/20261215-0504-当前开发进度-GPT-6.md)、[下一步待实现](docs/20261215-0504-下一步待实现-GPT-6.md)和[修复记录](docs/20261215-0504-Firefox无头冒烟标签激活状态修复-GPT-6.md)。

- **27.7.6 Firefox 激活状态验收尝试**：重新激活标签后等待 `document.visibilityState` 变为 `visible`，但 Firefox 163.0b4 无头环境仍在该条件超时。下一轮改为检查标签自身的 `active` 属性。详见[复测记录](docs/20261215-0446-Firefox无头冒烟测试页激活修复-GPT-6.md)。

- **27.7.5 Firefox 冒烟诊断尝试**：将并发测试 iframe 放进视口并增加子页诊断，但持续集成仍在 Firefox Developer Edition（火狐开发者版）163.0b4 的同一初始化阶段超时。修正记录见[当前开发进度](docs/20261215-0405-当前开发进度-GPT-6.md)和[诊断尝试](docs/20261215-0405-Firefox无头冒烟子页初始化超时修复-GPT-6.md)。

- **27.7.4** 增加两区全局查找、嵌套目录展开与位置记忆、触摸双向拖动和连续边缘滚动，优化网页独立备份与大目录移动待办。修复搜索落位、同级重排、批量撤销顺序及两区共同搜索时的空结果误提示。本机全量 871 项中 867 项通过、4 项平台跳过；真实扩展与发行包验收由持续集成完成。详见[当前开发进度](docs/20261215-0132-当前开发进度-GPT-6.md)、[实现记录](docs/20261215-0132-书签查找拖动与存储优化-GPT-6.md)和[共用搜索空状态修复](docs/20261215-0145-两区搜索空状态修复-GPT-6.md)。

- **27.7.3** 增加跨区移动最终核验、独立恢复文件和创建中断识别，修复跳过重试误报成功及失败待办影响普通收藏置顶。860 项持续集成测试全部通过，谷歌浏览器 24 项及两组火狐各 23 项回归通过，三端安装包 275 个文件已核验。详见[当前开发进度](docs/20261214-1837-当前开发进度-GPT-6.md)和[修复说明](docs/20261214-1837-跨区移动恢复与置顶时序修复-GPT-6.md)。

- **27.7.2 项目评估** 已核对 837 项持续集成测试。隔离实验发现跨区移动遇到并发删除可能误报成功，未完成移动也会影响其他目录的新收藏置顶。详见[当前开发进度](docs/20261214-0107-当前开发进度-GPT-6.md)和[分析与测试证据](docs/20261214-0107-项目整体分析与测试优先级-GPT-6.md)。

- **27.7.2** 修复右侧拖到左侧后误报“另一设备有较新数据”。真实远端合并由同步引擎确认并提示。837 项持续集成测试全过，谷歌浏览器 22 项和两组火狐各 21 项提示及拖动回归通过，三端安装包 275 个文件逐一核验。详见[当前开发进度](docs/20261213-2342-当前开发进度-GPT-6.md)和[修复记录](docs/20261213-2342-本机拖动同步提示误报修复-GPT-6.md)。

- **27.7.1** 右侧卡片可拖入左侧目录、网址前后及空白，侧栏增加悬停显示的调宽分界线并记住本机宽度。去掉浏览器书签标题，文件夹显示长方形，网址保留胶囊。834 项持续集成测试及三组真实浏览器验收通过，三端安装包已核验。详见[当前开发进度](docs/20261213-1946-当前开发进度-GPT-6.md)和[操作与验收](docs/20261213-1946-侧栏拖入调宽与分类外观-GPT-6.md)。

- **27.7.0 新书签首次置顶**：授予书签权限后，谷歌浏览器新收藏的网址由后台置顶一次，原有条目保持相对顺序；后续手动移动和排序不再置顶，原生批量导入保留原顺序。多列菜单暂不开发。16 项专项测试及真实浏览器验收通过，完整持续集成 828 项通过。详见[当前开发进度](docs/20261213-1908-当前开发进度-GPT-6.md)和[使用与边界](docs/20261213-1908-新书签首次置顶-GPT-6.md)。

- **27.7.0** 浏览器书签栏内容与本程序文件夹同级显示，两个区域独立，点击浏览器目录在右侧显示卡片，支持两区书签及文件夹双向拖动、失败重试和中断恢复。828 项持续集成测试与三组真实浏览器验收通过，三端安装包已核验。详见[当前开发进度](docs/20261213-1836-当前开发进度-GPT-6.md)和[实现记录](docs/20261213-1836-同级书签分区与双向拖动-GPT-6.md)。

- **27.6.9** 浏览器书签放在本程序全部分组和新增分组入口之后，桌面与小窗口遵循同一顺序。804 项测试与三组浏览器各十七项冒烟通过，三端安装包已核验。详见[当前开发进度](docs/20261213-1702-当前开发进度-GPT-6.md)和[调整记录](docs/20261213-1702-书签侧栏顺序调整-GPT-6.md)。

- **27.6.8** 左侧新增浏览器书签实时目录，首次点击“浏览器书签”授权后自动读取，支持目录展开、增删改移自动刷新和点击打开。804 项持续集成测试与三组浏览器各十六项冒烟通过，三端安装包已核验。谷歌浏览器与火狐浏览器启用实时入口，苹果浏览器使用标准书签文件导入。详见[当前开发进度](docs/20261213-1535-当前开发进度-GPT-6.md)和[使用与验收记录](docs/20261213-1535-浏览器书签实时侧栏-GPT-6.md)。

- **27.6.7** 修复完整响应超时、搜索重绘与容量反馈，默认同步容量扩至 16 MB（兆字节），加入后台持久待办和大库分批渲染。持续集成 797 项测试、三组浏览器各十四项冒烟、十四项网页回归及双浏览器共同同步通过，三端安装包全部文件已核验。详见[开发进度](docs/20261213-1412-当前开发进度-GPT-6.md)和[完整链路记录](docs/20261213-1412-完整链路修复与验收-GPT-6.md)。

- **27.6.6** 完成位置时钟、大数据保存、三页并发、同步诊断及离线升级五项改进，并修复右侧卡片裁切和火狐缩放后旧列宽残留。持续集成 789 项测试、双浏览器各十二项冒烟、45 组布局边界及十三项网页回归通过，三端安装包已核验。详见[当前开发进度](docs/20261213-1151-当前开发进度-GPT-6.md)和[修复记录](docs/20261213-1151-同步优化与右侧裁切修复-GPT-6.md)。

- **27.6.5** 修复两个页面同时移动同一书签时重复归属的问题，补齐目标文件夹被删和并发文件夹环处理，并加入网页与扩展双页拖拽事件回归。持续集成 775 项测试全部通过，两种浏览器拖拽、火狐持久化与同步异常验收通过，三端扩展包已校验。详见[当前开发进度](docs/20261213-0248-当前开发进度-GPT-6.md)和[并发拖拽修复](docs/20261213-0248-并发拖拽唯一归属修复-GPT-6.md)。

- **27.6.4** 修复同步审查中的五处缺陷，补齐远端并发写入、本地合并基线、加密口令恢复、离线队列唤醒和冲突反馈。新安装服务器缺省令牌改为随机生成，持续集成 770 项测试全部通过，三端安装包已验收。详见[当前开发进度](docs/20261213-0042-当前开发进度-GPT-6.md)和[同步修复记录](docs/20261213-0042-同步可靠性修复-GPT-6.md)。

- **27.6.3** 按用户要求移除同步服务自动部署工作流，清理当前说明中的部署配置和配置待办。仓库已核对，相关部署变量和机密均为空。详见[当前开发进度](docs/20261212-2202-当前开发进度-GPT-6.md)。

- **27.6.2** 修复没有浏览器环境对象时的语言检测和导入测试，并处理跨页回归的浏览器启动失败、火狐测试重复执行及提示语言不匹配。持续集成 751 项测试全部通过，三端扩展包已生成。同步服务部署因缺少配置而跳过，本次按要求跳过 macOS（苹果系统）验收。详见[当前开发进度](docs/20261212-2002-当前开发进度-GPT-6.md)。

- **27.6.1**：修复多标签页丢失书签、网页存储失败误报和 Windows（视窗系统）火狐打包缺件。同步服务默认仅监听本机，启用对外监听时必须提供令牌。详见[当前开发进度](docs/20261212-1925-当前开发进度-GPT-6.md)。

项目已实现 Chrome / Firefox / Safari 三端适配、自建 HTTP 全文档传输与增量编辑合并、ETag 并发保护、设备退役与 epoch 回收协议。

- **27.5.8**：修复 [node-ops-manager.js](src/js/node-ops-manager.js) 连续删除 `deleteNodes()` 时未先清理前次定时器及未校验条目引用导致的撤销窗口提前清空缺陷；修复 [storage.js](src/js/storage.js) `loadIconCache()` 遇到存储读取失败时把空对象写入 `_iconCacheMemory` 污染后续读写的隐患；修复 [grid-renderer.js](src/js/grid-renderer.js) `renderGrid()` 在 `await loadIconCache()` 前提前清空 DOM 导致并发切入文件夹时底层主网格变空的竞态；新增 3 项防回归单测（738/738，177 suites），确认 Safari 未运行后完成 `27.5.8` 构建与 `/Applications/我的首页 Safari.app` 原生覆盖安装并验收版本/签名/快照/`pluginkit`，且全量通过 `run-all-smoke.sh`（Chrome 159 / Firefox 162.0b4）与 4 套 Firefox 离线 E2E，见[当前开发进度](docs/20261207-0145-当前开发进度-Gemini.md)。

- **27.5.7**：在 [popup.js](src/popup.js) 接入 `isStorageReadFailure` 禁止存储不可读时写回默认空数据覆写书签并引入 `popupActionInFlight` 防止连续双击重复保存；修复 [settings-controller.js](src/js/settings-controller.js) 切换语言漏保存未落盘表单、残留 `settingsSaveTimer` 及 `persistData()` 失败吞错问题；为 [sync_conflict_resolver.js](src/js/sync_conflict_resolver.js) 与 [sync_engine.js](src/js/sync_engine.js) 补齐冲突解决 `saveLocal`/`clearOutboxSuccess`/`confirmRemoteRevision` 与 `device_retired`/`epoch` 边界保护；加固 [sync-settings-panel.js](src/js/sync-settings-panel.js) 冲突模态框二次点击保护、设备列表请求序号去乱序与快照恢复拉取报错；完善 [icon-manager.js](src/js/icon-manager.js) `tryNext` 并发/`isStale` 竞态防线并在 [cache-cleaner.js](src/js/cache-cleaner.js) 排除墓碑书签；单测增至 735/735（177 suites），通过 `run-all-smoke.sh`（Chrome 159 / Firefox 162.0b4）与 4 套 Firefox 离线 E2E 全量验收（因 Safari 运行中仅完成三端打包），见[当前开发进度](docs/20261202-1339-当前开发进度-Gemini.md)。

- **27.5.6**：加固 [modal-manager.js](src/js/modal-manager.js) `#btnSave` 并发重入锁、按钮禁用与异步图标读盘异常回滚；在 [data-utils.js](src/js/data-utils.js) 新增 collision-free 单调时钟 `createFolderNode` 并接入 [app-events-binder.js](src/js/app-events-binder.js) `#btnAddGroup` 与 [app.js](src/js/app.js) 拖卡建夹；修正 [drag-manager.js](src/js/drag-manager.js) `moveGroupBefore` 缺失目标索引 `-1` 误置首问题；在 [sw.js](src/sw.js) `PRECACHE_URLS` 补齐 `js/error-bootstrap.js` 并升级至 `homepage-pwa-v4`；为 [sync_engine.js](src/js/sync_engine.js) 412/重试路径抽出 `reconcileRemoteAfterFailure` 实现合并收敛短路并防止 `doc_conflict`/`device_retired` 误覆盖状态或入 outbox；在 [sync_bundle.js](src/js/sync_bundle.js) 拒绝 E2EE 密文信封与非法同步包并在 [import-export.js](src/js/import-export.js) 合并导入后保留本机 `docId`/`revision`/同步凭据；单测增至 732/732（177 suites），通过 `run-all-smoke.sh`（Chrome 159 / Firefox 162.0b4）与 4 套 Firefox 离线 E2E 全量验收（因 Safari 运行中仅完成三端打包），见[当前开发进度](docs/20261202-1316-当前开发进度-Gemini.md)。

- **27.5.5**：加固 [scripts/sync-server.mjs](scripts/sync-server.mjs) 历史文档快照保护（`saveToDisk` 按 `rotateSnapshot` 区分，`pair`/`confirm`/`devices/retire` 不再冲空 `.snapshots/`）、为 `Device` 凭据 `PUT`/`confirm` 强制绑定 `req.authDevice` 防横向冒充（`403 device_mismatch`）并禁止 `pair` `deviceId` 含冒号/空白；为 [sync_engine.js](src/js/sync_engine.js) `confirmRemoteRevision` 补齐 `403 device_retired` 熔断与 `401` 失效凭据清理；修复 [sync-settings-panel.js](src/js/sync-settings-panel.js) `#btnSyncNow` 切换服务器遇冲突/退役误报成功与拉取失败仍穿透推送的问题；适配 [scripts/run-browser-smoke.mjs](scripts/run-browser-smoke.mjs) 在新版 Firefox 自举重拉退出码 `0` 行为；新增 4 组回归测试（总单测 726/726），通过 `run-all-smoke.sh`（Chrome 159 / Firefox 162.0b4）与 4 套 Firefox 离线 E2E 全量验收（因 Safari 运行中仅完成三端打包），见[当前开发进度](docs/20261202-1237-当前开发进度-Gemini.md)。
- **27.5.4**：阻止幂等重放绕过设备退役（提交 `606e2e2`，调整 `scripts/sync-server.mjs` 与 `tests/sync-device-auth.test.js`；细节缺失：无独立进度文档，按提交标题概括）。
- **27.5.3**：加强同步幂等缓存校验（提交 `21ebd41`，调整 `scripts/sync-server.mjs` 与 `tests/sync-http.test.js`；细节缺失：无独立进度文档，按提交标题概括）。
- **27.5.2**：修复存储读取和同步幂等 bug（提交 `edc91b3`，调整 `src/js/storage.js`、`src/js/app-reload-coordinator.js`、`src/js/app.js`、`scripts/sync-server.mjs` 及相关测试；细节缺失：无独立进度文档，按提交标题概括）。

- **27.5.1**：全面消除多标签页同步/存储回声放大器与竞态隐患——为本地写盘接入 `_syncMeta.lastWriteSource` 来源标记（[persistence-coordinator.js](src/js/persistence-coordinator.js) `newtab_edit` 与 `finally` 抑制窗续期、[sync_engine.js](src/js/sync_engine.js) `sync_merge`/`sync_meta`、[sync_device_auth.js](src/js/sync_device_auth.js) `sync_meta`、[background.js](src/js/background.js) 与 [popup-batch-save.js](src/js/popup-batch-save.js) `external`）；在 [app-reload-coordinator.js](src/js/app-reload-coordinator.js) 通过写盘来源切断新标签页间链式 `pullNow`/`schedulePush`/副作用放大风暴、为 `external` 写入增加 10 秒 TTL 跨标签认领（`defaultClaimExternalReload`）并在纯 `sync_meta` 可见状态未变时跳过整页 `render()`；为 [storage-listener.js](src/js/storage-listener.js) 增加 `200ms` `syncKeysDelayMs` 防抖、跳过 [sync_state_store.js](src/js/sync_state_store.js) 空 outbox 重复写入、加固 [icon-manager.js](src/js/icon-manager.js) `iconPending` 并发写盘校验、[settings-controller.js](src/js/settings-controller.js) `btnClearData` 与 [storage.js](src/js/storage.js) `loadData` 抑制保护；在 [sync_engine.js](src/js/sync_engine.js) 按共享 `lastPullAt` 去重多窗口轮询与切回拉取、跳过 [sync_conflict_resolver.js](src/js/sync_conflict_resolver.js) 一致的 `resolve_remote` 冗余推，并统一 [sync_projection.js](src/js/sync_projection.js)/[sync_merge.js](src/js/sync_merge.js) 墓碑 TTL 口径；单测增至 717/717，双标签 Chrome + `sync-server.mjs` 实测 `puts: 1`、`conflicts412: 0`、静置 2 秒 0 次额外请求与重绘，通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E，因 Safari 运行中仅完成三端打包，见[当前开发进度](docs/20261127-2154-当前开发进度-Gemini.md)。
- **27.5.0**：根治同步启用下网格约 12Hz 反复重建导致的图标闪跳与悬停重置——在 [sync_projection.js](src/js/sync_projection.js) 对 `groups`/`nodes`/`placements` 按确定性码点顺序投影并新增 `canonicalizeSyncDocument` 兼容历史未排序云端快照（保留 `hashSyncDocument` 协议兼容）；在 [sync_engine.js](src/js/sync_engine.js) `isContentEqualToRemote` 补齐规范化语义等价比对以短路无意义合并；在 [sync_merge.js](src/js/sync_merge.js) 按确定性键序构建 `mergedNodes`；为 [app.js](src/js/app.js) `saveLocal` 与初始化保存补齐 `setSuppressStorageUntil` 回声抑制并在 `onMerged` 同步备份基线；在 [sync-startup-coordinator.js](src/js/sync-startup-coordinator.js) 跳过 `unchanged` 且无推送的首拉重绘；扩展 4 个测试文件（单测增至 708/708），以用户真实 Chrome 数据无头复测全部 36 组悬停探针实现 `gridRebuild: 0`、`detached: 0`、`imgSrc: 0` 且静置 2 秒存储零写回；因 Safari 运行中仅完成三端打包，通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-2117-当前开发进度-Gemini.md)。
- **27.4.9**：修复 [styles.css](src/styles.css) 中 `.tile:hover`（`translateY(-4px)`）与 `.icon-btn:hover`（`translateY(-1px)`）导致的边缘悬停命中区自激跳动，改用不偏移热区的 `box-shadow` 抬升阴影并在 `@media (prefers-reduced-motion: no-preference)` 下补充 `.tile:not(.touch-dragging):active`/`.icon-btn:active` 按压缩放（`scale: 0.97`）；新增 [tests/hover-stability.test.js](tests/hover-stability.test.js) 并在 [tests/browser-smoke/runner.js](tests/browser-smoke/runner.js) 补充运行时 `:hover` 零位移检测（无头 Chromium 实时采样 20 帧零跳动，单测增至 704/704）；因 Safari 运行中仅完成三端打包，通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-2033-当前开发进度-Gemini.md)。
- **27.4.8**：修复 [app.js](src/js/app.js) 传入 `bindAppDomEvents` 的工具提示回调误调 `tooltipMgr?.show?.`/`hide?.`（应为 `showTooltip`/`hideTooltip`）及 [app-events-binder.js](src/js/app-events-binder.js) `mouseout` 子元素移动误隐藏问题；修复 `Cmd/Ctrl + K` 命令面板跳转文件夹仅设 `openFolderId` 而未调用 `openFolder(id)` 导致 `#folderOverlay` 仍隐藏且 `inert` 的问题，并在 [command-palette.js](src/js/command-palette.js) 同步开关期 `inert` 属性；为 `startSyncOnLaunch` 接入 `storageArea(false)` 使 Web/PWA 模式下关闭同步横幅可持久化；在 [history-manager.js](src/js/history-manager.js) 为 `#btnAddHistorySave` 增加异步并发防重入锁及分组名称兜底；新增/扩展 4 个测试文件（单测增至 702/702）；因 Safari 运行中仅完成三端打包，通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-1913-当前开发进度-Gemini.md)。
- **27.4.7**：修复 [sync-banner.js](src/js/sync-banner.js) 重试 `refresh()` 后被旧占位文案覆盖问题；在 [theme-manager.js](src/js/theme-manager.js) 移除 `setBackground` 的 `url(...)` 正则绕过、`backgroundOverlayStrength` `NaN` 兜底为 `0` 并为 `doLoadBackground` 补充 `finally` loading 清理；加固 [app-reload-coordinator.js](src/js/app-reload-coordinator.js)、[sidebar-manager.js](src/js/sidebar-manager.js)、[open-mode-manager.js](src/js/open-mode-manager.js)、[touch-drag-manager.js](src/js/touch-drag-manager.js) 与 [selection-manager.js](src/js/selection-manager.js) 的墓碑过滤、协议安全、`callExtensionApi` 异步兼容、多指取消长按及空网格守卫；扩展 7 个测试文件（单测增至 698/698）；因 Safari 运行中仅完成三端打包，通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-1817-当前开发进度-Gemini.md)。
- **27.4.6**：在 [sync_merge.js](src/js/sync_merge.js) 新增 `rescueUnplacedLiveNodes` 兜底挽救父文件夹被删的存活孤立节点并确定性破除并发文件夹移动环路（避免 `missing_local_ids` 死锁）；在 [node-ops-manager.js](src/js/node-ops-manager.js) 与 [app.js](src/js/app.js) 补齐删及打开目录自动关闭覆盖层、撤销恢复单调时钟与缺父兜底回挂、移动跳过墓碑目标；升级 [bookmark-html.js](src/js/bookmark-html.js) 支持 `upload` 图标导出并按 `normalizeUrl`/`data:image/*` 过滤危险导入书签与图标；加固 [popup-batch-save.js](src/js/popup-batch-save.js) 拒绝写入墓碑容器及 [modal-manager.js](src/js/modal-manager.js) 远程图标校验、`openFolderId` 回退与失败回滚重试实时节点定位；扩展 5 个测试文件（单测增至 692/692）；因 Safari 运行中仅完成三端打包，通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-1301-当前开发进度-Gemini.md)。
- **27.4.5**：修复 [folder-manager.js](src/js/folder-manager.js) 遍历父节点与解组（`dismissFolder`）时跳过 `deletedAt`/`purgedAt` 墓碑节点，并在解组当前打开文件夹前先执行 `closeFolder()`；在 [settings-form-renderer.js](src/js/settings-form-renderer.js) 钳制 `fixedCols`（`1..24`）、`backgroundOverlayStrength`（`0..0.6`）、`fontSize`（`10..32`）与 `maxBackups`（`>=0`）；修正 [bookmark-sidebar.js](src/js/bookmark-sidebar.js) 分组标题 `title`/`name` 回退顺序并加固 [keyboard-navigator.js](src/js/keyboard-navigator.js) `gridTemplateColumns` `"none"`/空值解析；补齐对应 4 个测试文件单测（增至 686/686）；因 Safari 运行中仅完成三端打包，通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-1240-当前开发进度-Gemini.md)。
- **27.4.4**：补齐 [app-i18n.js](src/js/app-i18n.js) 全 8 语言缺失的 `common.confirm` 词条并在 `tests/i18n-manager.test.js` 增加 `src/js/*.js` 全量 `t()` 键值静态检查；在 `src/js/storage.js` 与 `src/js/import-export.js` 将 `syncDeviceSecret`/`syncDeviceSecretUrl` 纳入快照、JSON 导出脱敏与恢复保护；在 `src/js/sync_engine.js` 补齐 `writeRemoteSyncDocument`/412 的 `lastRemoteEpoch` 更新，并在 E2EE 开启时加密 `homepage_sync_outbox` 入队载荷；扩展 `tests/storage.test.js`、`tests/import-export-security.test.js` 与 `tests/sync-e2ee.test.js`（单测增至 682/682）；因 Safari 运行中仅完成三端打包，通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-1114-当前开发进度-Gemini.md)。

- **27.4.3**：加固 `scripts/sync-server.mjs`（为 `PUT /v1/sync/state` 200/412 响应补齐 `epoch` 与 `X-Sync-Epoch`、`snapshots/restore` 与 `reclaim` 推进代际后清空 `idempotency` 缓存、`readBody` 补齐 `settled` 守卫）及 `src/js/sync_http_transport.js` 412 `epoch` 解析；升级 `src/sw.js` 缓存至 `homepage-pwa-v3` 并绕过 `/v1/*`、`/health` 与 `Authorization` 请求；收紧 `src/js/background.js` `isWebTabUrl` 过滤扩展与内部协议；补齐 `tests/sync-http.test.js`、`tests/pwa-manifest-sw.test.js` 与 `tests/background-add-bookmark.test.js`（单测增至 680/680）；因检测到 Safari 运行中仅完成三端打包（未覆盖安装），通过 Chrome/Firefox 双端冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-1055-当前开发进度-Gemini.md)。

- **27.4.2**：脱敏 `src/js/storage.js` `createBackupSnapshot` 与 `src/js/import-export.js` JSON 剪贴板/手动导出中的 `syncServerToken` 与 `syncE2eePassphrase`（含历史 `backups` 内嵌设置），并在恢复历史备份与 `replace` 导入时保留本机现行凭据（`preserveLocalSyncSecrets`）；对齐 `#btnSyncExportBundle` 复用 `getSyncStatus().docId` 与 `detectExtensionPlatform()`；在 `src/js/sync_engine.js` 为 `rotateE2eePassphrase` 补齐 `409 stale_epoch` 自动重拉合并与重试；加固 `tests/firefox-persistence/runner.js` 落盘稳定窗口并新增 `tests/import-export-security.test.js`、`tests/sync-e2ee.test.js` `stale_epoch` 与 `tests/storage.test.js` 用例（单测增至 678/678）；完成 Safari `27.4.2` 原生覆盖安装、Chrome/Firefox 双端真实冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-1047-当前开发进度-Gemini.md)。

- **27.4.1**：修复 `sync-settings-panel.js` 将 `{ url }` 传给 `sync_http_transport.js`（期望 `{ baseUrl }`）导致的设备列表、退役及云端快照接口失效契约失配（新增 `toTransportConfig` 与 `syncHttpResolveBaseUrl`）；修复 `openSyncConflictModal` 失败后按钮永久锁死并为 `#btnSyncSnapshots` 补充防重入状态锁；消除 `src/js/bookmark-sidebar.js` 最后 1 处 `innerHTML` 兼容 Trusted Types；补齐 `tests/sync-conflict-resolver.test.js` 等 10 项单测（673/673 全通）并更新 `docs/server-sync.md`；因 `pgrep -x Safari` 检测到 Safari 运行中，按规范仅完成三端打包与双端冒烟/Firefox E2E 验收，见[当前开发进度](docs/20261127-1037-当前开发进度-Gemini.md)。

- **27.4.0**：重写 `src/js/types.js` 对齐 `DEFAULT_SETTINGS`、树节点与备份快照结构并新增 `tests/types-contract.test.js` 契约校验；将 `resolveDocConflict` / `getPendingConflict` 从 `sync_engine.js` 拆出为独立 IIFE 模块 `src/js/sync_conflict_resolver.js`（同步更新 `scripts/firefox-modules.json` 与 `src/sw.js`）；升级 `src/js/pinyin-match.js` 为常用汉字全拼与首字母双模搜索并扩展 `tests/pinyin-match.test.js`；导出 `src/popup.js` 入口函数新增 `tests/popup-ui.test.js` 并加固 `src/styles.css` 768px/520px 窄屏/PWA 响应式样式（单测增至 663/663）；完成 Safari `27.4.0` 原生覆盖安装、Chrome/Firefox 双端真实冒烟与 4 套 Firefox E2E 验收，见[当前开发进度](docs/20261127-1027-当前开发进度-Gemini.md)。

- **27.3.9**：在 `scripts/sync-server.mjs` 新增 master-only 历史快照查询（`GET /v1/sync/snapshots`）与原子回滚（`POST /v1/sync/snapshots/restore`，先转存现状、再恢复并递增 `revision`/`epoch`）；在 `sync_engine.js` 实现 E2EE 口令安全轮换闭环（`rotateE2eePassphrase`），并在设置面板与 8 语言词典接入「更换口令」与「云端快照」交互及云端加解密/快照数健康显示（单测增至 659/659）；完成 Safari `27.3.9` 原生覆盖安装与全量双端冒烟验收，见[当前开发进度](docs/20261127-1021-当前开发进度-Gemini.md)。

- **27.3.8**：在 `scripts/sync-server.mjs` 新增 E2EE 密文信封墓碑回收守卫（`computeReclaimCandidates` 返回空、`POST /v1/sync/reclaim` 实操返回 `409 reclaim_unsupported_for_e2ee`）并在 `/health` 暴露 `encrypted` 与 `snapshotCount`；将 `test:firefox-sync-flows` 与 `test:firefox-sync-errors` 离线同步 E2E 接入 `.github/workflows/ci.yml` 与 `tests/ci-workflow.test.js` 守卫（单测增至 657/657）；完成 Safari `27.3.8` 原生覆盖安装与全量双端冒烟验收，见[当前开发进度](docs/20261127-1016-当前开发进度-Gemini.md)。

- **27.3.7**：修复 E2EE 明文↔密文形态迁移被 `isContentEqualToRemote` 短路的问题及无/错口令设备 `pushNow()` 预拉取阶段误覆写云端密文的风险（`sync_engine.js`、`settings-form-renderer.js`、`settings-controller.js`）；修复 `Cmd/Ctrl+K` 命令面板开启期间与 `keyboard-navigator` 的按键穿透（`command-palette.js`、`keyboard-navigator.js`）；补齐对应回归单测（单测增至 656/656）并将 Chrome/Firefox 真实浏览器冒烟扩充至 8/8（新增 `Cmd/Ctrl+K` 拼音检索与关闭），完成 Safari `27.3.7` 原生覆盖安装与 Firefox 离线 E2E 验收，见[当前开发进度](docs/20261127-0219-当前开发进度-Gemini.md)。

- **27.3.6**：完成 P2 热点模块拆分重构——拆出 `src/js/icon-candidates.js`（`icons.js` 883→629 行）、`src/js/sync_state_store.js`（`sync_engine.js` 1215→1099 行，并将本地扩展存储读写统一收口至 `callExtensionApi`）、`src/js/settings-form-renderer.js`（`settings-controller.js` 721→318 行，消除 45 个模块级可变依赖）与 `src/js/app-actions.js`（`app.js` 1375→1300 行），同步登记 `scripts/firefox-modules.json` 与 `src/sw.js` 并新增 8 项回归测试（单测增至 654/654）；完成 Safari `27.3.6` 原生覆盖安装、Chrome/Firefox 双端 7/7 冒烟与 Firefox 离线 E2E 验收，见[当前开发进度](docs/20261127-0148-当前开发进度-Gemini.md)。

- **27.3.5**：新增全局 `Cmd/Ctrl+K` 快速命令面板（`src/js/command-palette.js` + `src/styles.css` + `src/js/app.js`，支持拼音模糊与 `>` 快捷动作触发）与可选客户端 PBKDF2 + AES-256-GCM 端到端加密同步（`src/js/sync_crypto.js`，`syncE2eePassphrase` 仅存本机不同步；兼容 `src/js/sync_engine.js` 与 `scripts/sync-server.mjs` `homepage.sync.e2ee.v1` 密文信封）；补齐 8 语言文案与 4 项回归测试（单测增至 646/646），完成 Safari `27.3.5` 原生覆盖安装与双端真实冒烟/Firefox E2E 验收，见[当前开发进度](docs/20261127-0141-当前开发进度-Gemini.md)。

- **27.3.4**：新增 `@media (prefers-reduced-motion: reduce)` 无障碍减动效、第三方图标服务隐私开关（`iconThirdPartyFallback` 覆盖 `icons.js`/`icon-manager.js`/`bookmark-sidebar.js`/`settings-controller.js`）、批量移动至文件夹（`selection-manager.js` + `node-ops-manager.js`）以及重复书签检测与墓碑合并清理工具（`src/js/dedupe-bookmarks.js`，同步登记 Firefox 拓扑与 PWA SW）；补齐 8 语言新文案与 7 项回归测试（单测增至 642/642），完成 Safari `27.3.4` 原生覆盖安装与双端真实冒烟/Firefox E2E 验收，见[当前开发进度](docs/20261127-0102-当前开发进度-Gemini.md)。
- **27.3.3**：加固 `scripts/sync-server.mjs`（`Bearer` 常量时间比对、`RATE_LIMIT_RPM`/`PAIR_RATE_LIMIT_RPM` 滑动窗口限流与 `TRUST_PROXY` 控制、`ALLOWED_ORIGINS` CORS 白名单、`MAX_HISTORY_SNAPSHOTS` `.snapshots/` 写前滚动历史快照）；新增 `tests/sync-server-security.test.js`、`tests/error-bootstrap.test.js`、`tests/settings-controller.test.js` 共 12 项单测（全量增至 635/635），完成 Safari `27.3.3` 原生覆盖安装与双端真实冒烟/Firefox E2E 验收，见[当前开发进度](docs/20261127-0051-当前开发进度-Gemini.md)。
- **27.3.2**：加固 `.github/workflows/ci.yml`（全脚本 `bash -n`、`bundle-firefox.mjs`、离线 `test:firefox-persistence` 与 `test:firefox-sync-ui` E2E）并补齐 `tests/ci-workflow.test.js` 守卫；在 `tests/browser-smoke/runner.js` 增加同源 `iframe` 下的 `popup.html` 双端真实渲染冒烟（Chrome/Firefox 均 7/7 通过）；完成 Safari `27.3.2` 原生覆盖安装与将 `fix/import-write-failure` 快进合入 `main`，见[当前开发进度](docs/20261127-0042-当前开发进度-Gemini.md)。
- **27.3.1**：修复 `history-manager.js` 固化写盘失败未回滚节点/分组列表/时钟/备份且弹窗误关闭的缺陷（并在 `app.js` 注入 `touchPlacementContainer`）；修复 `storage-listener.js` 同批事件同时含 `syncKeys` 与 `dataKey` 时提前返回漏重载及 `dispose() -> bind()` 重绑定永久静默的缺陷；将 `shared-utils.js`（`storageGet`/`storageSet`）、`history-manager.js`（`history.search`）、`bing-wallpaper.js`（`fetchViaBackground`）与 `visit-history.js`（`tabs.query`）统一收口至 `callExtensionApi`；补齐 5 项回归测试（单测增至 623/623），完成 Safari `27.3.1` 原生覆盖安装与双端真实冒烟，见[当前开发进度](docs/20261126-2335-当前开发进度-Gemini.md)。
- **27.3.0**：统一 `src/js/background.js` 跨端扩展 API 调用与 `homepage_add_bookmark_to_folder` 写盘串行队列，消费 Chrome 回调 `runtime.lastError` 并兼容 Firefox/Safari Promise-only 运行时；在 `scripts/run-browser-smoke.mjs` 与 `tests/browser-smoke/runner.js` 落地真实 HTTP 网页的按需注入 Toast 与书签侧栏写盘 E2E 校验；新增 `background.js` 运行期消息单测，完成 Safari `27.3.0` 原生覆盖安装验收、618/618 全量单测与 Chrome/Firefox 双端真实冒烟，见[当前开发进度](docs/20261126-2324-当前开发进度-Gemini.md)。
- **27.2.9**：闭环修复代码审查发现的跨模块与边界问题——抽出 `isLocalTrimWarning` 修复 `sync_engine` / `sync_device_auth` 对配额裁剪降级哨兵 `local_trimmed_*` 的误判裂脑；将 `callExtensionApi` 下沉至 `shared-utils.js` 复用并修复 `icon-manager.js` `lastError` 漏消费、标题抓取在途去重及 `onRemoved` 关页监听；对齐 `background.js` 与 `popup-batch-save.js` 节点字段级单调时钟、拦截墓碑文件夹写入，补齐 `storage.js` `useSync` 回退回滚/稳定存储同步、`bookmark-sidebar.js` 单侧按需渲染与实时刷新、`safari-extension-register.sh` 已在册自动启用校验；完成 Safari `27.2.9` 原生覆盖安装验收与 617/617 全量回归，见[当前开发进度](docs/20261126-2309-当前开发进度-Gemini.md)。
- **27.2.8**：加固 `icon-manager.js` 并发去重（`_pendingIconFetches`）、跳过墓碑节点、修改 URL/删除后防误清 `iconPending`，并抽出 `callTabsApi` + `settled` 守卫修复静默标签页标题抓取兼容与重复关闭竞态；在 `tests/icon-manager.test.js` 新增 3 项回归用例，完成 Safari `27.2.8` 原生覆盖安装验收与 613/613 全量回归，见[当前开发进度](docs/20261126-2243-当前开发进度-Gemini.md)。
- **27.2.7**：修复 `storage.js` 中 `saveData()` 配额裁剪失败破坏内存数据与成功裁剪后遗漏 `writeSafariStableHomepage` 同步的问题（改为克隆副本表驱动逐级试写并同步推进单调 `lastUpdated`）；在 `tests/storage.test.js` 新增 3 项防回归用例，完成 Safari `27.2.7` 原生覆盖安装验收与 610/610 全量回归，见[当前开发进度](docs/20261126-2226-当前开发进度-Gemini.md)。
- **27.2.6**：修复网页书签侧栏（`bookmark-sidebar.js`）按标题前缀筛选导致的目录与同名文件夹串扰，改为祖先 `folderIds` 精确过滤；补齐 Chrome 回调与 Firefox/Safari Promise-only 消息兼容及 8 语言 `.hp-status` 保存反馈条，并支持 `Escape` 关闭与无障碍属性；新增 `tests/bookmark-sidebar.test.js`（3 项），完成 Safari `27.2.6` 原生覆盖安装验收与 607/607 全量回归，见[当前开发进度](docs/20261126-2222-当前开发进度-Gemini.md)。
- **27.2.5**：修复 `safari-extension-register.sh` 首次注册后未自动执行 `pluginkit -e use` 启用的问题；优化 `background.js` 侧栏加书签写入逻辑（抽离 `addBookmarkToFolderInData`，使用 `nextSyncTimestamp` 对齐 `node`/`container`/`lastUpdated`/`placementClock` 与 `updatedBy` 并补齐错误兜底）；新增 4 项回归断言；Safari `27.2.5` 原生覆盖安装实测无需手工干预直接呈 `+` 启用态，全量单测增至 604/604、Biome 169 文件 0 告警与双端冒烟 100% 通过，见[当前开发进度](docs/20261126-2216-当前开发进度-Gemini.md)。
- **27.2.4**：修复 `sync_engine.js` 本地写盘失败时的内存与冲突状态裂脑问题（新增 `persistMergedLocalState` 与 `applyConflictLocalState` 先落盘再改内存/`docId`/冲突上下文，并在 `pushNowImpl` 预拉取失败时中止推送）；用 IIFE 封闭 `content-toast.js` 修复多次按需注入词法重声明缺陷；新增 5 项回归单测，全量单测增至 601/601、Biome 168 文件 0 告警与双端冒烟 100% 通过（本轮只打包未安装 Safari），见[当前开发进度](docs/20261126-2013-当前开发进度-Gemini.md)。
- **27.2.3**：移除 Chrome/Firefox/Safari 三端静态 `<all_urls>` `content_scripts`，加固 `popup.js` 跨浏览器按需动态注入（兼容 Chrome 回调与 Firefox/Safari Promise-only 调用）；在 Safari `27.2.3` 原生安装正向验收中定位并修复 `build-macos.command` 先注册后删除构建产物及 `safari-extension-register.sh` 未校验证明路径导致的 `pluginkit` 漏登记缺陷；实测 `/Applications/我的首页 Safari.app` 版本、签名、共享存储与 `pluginkit` 注册路径全通，全量单测增至 596/596 与双端冒烟 100% 通过，见[当前开发进度](docs/20261123-2115-当前开发进度-Gemini.md)。
- **27.2.2**：复核前两轮代码并落地触摸测试提速（`touch-drag-manager` 支持可配置长按阈值，单测耗时 20.3s→0.44s，并修复滑动取消用例未触发 `touchmove` 的问题）；拆分 `settings-controller.js`（1160→705 行）→ `sync-settings-panel.js` 及 `sync_engine.js` → `sync_device_auth.js`，同步 Firefox 拓扑与 SW 预缓存清单；全量测试增至 587/587（总耗时 24.0s→12.3s），双端冒烟 100% 通过，见[当前开发进度](docs/20261123-2101-当前开发进度-Gemini-4-Neon.md)。
- **27.2.1**：统一 Popup 单页与批量保存至 `appendTabsToContainer()`，补齐单页保存 `placementClock` 与单调时钟推进；在 `app-i18n.js` 与新建 `popup-i18n.js` 补全 8 语言字典，彻底清理 `import-export.js`、`popup.js`、`settings-controller.js` 与 `bookmark-sidebar.js` 的中文硬编码；全量测试增至 580/580，双端无头浏览器真实冒烟 100% 通过，见[当前开发进度](docs/20261123-2035-当前开发进度-Gemini-4-Hydrogen.md)。
- **27.2.0**：闭环持久化协调器写盘失败时的自动备份与双时钟基线原子回滚，补齐备份删除、备份恢复、清空数据/卡片的写盘失败回滚，并保护导入保存期间的并发编辑与跨标签页写入不被失败回滚抹除；新增 4 项回归测试，572/572 通过。本轮只打包未安装，见[当前开发进度](docs/20261123-1727-当前开发进度-Gemini-4-Argon.md)。
- **27.1.9**：修复七种导入入口在写盘失败时仍提示成功、污染内存数据的问题，新增 14 项失败回滚与重试测试，568/568 通过。本轮只打包未安装，见[当前开发进度](docs/20261122-0056-当前开发进度-Opus-5.md)。
- **27.1.8**：默认构建只生成扩展包，不退出浏览器、不替换应用。见[当前开发进度](docs/20261120-2055-当前开发进度-Opus-5.md)。
- **27.1.7**：设置面板导入导出与备份操作移入独立模块，补齐离线缓存，修复备份恢复未落盘及空列表提示。见[当前开发进度](docs/20261120-2023-当前开发进度-Opus-5.md)。
- **27.1.6（提交轮次 29.3）**：完成壁纸全链路隐患排查与加固：落地 Bing 壁纸语言隔离缓存与 Stale-While-Revalidate（SWR）后台静默刷新机制（解决隔日首开新标签页 15s 长时间纯色卡顿与等待，实现 0ms 瞬间显示旧壁纸并在后台无缝拉取替换）；安全放行嵌套 `rgba(...)`/`rgb(...)` 的现代 CSS 渐变函数（解决原正则遇到嵌套括号提前截断误判回退纯色缺陷）；加固设置面板“合并导入”自定义大图保全；修复存储配额超限 `trimLocalBackground` 清理后的裂脑态；单测增至 551 项，双端无头浏览器真实冒烟 100% 通过，详见[壁纸全链路隐患排查与SWR渐变加固](docs/20261107-0850-壁纸全链路隐患排查与SWR渐变加固-Claude-Opus-5.md)。
- **27.1.5（提交轮次 29.2）**：全链路排查并根治 Chrome 每次打开新标签页背景回退纯色（solid color）的问题：根除了 sync_projection、sync_merge、sync_engine、data-utils 中残留的硬编码 `schemaVersion: 1` 导致 `migrateData` 在新标签页启动时反复触发 `MIGRATIONS[1]` 覆写 Bing 壁纸为纯色的严重缺陷；加固自定义背景大图在同步拉取与回退合并时的本地持久化隔离；修复 theme-manager 中 CSS 简写属性导致的 `background-size: cover` 覆盖问题；新增 `tests/background-persistence.test.js`，详见[Chrome新标签页背景回退纯色排查与根治](docs/20261107-0155-Chrome新标签页背景回退纯色排查与根治-Claude-Opus-5.md)。
- **27.1.4（提交轮次 29.1）**：完成端到端测试泄漏防护落地：browser-process 新增 trackChildShutdown 终止信号守护（测试进程被 Ctrl+C/超时强停时先结束整组子进程再按原信号退出），6 个端到端脚本 10 处接入；新增 scripts/cleanup-e2e-leftovers.sh 残留清扫（只杀 PPID=1 孤儿测试进程+删临时目录遗留，幂等、bash 3.2 兼容）并挂入 run-all-smoke 第 0 步；新增 2 项回归测试，545/545 通过，双端冒烟后实测零泄漏——根治 2026-11-04 无头 Chromium 孤儿进程在菜单栏堆积放大镜图标的事故，详见[端到端测试泄漏防护落地](docs/20261104-1248-端到端测试泄漏防护落地-GLM-5.3.md)与[事故排查](docs/20261104-1237-菜单栏放大镜图标堆积排查-GLM-5.3.md)。
- **27.1.3（提交轮次 29.0）**：完成持续研发第 22 轮：核心视图渲染协调器（view-renderer）解耦，底包递增至 27.1.3；同版本另含菜单栏放大镜图标堆积排查（PWA 端到端测试泄漏 7 个无头 Chromium 孤儿进程，已清理并记录，详见[菜单栏放大镜图标堆积排查](docs/20261104-1237-菜单栏放大镜图标堆积排查-GLM-5.3.md)，无代码变更）。细节缺失：第 22 轮无对应文档，按提交标题概括。
- **27.1.2（提交轮次 28.9）**：完成持续研发第 21 轮：启动同步与异常提示条协调器（sync-startup-coordinator）解耦，底包递增至 27.1.2。细节缺失：无对应文档，按提交标题概括。
- **27.1.1（提交轮次 28.8）**：完成持续研发第 20 轮：设置状态与保存协调器（settings-state-coordinator）解耦，底包递增至 27.1.1。细节缺失：无对应文档，按提交标题概括。
- **27.1.0（提交轮次 28.7）**：完成持续研发第 19 轮：顶层 DOM 事件装配器（app-events-binder）解耦，底包递增至 27.1.0。细节缺失：无对应文档，按提交标题概括。
- **27.0.9（提交轮次 28.6）**：完成持续研发第 18 轮：应用状态重载与视图同步协调器（app-reload-coordinator）解耦，底包递增至 27.0.9。细节缺失：无对应文档，按提交标题概括。
- **27.0.8（提交轮次 28.5）**：完成持续研发第 17 轮：键盘无障碍漫游控制器（keyboard-navigator）解耦，底包递增至 27.0.8。细节缺失：无对应文档，按提交标题概括。
- **27.0.7（提交轮次 28.4）**：完成持续研发第 16 轮：缓存治理服务（cache-cleaner）解耦与 Firefox 别名规范加固。细节缺失：无对应文档，按提交标题概括。
- **27.0.5（提交轮次 28.3）**：完成持续研发第 15 轮：通知中枢（notification-hub）解耦与跨端平台检测沉淀。细节缺失：无对应文档，按提交标题概括。
- **27.0.4（提交轮次 28.2）**：完成持续研发第 14 轮：运行时诊断（runtime-diagnostics）解耦与基础工具沉淀。细节缺失：无对应文档，按提交标题概括。
- **27.0.3**：完成持续研发第 13 轮：抽离 i18n-manager.js（131 行——语言规范化与真实检测链回退、变量插值翻译、ensureLanguageSetting 三态、8 语言下拉、13 个按钮静态文案与历史分组空态防覆盖，doc 可注入）并固化 `scripts/run-all-smoke.sh` 一键全量回归（单测+Biome+Firefox 拓扑+双端冒烟，任一失败即非 0 退出），app.js 降至 1576 行（十三轮累计 3435→1576，-54.1%），详见[持续研发第 13 轮](docs/20261104-0939-持续研发第13轮-国际化管理器解耦与回归脚本化-Claude-Opus-5.md)。
- **27.0.2**：完成持续研发第 12 轮：抽离 node-ops-manager.js（316 行——删除级联与位置记忆、按原 index 倒序精确撤销、分组删除/改名/排序、容器导航全家桶，prompt/confirm 可注入），app.js 降至 1617 行（十二轮累计 3435→1617，-52.9% 已过半，18 个模块），详见[持续研发第 12 轮](docs/20261104-0903-持续研发第12轮-节点与分组生命周期管理器解耦-Claude-Opus-5.md)。
- **26.9.7**：主控质量复核（提交标题前缀 27.9）：清理 app.js 未引用变量并完成全端构建验证。细节缺失：无对应文档，按提交标题概括。
- **26.9.6**：完成持续研发第 11 轮：抽离 persistence-coordinator.js（297 行——串行保存链/自动备份指纹与变更前基照/双时钟打标/抑制窗，persistInFlight 等八项状态内聚），app.js 降至 1738 行（十一轮累计 3435→1738，-49.4%，17 个模块），详见[持续研发第 11 轮](docs/20261104-0510-持续研发第11轮-持久化与时钟协调器解耦-Claude-Opus-5.md)。
- **26.9.5**：完成持续研发第 10 轮：抽离 grid-renderer.js（314 行——布局计算/卡片 DOM 与八分支事件装配/渲染批次守卫/历史与普通分组空状态），app.js 降至 1875 行（十轮累计 3435→1875，-45.4%，16 个模块），详见[持续研发第 10 轮](docs/20261104-0457-持续研发第10轮-网格渲染管线解耦-Claude-Opus-5.md)。
- **26.9.2**：完成持续研发第 9 轮：抽离 folder-manager.js（覆盖层生命周期/嵌套后退/焦点交还/重命名时钟/解散三级回填）与 tooltip-manager.js（防抖重置/视口防越界钳制/开关拦截），app.js 降至 2080 行（九轮累计 3435→2080，-39.4%），详见[持续研发第 9 轮](docs/20261104-0438-持续研发第9轮-文件夹覆盖层与Tooltip解耦-Claude-Opus-5.md)。
- **26.9.1**：完成持续研发第 8 轮：抽离 toast-manager.js（四形态兼容签名/ARIA assertive 分级/动作按钮即执行即清除/动态时长）与 sidebar-manager.js（折叠状态机/折叠保留 aria 可读名/分组 Tab 渲染与切组/触摸抑制），app.js 降至 2148 行（八轮累计 3435→2148，-37.5%），详见[持续研发第 8 轮](docs/20261104-0423-持续研发第8轮-Toast与侧边栏解耦-Claude-Opus-5.md)。
- **26.9.0**：完成持续研发第 7 轮：抽离 open-mode-manager.js（中键/Ctrl/Cmd/Shift 智能判定 + 双环境打开 + 模式循环切换失败回滚，tile 新增中键后台打开）并落地 PWA 离线闭环（manifest.webmanifest + 原生 Service Worker：42 项预缓存/SWR 策略/离线导航回退外壳，扩展环境自动跳过），真实无扩展 Chrome E2E 验证 SW 注册通过，详见[持续研发第 7 轮](docs/20261104-0411-持续研发第7轮-打开方式解耦与PWA离线闭环-Claude-Opus-5.md)。
- **26.8.8（第 6 轮）**：完成持续研发第 6 轮：抽离 selection-manager.js（批量模式/多选集合/Shift 范围选/鼠标框选几何命中/批量删除三态/历史分组禁批量）与 theme-manager.js（主题 system 跟随/字号密度/背景四类型状态机/防注入/签名对比/并发合并），app.js 降至 2247 行（六轮累计 3435→2247，-34.6%），详见[持续研发第 6 轮](docs/20261104-0342-持续研发第6轮-框选与主题壁纸解耦-Claude-Opus-5.md)。
- **26.8.6**：完成持续研发第 5 轮：抽离 storage-listener.js（扩展 onChanged + Web storage 事件双通道热同步、写入防循环、设置挂起补刷）与 touch-drag-manager.js（414 行触摸状态机，与 drag-manager 深度联动），app.js 降至 2558 行（五轮累计 3435→2558）；新增 launchd 墓碑回收常态守护脚本（每日定时 dry-run/force、幂等安装、假 launchctl 可测），详见[持续研发第 5 轮](docs/20261104-0325-持续研发第5轮-存储监听触摸解耦与launchd守护-Claude-Opus-5.md)。
- **26.8.5**：完成持续研发第 4 轮：抽离 drag-manager.js（345 行，app.js 3052→2866 行；排序插入/放入文件夹/拖卡建夹三种意图统一 + 侧栏分组排序 + 网格空白区几何落位 + 投放指示高亮），详见[持续研发第 4 轮](docs/20261104-0307-持续研发第4轮-拖拽重排解耦drag-manager-Claude-Opus-5.md)。
- **26.8.4**：版本与产物对齐：全量三端构建与 353 项单测通过，同步更新 README 与文档索引。细节缺失：无对应文档，按提交标题概括。
- **26.8.3**：完成持续研发第 3 轮：抽离 icon-manager.js（345 行，app.js 3264→3052 行；字母头像/缓存解析/候选回退/失败退避/批量刷新全链路 + shouldRetryFailedIcon 纯函数）与独立 Web/PWA 模式适配（无扩展环境 storage 无缝回退 localStorage、storage.js 全部短路点改造、扩展专属能力安全降级、真实无扩展 Chrome E2E 验证 4 项全过），详见[持续研发第 3 轮](docs/20261104-0248-持续研发第3轮-图标管线解耦与Web模式回退-Claude-Opus-5.md)。
- **26.8.2**：完成持续研发第 2 轮：app.js 巨石解耦（3435→3264 行，抽离 history-manager.js 300 行与 search-manager.js 144 行并登记 Firefox 拓扑清单）与全键盘网格漫游（方向键可见卡片漫游 + Home/End + Delete 带撤销删除 + role=grid/gridcell ARIA + 焦点轮廓），详见[持续研发第 2 轮](docs/20261104-0224-持续研发第2轮-app解耦历史搜索模块与键盘漫游-Claude-Opus-5.md)。
- **26.8.1**：完成持续研发第 1 轮：同步引擎自动配对设备凭据（失配 401 自愈重配）、退役 403 熔断（停轮询/停防抖/不进重试队列）、设备恢复激活、墓碑回收常态化脚本、HTML 书签独立新分组导入，并修复配对占位状态与陈旧 If-Match 冲突导致新库首写永久 412 的缺陷（双侧修复+回归测试），详见[持续研发第 1 轮](docs/20261104-0208-持续研发第1轮-自动配对熔断与墓碑常态回收-Claude-Opus-5.md)。
- **26.7.9~26.8.0**：落地 P2/P3 演进：Popup 一键批量保存当前窗口所有标签页（协议白名单过滤 + URL 去重 + placementClock 结构时钟），Netscape 标准 HTML 书签双向导入导出（自研容错解析器不依赖 DOMParser，导出文件 Chrome/Firefox/Safari/Edge 可直接导入，导入保留文件夹层级并按 URL 幂等去重），详见[Popup 批量保存与标准 HTML 书签](docs/20261104-0145-P2P3演进-Popup批量保存与标准HTML书签双向导入导出-Claude-Opus-5.md)。
- **26.7.8**：落地 P1 安全加固（设备独立凭据配对与鉴权、退役 403 阻断、管理接口 master-only、协同设备健康仪表盘）。
- **26.7.7**：Safari 扩展自动注册自愈：launchd 每小时检查扩展登记，丢失自动注册，详见[Safari 扩展自动注册自愈](docs/20261104-0130-Safari扩展自动注册自愈-GLM-5.3.md)。
- **26.7.6**：墓碑回收首次真实演练，发现并修复回涌缺陷（reclaimedIds 防御），修复备份脚本在 macOS bash 3.2 下的两坑，详见[墓碑回收演练与回涌缺陷修复](docs/20261104-0100-墓碑回收演练与回涌缺陷修复-GLM-5.3.md)。
- **26.7.5**：闭环修复代码审查发现的保存失败回滚失效与背景图压缩两处 P1，补齐多音字映射并完成独立复核，详见[复核GLM代码审查与两处P1闭环修复](docs/20261104-0018-复核GLM代码审查与两处P1闭环修复-Gemini-3.8-Flash.md)。
- **26.7.4**：核心架构解耦（模态框与右键菜单）、拼音模糊检索、Canvas 图标压缩落地，并引入 Firefox 模块依赖拓扑门禁，详见[核心架构解耦与拼音搜索及图标压缩落地](docs/20261104-0005-核心架构解耦与拼音搜索及图标压缩落地-Gemini-3.8-Flash.md)。
- **26.7.3**：落地项目全景架构分析与 P0~P3 演进路线详细方案，更新文档索引与构建产物，详见[项目全景分析与下一步演进路线](docs/20261103-2340-项目全景分析与下一步演进路线-Gemini-3.8-Flash.md)。
- **26.7.2**：修复多端设置来回切换：拉取按内容判定、时钟平局按值定序、合并后本地赢需推送，详见[多端设置来回切换根因](docs/20261103-1720-多端设置来回切换根因-DeepSeek-V4.1-Flash.md)。
- **26.6.6**：修复关闭周期同步时打开页面不拉取：首拉无条件执行，切回页面补拉，详见[关闭周期同步仍应拉取](docs/20261103-1645-关闭周期同步仍应拉取-DeepSeek-V4.1-Flash.md)。
- **26.6.4**：把旧快照覆盖修复落地到 Safari/Firefox，并记录三端交付约定（细节沿用 20261103-1555 文档，无独立文档，细节缺失）。
- **26.6.2**：修复旧快照覆盖他人修改：推送前按内容判断并强制先合并，详见[旧快照覆盖他人修改修复](docs/20261103-1555-旧快照覆盖他人修改修复-DeepSeek-V4.1-Flash.md)。
- **26.6.1**：修复 Safari 扩展消失：新增注册自愈脚本并挂进每日体检，详见[Safari 扩展消失自愈](docs/20261103-1525-Safari扩展消失自愈-DeepSeek-V4.1-Flash.md)。
- **26.6.0（基线）**：修复 Chrome 永久误报「同步已多次失败，自动重试已停止」：同步实际健康，根因是存储中残留一条指向已废弃浏览器 storage.sync 传输目标的僵尸队列项，它永远发不出去也清不掉；新增 filterCurrentOutbox 在读取与加载时剔除废弃目标，详见[Chrome 永久误报同步失败](docs/20261102-1725-Chrome永久误报同步失败-DeepSeek-V4.1-Flash.md)。

27.6.4 的本地测试和浏览器验收结果见[当前开发进度](docs/20261213-0042-当前开发进度-GPT-6.md)。跨平台持续集成按本轮提交核对，Safari（苹果浏览器）原生验收需在 macOS（苹果系统）环境执行。

## 下一步待实现

推送后复验 Firefox（火狐浏览器）万条保留场景与两种顺序的 400 条对照，跟踪火狐大库移回耗时；Safari（苹果浏览器）原生构建、签名及安装须在 macOS（苹果系统）本机验收，多列菜单与滚轮翻页暂缓。详见[下一步待实现](docs/20261216-0136-下一步待实现-GPT-6.md)。

## 1. 项目定位

这是一个浏览器扩展，用来替换浏览器新标签页，提供可维护的快捷入口面板，支持：

- 新标签页接管（Chrome MV3 / Firefox MV3 / Safari Web Extension）
- 分组与文件夹管理
- 快捷卡片增删改查、拖拽排序
- 最近历史页（读取浏览器历史）
- 图标自动抓取与缓存
- 每日 Bing 背景（含缓存回退）
- 本地存储 + 可选同步存储
- 导入导出、备份与恢复
- Popup 一键保存当前网页到分组

## 2. 功能总览（按已实现代码）

> 各功能的具体代码位置见**第 16 章 开发者地图**。

### 2.1 新标签页主界面

- 顶部工具栏：新增、批量删、打开方式切换、设置、搜索。
- 左侧分组栏：历史、分组列表、新增分组、收起按钮。
- 主区域网格：卡片展示 + 拖拽排序。
- 文件夹覆盖层：进入文件夹后可继续增删/批量删/解散。
- 右键菜单：卡片操作、分组操作。
- Toast / Tooltip：操作反馈与悬停提示。

### 2.2 卡片能力

- 支持类型：
  - `item`（普通网址卡片）
  - `folder`（文件夹）
  - `history`（历史页临时卡片，不持久化）
- 打开方式：本页 / 新页 / 后台（通过按钮循环切换）。
- 卡片新增支持：
  - 手工输入 URL
  - 从当前标签页读取 URL + 标题
  - 图标来源：自动、上传、颜色头像、远程 URL
- 编辑支持：标题、URL、图标来源。
- 删除支持：单个、批量；支持撤销（10 秒窗口）。

### 2.3 分组 / 文件夹

- 分组可新增、重命名、删除、拖拽排序。
- 卡片可拖到另一卡片图标上创建文件夹。
- 卡片可拖入现有文件夹图标。
- 文件夹可解散，子项回填原位置。
- 支持文件夹内继续拖拽排序。

### 2.4 历史页

- “历史”分组来自 `chrome.history.search` / `browser.history.search`。
- 最近天数：7 天。
- 最大条目：24。
- 按 URL 去重。
- 历史项支持“添加到快捷”（可选分组）。

### 2.5 搜索

- 顶部输入框即时过滤当前网格中的卡片标题/URL。
- Enter 或搜索按钮会使用当前搜索引擎打开新页面搜索。

### 2.6 设置

已实现设置项：

- 顶部搜索框显示开关
- 搜索引擎预设/自定义
- 固定列数 + 列数
- 网格密度（紧凑/标准/宽松）
- 背景类型（Bing/纯色/渐变/自定义图）
- 背景遮罩强度
- 语言（简体中文/繁體中文/English/日本語/한국어/Deutsch/Français/Español）
- Tooltip、键盘导航
- 主题（system/light/dark）
- 字体大小
- 默认保存分组（上次分组/固定分组）
- 侧边栏隐藏
- 同步开关
- 最大备份数量
- 图标失败重试时间点（0~23 点或关闭）

## 3. 架构与模块

## 3.1 运行时结构

- 新标签页入口：`src/newtab.html` -> `src/js/app.js`
- Popup 入口：`src/popup.html` -> `src/popup.js`
- 内容提示脚本：`src/js/content-toast.js`

## 3.2 核心模块

| 模块 | 文件 | 核心功能 / 主要导出 |
|------|------|-------------------|
| 多语言 | [src/js/app-i18n.js](src/js/app-i18n.js) | 语言列表、翻译回退、字典缓存 |
| 公共交互 | [src/js/ui-utils.js](src/js/ui-utils.js) | 安全模板、转义、异步按钮状态 |
| 主应用 | [src/js/app.js](src/js/app.js) | `init()`、`render()`、`persistData()`、`pushBackup()`、`importData()`、拖拽与文件夹、模态框、设置面板 |
| 存储层 | [src/js/storage.js](src/js/storage.js) | `loadData()`、`saveData()`、`clearData()`、`defaultData()`、`sanitizeForSync()`、`handleQuotaError()`、`migrateData()`、`deepClone()` |
| 图标系统 | [src/js/icons.js](src/js/icons.js) | `resolveIcon()`、`getFaviconCandidates()`、`refreshAllIcons()`、`preloadAllIcons()`、`probeImage()`、`generateLetterIcon()` |
| Bing 背景 | [src/js/bing-wallpaper.js](src/js/bing-wallpaper.js) | `fetchBingWallpaper()`、`getCachedWallpaper()`、`setCachedWallpaper()` |
| Popup | [src/popup.js](src/popup.js) | `init()`、`getCurrentTab()`、`saveCurrentPage()` |
| 内容 Toast | [src/js/content-toast.js](src/js/content-toast.js) | `showToast()`、`onMessage` 监听、`__homepageToastInjected` 守卫 |
| 错误兜底 | [src/js/error-bootstrap.js](src/js/error-bootstrap.js) | ESM 加载失败检测 + 兜底错误提示（内联于 newtab.html head） |

> 各功能的详细代码位置见**第 16 章 开发者地图**。

## 3.3 构建模块

| 模块 | 文件 | 核心功能 / 主要导出 |
|------|------|-------------------|
| 主构建脚本 | [scripts/build.sh](scripts/build.sh) | 三端资源复制、manifest 写入、zip/xpi 打包、Safari 转换与签名、版本号自增调用 |
| Firefox ESM 打包 | [scripts/bundle-firefox.mjs](scripts/bundle-firefox.mjs) | `stripImports()` / `stripExports()` / `bundle()` / `patchHtml()`，合并多 ESM 为单文件外部脚本 |
| 版本号自增 | [scripts/bump-version.mjs](scripts/bump-version.mjs) | `bumpVersion()` / `run()`，+0.0.1 满十进一，同步版本文件、包、锁文件和三端清单 |
| macOS 一键构建 | [scripts/build-macos.command](scripts/build-macos.command) | 默认仅打包；显式 `--install` 才编译、签名和安装 |

## 4. 目录说明

```text
src/
  assets/                图标资源（16/32/48/128）
  newtab.html            新标签页主界面
  styles.css             新标签页样式
  popup.html             Popup 页面
  popup.css              Popup 样式
  popup.js               Popup 逻辑
  js/
    app.js               主应用逻辑
    storage.js           存储层
    icons.js             图标策略与缓存
    bing-wallpaper.js    Bing 背景获取与缓存
    content-toast.js     页面内 toast
    error-bootstrap.js   加载失败兜底提示

manifest.chrome.json     Chrome Manifest V3 模板
manifest.firefox.json    Firefox Manifest V3 模板
manifest.safari.json     Safari Manifest V3 模板
scripts/
  build.sh               主构建脚本（bash）
  build-macos.command    macOS 一键构建入口（含 Safari App 签名与安装）
  bundle-firefox.mjs     Firefox ESM 合并为外部脚本
  bump-version.mjs       自动版本号递增
tests/                   单元测试（storage / icons / bing-wallpaper / bump-version / bundle-firefox）
.github/workflows/       GitHub Actions CI 配置
```

## 5. 数据模型（存储结构）

存储主键：`homepage_data`

```json
{
  "schemaVersion": 2,
  "settings": {},
  "groups": [],
  "nodes": {},
  "backups": [],
  "lastUpdated": 0
}
```

**读写入口**：

| 操作 | 函数 | 文件 |
|------|------|------|
| 读取数据 | `loadData()` | [src/js/storage.js](src/js/storage.js) |
| 写入数据 | `saveData()` | [src/js/storage.js](src/js/storage.js) |
| 清空数据 | `clearData()` | [src/js/storage.js](src/js/storage.js) |
| 默认数据 | `defaultData()` | [src/js/storage.js](src/js/storage.js) |
| 持久化触发 | `persistData()`（UI 层入口，含指纹对比 + 备份） | [src/js/app.js](src/js/app.js) |
| 数据迁移 | `migrateData()` | [src/js/storage.js](src/js/storage.js) |

## 5.1 `groups`

- 结构：`{ id, name, order, nodes: string[] }`
- `nodes` 保存节点 ID 顺序。

**操作入口**：

| 操作 | 函数 / 位置 | 文件 |
|------|------------|------|
| 新增分组 | `btnAddGroup` 点击事件（内联逻辑） | [src/js/app.js](src/js/app.js) |
| 重命名分组 | `renameGroup(group)` | [src/js/app.js](src/js/app.js) |
| 删除分组 | `deleteGroup(group)` | [src/js/app.js](src/js/app.js) |
| 分组建模 | `groups` 数组 | `data.groups`（顶层字段） |

## 5.2 `nodes`

### item

```json
{
  "id": "itm_xxx",
  "type": "item",
  "title": "示例",
  "url": "https://example.com/",
  "iconType": "auto|upload|color|remote|letter",
  "iconData": "",
  "color": "",
  "titlePending": false,
  "iconPending": false,
  "createdAt": 0,
  "updatedAt": 0
}
```

### folder

```json
{
  "id": "fld_xxx",
  "type": "folder",
  "title": "新建文件夹",
  "children": ["itm_xxx", "itm_yyy"],
  "createdAt": 0,
  "updatedAt": 0
}
```

**操作入口**：

| 操作 | 函数 / 位置 | 文件 |
|------|------------|------|
| 新增卡片 | `openAddModal()` → 保存逻辑 | [src/js/app.js](src/js/app.js) |
| 编辑卡片 | `openEditModal(node)` | [src/js/app.js](src/js/app.js) |
| 删除节点 | `deleteNodes(ids)` | [src/js/app.js](src/js/app.js) |
| 创建文件夹（拖到卡片图标） | `handleDropOnTile()` 内的图标分支 | [src/js/app.js](src/js/app.js) |
| 解散文件夹 | `dissolveFolder(folderId)` | [src/js/app.js](src/js/app.js) |
| 打开文件夹覆盖层 | `openFolder(folderId)` | [src/js/app.js](src/js/app.js) |
| 关闭文件夹覆盖层 | `closeFolder()` | [src/js/app.js](src/js/app.js) |
| 节点存储 | `nodes` 对象（按 ID 索引） | `data.nodes`（顶层字段） |

## 5.3 `settings` 字段说明

- `language`: 界面语言（空 = 跟随系统）
- `showSearch`: 显示顶部搜索框
- `enableSearchEngine`: 保留字段（当前逻辑固定为 `true`）
- `searchEngineUrl`: 搜索引擎前缀
- `openMode`: `current|new|background`
- `fixedLayout`: 固定列数开关
- `fixedCols`: 固定列数
- `gridDensity`: `compact|standard|spacious`
- `fontSize`: 基础字体大小
- `tooltipEnabled`: 提示开关
- `emptyHintDisabled`: 空状态提示关闭
- `backgroundType`: `bing|color|gradient|custom`
- `backgroundColor`: 纯色背景值
- `backgroundGradient`: 渐变字符串
- `backgroundGradientA/B`: 渐变两色
- `backgroundCustom`: 自定义背景 DataURL
- `backgroundFade`: 保留字段（当前无单独行为）
- `backgroundOverlayStrength`: 图片背景遮罩强度
- `iconFetch`: 自动图标抓取
- `iconRetryAtSix`: 兼容字段（18 点重试）
- `iconRetryHour`: 重试小时（0~23 或空）
- `syncEnabled`: 是否启用服务器同步
- `maxBackups`: 最大备份数（0 代表不自动备份）
- `keyboardNav`: 键盘导航开关
- `lastActiveGroupId`: 上次激活分组
- `defaultGroupMode`: `last|fixed`
- `defaultGroupId`: 固定分组 ID
- `theme`: `system|light|dark`
- `lastSaveUrl/lastSaveTs/lastSaveToast`: popup 保存辅助字段
- `sidebarCollapsed`: 左侧栏压缩态
- `sidebarHidden`: 左侧栏隐藏态

## 5.4 其他存储键

| 存储键 | 存储位置 | 用途 | 读写入口 |
|--------|---------|------|---------|
| `homepage_icon_cache` | `chrome.storage.local` | 图标 dataURL 缓存（URL 维度 + site 根域维度） | `loadIconCache()` / `saveIconCache()`（[src/js/icons.js](src/js/icons.js)） |
| `homepage_bg_cache` | `chrome.storage.local` | Bing 背景缓存（按日期 key，6 小时 TTL） | `getCachedWallpaper()` / `setCachedWallpaper()`（[src/js/bing-wallpaper.js](src/js/bing-wallpaper.js)） |
| `homepage_save_log` | `chrome.storage.local` | Popup 保存操作日志 | popup.js 内读写 |
| `homepage_debug_log` | `localStorage` | 调试日志（仅 DEBUG 模式写入） | `homepageDebugLog()` / `homepageDebugEnv()` |

## 6. 关键流程

## 6.1 初始化

`init()` 流程（位于 [src/js/app.js](src/js/app.js)）：

1. 绑定 runtime 消息与 storage 监听。
2. 读取本地工作副本；启用同步后由同步引擎拉取、逐字段合并远端投影，不再比较 `storage.sync` 整包时间。
3. 执行去重修复（分组节点/文件夹子节点）（`deduplicateAll()` 在 [src/js/app.js](src/js/app.js)）。
4. 恢复上次分组、载入最近历史（`loadRecentHistory()` 在 [src/js/app.js](src/js/app.js)）。
5. 应用密度、主题、侧栏状态（`applyDensity()` / `applyTheme()` / `applySidebarState()`）。
6. 加载背景（Bing/本地设置）（`loadBackground()` 在 [src/js/app.js](src/js/app.js)）。
7. 尝试图标定时重试（`retryFailedIconsIfDue()` 在 [src/js/icons.js](src/js/icons.js)）。
8. 首次渲染（`render()` 在 [src/js/app.js](src/js/app.js)）。

## 6.2 持久化 `persistData()`

实现位置：[src/js/app.js](src/js/app.js)

- 保存前自动对比指纹（`computeDataFingerprint()`），必要时先生成备份快照（`pushBackup()`）。
- 始终保存到 `storage.local`（`saveData()` 在 [src/js/storage.js](src/js/storage.js)）。
- 若同步开启，变更由同步引擎进入 outbox（待发送队列），再上传同步投影。
- 写入后再次去重并二次保存（如有必要）。
- 返回 `{ ok, warning, err }`，由 UI 给出 toast。

## 6.3 删除与撤销

| 功能 | 函数 / 变量 | 位置 |
|------|------------|------|
| 删除节点（单个/批量） | `deleteNodes(ids)` | [src/js/app.js](src/js/app.js) |
| 删除分组 | `deleteGroup(group)` | [src/js/app.js](src/js/app.js) |
| 撤销删除 | `undoDelete()` | [src/js/app.js](src/js/app.js) |
| 待删除快照 | `pendingDeletion` | [src/js/app.js](src/js/app.js) |
| 撤销窗口时长 | `UNDO_TIMEOUT_MS` | [src/js/app.js](src/js/app.js) |

流程说明：
- 删除前会 `pushBackup()`（备份快照，[src/js/app.js](src/js/app.js)）。
- 删除后保留 `pendingDeletion` 快照，toast 显示"撤销"，可回滚。
- 撤销窗口：10 秒（`UNDO_TIMEOUT_MS = 10000`），超时后自动清除快照。

## 6.4 拖拽与文件夹规则

| 规则 | 实现位置 |
|------|---------|
| 鼠标拖拽开始/结束 | `handleCardDragStart` / `handleDropOnTile`（[src/js/app.js](src/js/app.js)） |
| 触摸长按拖拽 | `TOUCH_TILE_LONG_PRESS_MS`（3秒）+ touch 事件组（[src/js/app.js](src/js/app.js)） |
| 拖到卡片图标创建/加入文件夹 | `handleDropOnTile()` 内的 `droppedOnIcon` 分支（[src/js/app.js](src/js/app.js)） |
| 拖到卡片非图标区域插入 | 左右半区计算插入位置（`getInsertIndexFromTarget()`） |
| 文件夹解散 | `dissolveFolder(folderId)`（[src/js/app.js](src/js/app.js)） |
| 文件夹覆盖层 | `openFolder()` / `closeFolder()`（[src/js/app.js](src/js/app.js)） |
| 框选（鼠标拖拽选多个） | `handleBoxSelectStart` / `handleBoxSelectMove`（raf 节流） / `handleBoxSelectEnd` |

## 6.5 触摸交互

| 交互 | 常量 / 函数 | 位置 |
|------|------------|------|
| 卡片长按 3 秒进入拖拽 | `TOUCH_TILE_LONG_PRESS_MS` | [src/js/app.js](src/js/app.js) |
| 卡片触摸 1 秒弹上下文菜单 | `TOUCH_TILE_CONTEXT_MENU_MS` + `touchMenuState` | [src/js/app.js](src/js/app.js) |
| 分组长按 260ms 进入拖拽 | `TOUCH_GROUP_LONG_PRESS_MS` | [src/js/app.js](src/js/app.js) |

## 6.6 popup 保存当前页

实现位置：[src/popup.js](src/popup.js)

- 若设置为固定分组（`defaultGroupMode === "fixed"`），打开 popup 时直接保存并关闭窗口（[src/popup.js](src/popup.js)）。
- 否则展示当前标签页信息 + 分组选择，下发保存。
- 获取当前标签页：`getCurrentTab()`（含 `chrome.runtime.lastError` 检查）。
- 保存后优先向当前页面注入 toast（消息通信 + 内容脚本兜底）。
- 内容脚本：[src/js/content-toast.js](src/js/content-toast.js)（含 `__homepageToastInjected` 注入守卫）。
- 点击扩展图标时，弹窗会在三个操作项下方显示所有普通书签（含分组路径和 URL）；点击条目沿用 `settings.openMode` 打开。

## 7. 同步与配额策略

> **20.3+ 同步：** 仅使用 **自建 HTTP JSON 服务**；本机 `storage.local` 作为离线工作副本，联网后自动拉取、合并、重试。设置页支持同步间隔（分/时/天）、立即同步、同步包文件/剪贴板。详见 [docs/server-sync.md](docs/server-sync.md)。

### 自建同步服务（HTTP JSON）

```bash
# 本机隔离监听；未设置 Token 时只用于本机开发
HOST=127.0.0.1 PORT=8787 npm run sync-server
# 数据文件默认 ./data/homepage-sync-state.json

# 可选：加共享密钥（扩展 Token 需与 TOKEN 一致）
# TOKEN=dev-secret PORT=8787 npm run sync-server

# 扩展设置 → 启用同步
# 服务器 URL: http://127.0.0.1:8787
# Token: 可留空；仅当服务端设置了 TOKEN 时再填相同值
# 同步间隔: 默认 5 分钟；可选仅手动、1/5/15/30 分、1/6/12 时、1 天
```

远程服务器支持 HTTP 和 HTTPS；有证书时优先使用加密反向代理，无证书的测试环境可继续使用 HTTP。部署范围说明见[服务器同步](docs/server-sync.md)。墓碑永久保留，当前不执行按天数清理。

> **说明：** Token 在扩展侧始终可选。只有服务端用环境变量 `TOKEN=...` 启动时才会校验；`/health` 会返回 `authRequired: true/false`。



## 7.1 服务器同步与本地离线

- `storage.local` 是本机完整工作副本，服务器只保存同步投影。
- 启动时先加载本地数据，再由同步引擎通过 HTTP 拉取并合并，不再按 `lastUpdated` 选择 `storage.sync` 数据。
- 服务器不可用时保留本地修改，写入 outbox，恢复连接后自动重试。
- 备份、上传图标和自定义背景仍只保存在本机。

## 7.2 本地配额处理

| 场景 | 处理函数 | 位置 |
|------|---------|------|
| 本地写入 quota 错误逐级清理 | `handleQuotaError()` | [src/js/storage.js](src/js/storage.js) |

清理顺序：

1. 清理备份（`backups` 数组清空）
2. 清理上传图标（`iconType: upload` 改为 `auto`）
3. 清理自定义背景（`backgroundCustom` 清空）

服务器投影由 HTTP 服务校验大小和 hash；同步失败不会清空本机数据。

## 8. 图标与背景

## 8.1 favicon 候选顺序

实现位置：`getFaviconCandidates()`（[src/js/icons.js](src/js/icons.js)）

根据域名生成候选（优先级从高到低）：

- 特殊站点预设（如 Gmail/Google/OpenAI/ChatGPT，硬编码在 `SPECIAL_SITES`）
- 站点自身 `origin/favicon.ico`
- Google S2 favicon API（多种尺寸变体）
- DuckDuckGo 图标源

注意：Chrome 和 Safari/Firefox 的候选顺序略有不同（Safari/Firefox 优先站点自身 favicon.ico）。

## 8.2 图标缓存

实现位置：[src/js/icons.js](src/js/icons.js)

- **内存缓存**：`_iconCacheMemory`（首次 `loadIconCache()` 后常驻内存，避免渲染循环多次 IO）
- **持久化存储 key**：`homepage_icon_cache`（`chrome.storage.local`）
- **缓存维度**：URL 维度缓存 + `site:根域` 维度缓存（两套 key）
- **缓存格式**：dataURL（非远程 URL，确保离线秒开）
- **非 http(s) URL**：回退字母头像，并清理 URL 缓存
- **尺寸校验**：`probeImage()` 加载后验证 `naturalWidth/naturalHeight ≥ 16`，小于 16 像素的图标丢弃
- **批量刷新**：`refreshAllIcons()` 6 并发
- **预加载优化**：`preloadAllIcons()` 单次读取全部缓存，渲染时传 `preloadedCache` 参数

## 8.3 背景缓存

实现位置：[src/js/bing-wallpaper.js](src/js/bing-wallpaper.js)

- **存储 key**：`homepage_bg_cache`（`chrome.storage.local`）
- **缓存 key**：当日日期字符串（同日只请求一次）
- **TTL**：6 小时（`MAX_CACHE_AGE`）
- **三级降级**：Bing API 请求 → 读缓存 → 纯色背景
- **应用入口**：`loadBackground()`（[src/js/app.js](src/js/app.js)）

## 9. 设置、导入导出与备份

## 9.1 导出设置

实现位置：`openManualExportModal()`（[src/js/import-export.js](src/js/import-export.js)）

- 优先写剪贴板（`navigator.clipboard.writeText()`）。
- 失败时弹文本框手工复制（`showToast` 提示）。

## 9.2 导入设置

实现位置：`openImportModal()`（[src/js/import-export.js](src/js/import-export.js)）

支持三种策略：

- **覆盖所有（replace）**：直接替换数据对象。
- **合并现有（merge）**：
  - 节点按 ID 补缺。
  - 分组同 ID 同名 → 合并节点列表；同 ID 异名 → 自动改 ID 新建分组。
- **仅新增（add）**：已有 ID 跳过，不覆盖。

导入 JSON 仅检查 `schemaVersion`，不做严格 schema 校验。

## 9.3 批量导入网址

实现位置：`openImportUrlModal()`（[src/js/import-export.js](src/js/import-export.js)）

- 每行一个网址（取每行首 token，自动跳过空行和注释）。
- 可选择按 `http://` 或 `https://` 规范化导入。
- 统计并提示无效条目数。
- 导入后自动刷新图标。

## 9.4 备份管理

| 功能 | 实现位置 |
|------|---------|
| 打开备份面板 | `openBackupModal()`（[src/js/import-export.js](src/js/import-export.js)） |
| 创建备份快照 | `createBackupSnapshot()`（[src/js/storage.js](src/js/storage.js)） |
| 推入备份队列 | `pushBackup()`（[src/js/app.js](src/js/app.js)） |
| 自动备份触发 | `persistData()` 内的指纹比较（[src/js/app.js](src/js/app.js)） |
| 恢复备份 | `openBackupModal()` 内的 `.backup-restore` 点击处理（[src/js/import-export.js](src/js/import-export.js)） |
| 删除备份 | `openBackupModal()` 内的 `.backup-delete` 点击处理（[src/js/import-export.js](src/js/import-export.js)） |
| 最大备份数 | `maxBackups` 设置（0 = 不自动备份） |

## 10. 权限与外部请求

## 10.1 权限

| 权限 | 声明位置 | 用途 | 使用位置 |
|------|---------|------|---------|
| `storage` | Chrome / Firefox / Safari | 数据持久化（local + sync） | `storage.js` 全部读写操作 |
| `tabs` | Chrome / Firefox / Safari | Popup 获取当前标签页、后台取标题 | `popup.js` 的 `getCurrentTab()` |
| `activeTab` | Chrome / Firefox / Safari | 用户触发时临时访问当前标签页 | `popup.js` 保存时注入 toast |
| `history` | Chrome / Firefox（Safari 不声明，因 API 不支持） | 读取系统最近历史 | `app.js` 的 `loadRecentHistory()` |
| `tabs` | 三端 | Popup/后台打开链接；Safari 最近访问回退记录 | `popup.js` / `visit-history.js` |
| `scripting` | Chrome / Firefox MV3 / Safari | 注入内容脚本（toast 提示） | `popup.js` 保存后注入 `content-toast.js` |
| `<all_urls>` | Chrome / Firefox / Safari | favicon 抓取、内容脚本注入覆盖面 | `icons.js`、`content-toast.js` |

各浏览器 manifest：
- Chrome: [manifest.chrome.json](manifest.chrome.json)
- Firefox: [manifest.firefox.json](manifest.firefox.json)
- Safari: [manifest.safari.json](manifest.safari.json)

## 10.2 外部请求

| 请求源 | 地址 | 用途 | 代码位置 |
|--------|------|------|---------|
| Bing 壁纸 API | `https://www.bing.com/*` | 每日壁纸获取 | `bing-wallpaper.js` 的 `fetchBingWallpaper()` |
| Google S2 favicon | `https://www.google.com/s2/favicons` | favicon 抓取备选源 | `icons.js` 的 `getFaviconCandidates()` |
| DuckDuckGo 图标 | `https://icons.duckduckgo.com` | favicon 抓取备选源 | `icons.js` 的 `getFaviconCandidates()` |
| 目标站点 favicon | 各站点 `favicon.ico` | 站点自身图标（优先） | `icons.js` 的 `getFaviconCandidates()` |

CSP 配置：`connect-src * https: http:`（允许任意 favicon 源和 Bing API）。

## 11. 构建与发布

补充文档：

- Safari 专项说明见 [Safari说明.md](/Users/x/code/homepage/Safari说明.md)

## 11.1 前置条件

- Node.js（用于脚本）
- Bash（`npm run build` 调用 `scripts/build.sh`）
- zip 工具（`build.sh` 使用 `zip`）
- macOS 构建 Safari 宿主 App 时需安装 Xcode（使用 `xcrun safari-web-extension-converter` 与 `xcodebuild`）

## 11.2 构建命令

```bash
npm run build
```

或使用 `bash dist/build-macos.command`。两者默认只打包：生成 `dist/chrome.zip`、`dist/firefox.zip`、`dist/firefox.xpi`、`dist/safari.zip` 及对应扩展目录，不安装、不注册、不打开或退出浏览器。构建时版本递增，`SKIP_BUMP=1` 可重建同一版本。

**原生安装是独立操作**：只有明确要安装、且已自行退出 Safari 时，才运行 `NO_PAUSE=1 bash dist/build-macos.command --install`。Safari 仍在运行时脚本拒绝安装。普通窗口和无痕窗口一视同仁，不需要也不会读取窗口内容。扩展数据备份不能恢复浏览器会话。

## 11.3 Firefox 特别说明

Firefox 使用 Manifest V3。由于 Firefox 扩展 CSP 对 ESM 模块加载有限制，新标签页按钮点击无响应通常是脚本未执行。当前实现已采用：

- `scripts/bundle-firefox.mjs` 把多个 ESM 模块（`shared-utils.js` / `data-utils.js` / `storage.js` / `icons.js` / `bing-wallpaper.js` / `app.js`）合并为单一外部脚本 `dist/firefox/js/app.ff.js`
- 把 `newtab.html` 的模块脚本标签替换为普通 `<script src="js/app.ff.js">`
- CSP 保持 `script-src 'self'`，无需内联脚本哈希
- 构建时对真实模块图做 **经典脚本语法校验**（`vm.Script`），残留 `import`/`export` 或全局重名会导致构建失败

**重要：必须加载构建产物 `dist/firefox`，不要直接加载 `src/`。** 源码是 ESM；Firefox 新标签页需要的是打包后的 `app.ff.js`。

发布与调试均应以 `dist/firefox` 目录为准加载扩展。

### bundle-firefox.mjs 核心函数

| 函数 | 位置 | 作用 |
|------|------|------|
| `stripImports(code)` | [scripts/bundle-firefox.mjs](scripts/bundle-firefox.mjs) | 移除 ESM import 语句 |
| `stripExports(code)` | [scripts/bundle-firefox.mjs](scripts/bundle-firefox.mjs) | 移除 ESM export 语句 |
| `bundle()` | [scripts/bundle-firefox.mjs](scripts/bundle-firefox.mjs) | 按列表顺序合并多模块为单一文件 |
| `patchHtml()` | [scripts/bundle-firefox.mjs](scripts/bundle-firefox.mjs) | 替换 HTML 中模块脚本标签为普通脚本标签（幂等） |

## 12. 安装方式

## 12.1 Chrome

1. 打开 `chrome://extensions/`
2. 开启开发者模式
3. 加载已解压的扩展程序 -> 选择 `dist/chrome`

## 12.2 Firefox

1. 打开 `about:debugging#/runtime/this-firefox`
2. 临时载入附加组件 -> 选择 `dist/firefox/manifest.json`

## 12.3 Safari

1. 默认构建无需退出浏览器，也不会更新已安装应用。
2. 需要安装新版时，请先保存需要保留的内容，再自行决定何时退出 Safari。
3. 明确安装后运行 `NO_PAUSE=1 bash dist/build-macos.command --install`。
4. 在 Safari 的“设置 -> 高级”开启开发菜单后，到“开发 -> 扩展”里启用对应扩展
5. Safari **无法**读取系统浏览历史（WebExtensions history API 不支持）。历史分组显示扩展自建的「最近访问」：请先在 Safari 正常浏览网页，再打开新标签页查看
6. Safari 请到「设置 → 扩展」确认「我的首页」已启用，且「网站」权限里「对于其他网站」为允许（用于图标与内容脚本）

## 13. 调试入口

调试接口仅在 `DEBUG` 全局变量为 `true` 的开发构建中暴露，生产构建不可用。定义位置：[src/js/app.js](src/js/app.js)

- `window.homepageDebugLog()`：读取调试日志（localStorage 存储）。
- `window.homepageDebugEnv()`：查看 runtime 信息与本地存储占用。
- `localStorage.setItem("homepage_debug_persist", "1")`：开启持久化校验日志（调试模式下 persist 后自动回读验证）。
- Popup 保存日志键：`homepage_save_log`（`chrome.storage.local`）。

如需临时启用调试接口，可在控制台执行：`DEBUG = true; location.reload()` 不生效（脚本加载时即判断），需自行在 `src/js/app.js` 顶部添加 `const DEBUG = true;` 后重新构建。

## 14. 已知限制（当前代码行为）

- `enableSearchEngine`、`backgroundFade` 为保留字段，当前逻辑未单独使用。
- 设置面板"隐藏分组"绑定的是 `sidebarHidden`，而顶部"收起"按钮操作的是 `sidebarCollapsed`，两者是不同状态。
- 导入 JSON 仅做 `repairHomepageData` 防御性修复 + 节点 URL 协议白名单，不做完整 schema 校验。
- 搜索框回车/按钮始终新页搜索，不受 `openMode` 影响。
- 调试接口（`homepageDebugLog` / `homepageDebugEnv`）在生产构建中不可用，需手动开启 `DEBUG`。
- **Firefox 版必须加载 `dist/firefox`（打包后的 `app.ff.js`）**；直接加载 `src/` 的 ESM 在 Firefox 扩展 CSP 下不可用。
- **Safari 不支持 WebExtensions `history` API**（平台限制）。本扩展在 Safari 使用「最近访问」回退：用 `tabs` 事件记录你浏览过的 http(s) 页面，显示在历史分组。**不是**系统完整浏览历史；需先在 Safari 打开一些网页后才会有数据。
- 图标缓存存储为 dataURL 时体积较大；三端已声明 `unlimitedStorage` 降低 local 配额压力；同步存储仍会触发裁剪（上传图标改为自动）。
- 同步开启时，若远端 key 为空，**不会**用伪造默认数据覆盖本地（`loadDataFromArea` 返回 `null`）。
- 非完整语言包（ja/ko/de/fr/es 等）会回退合并到 `en`/`zh-CN`，界面不会出现大量 raw key。
- 已有自动化测试：`tests/` 覆盖 storage/icons/bing-wallpaper/bump-version/bundle-firefox/data-utils；通过 `npm test` 运行；GitHub Actions CI 自动执行 `npm run check` + `npm test` + `SKIP_BUMP=1 npm run build`。

## 15. 版本策略

每轮修改按全局规则 **+0.0.1**，各段满十进一，例如 `0.0.9 → 0.1.0`、`0.9.9 → 1.0.0`。旧两段版本补零后递增，本轮为 `25.9 → 25.9.1`。

[scripts/bump-version.mjs](scripts/bump-version.mjs) 以 `package.json` 为输入，统一更新 `VERSION`、包、锁文件和三端清单。Safari（苹果浏览器）的营销版本由构建同步，内部构建号由同一版本换算。构建默认递增版本，重复验证使用 `SKIP_BUMP=1`，避免同一轮重复递增。

## 16. 开发者地图（功能 → 代码位置速查）

> 帮助快速定位功能对应的代码位置，便于二次开发。

### 16.1 应用入口与初始化

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| 新标签页入口 HTML | [src/newtab.html](src/newtab.html) | `<script type="module" src="js/app.js">` |
| 加载失败兜底提示 | [src/js/error-bootstrap.js](src/js/error-bootstrap.js) | 内联于 `<head>`，检测 ESM 加载失败 |
| Popup 入口 HTML | [src/popup.html](src/popup.html) | `<script type="module" src="popup.js">` |
| 应用初始化 | [src/js/app.js](src/js/app.js) | `init()`（文件末尾自执行） |
| 初始渲染流程 | [src/js/app.js](src/js/app.js) | `init()` 内的串行步骤 |

### 16.2 状态与数据

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| 全局状态变量 | [src/js/app.js](src/js/app.js) | `let data`、`let state`（文件顶部） |
| 数据默认值 | [src/js/storage.js](src/js/storage.js) | `DEFAULT_SETTINGS`、`defaultData()` |
| 数据读写封装 | [src/js/storage.js](src/js/storage.js) | `loadData()` / `saveData()` / `clearData()` |
| 本地 vs 同步存储 | [src/js/storage.js](src/js/storage.js) | `loadData()` 内的 lastUpdated 比较策略 |
| 数据迁移框架 | [src/js/storage.js](src/js/storage.js) | `migrateData()` + `MIGRATIONS` 注册表 |
| 配额与降级 | [src/js/storage.js](src/js/storage.js) | `handleQuotaError()` 逐级清理 |
| 同步数据清洗 | [src/js/storage.js](src/js/storage.js) | `sanitizeForSync()` |
| 持久化写入 | [src/js/app.js](src/js/app.js) | `persistData()`（指纹对比 + 备份 + 二次去重） |
| 备份与恢复 | [src/js/app.js](src/js/app.js) | `pushBackup()` / `restoreBackup()` / `createBackupSnapshot()` |

### 16.3 渲染与界面

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| 主渲染函数 | [src/js/app.js](src/js/app.js) | `render()`（清空 + 重渲染分组栏 + 网格） |
| 网格卡片渲染 | [src/js/app.js](src/js/app.js) | `renderCard()`（item/folder/history 三种类型） |
| 分组侧栏渲染 | [src/js/app.js](src/js/app.js) | `renderGroups()` |
| 主题与密度应用 | [src/js/app.js](src/js/app.js) | `applyTheme()` / `applyDensity()` / `applyFontSize()` |
| 背景设置 | [src/js/app.js](src/js/app.js) | `setBackground()`（CSS.escape + 白名单，防 XSS） |
| 搜索过滤 | [src/js/app.js](src/js/app.js) | `searchInput` 事件 + `render()` 过滤 |

### 16.4 拖拽与文件夹

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| 鼠标拖拽 | [src/js/app.js](src/js/app.js) | `handleCardDragStart` / `handleDropOnTile` |
| 触摸长按拖拽 | [src/js/app.js](src/js/app.js) | `TOUCH_TILE_LONG_PRESS_MS`（3秒）+ touch 事件组 |
| 分组长按拖拽 | [src/js/app.js](src/js/app.js) | `TOUCH_GROUP_LONG_PRESS_MS`（260ms） |
| 触摸上下文菜单 | [src/js/app.js](src/js/app.js) | `touchMenuState` + `TOUCH_TILE_CONTEXT_MENU_MS`（1秒） |
| 框选（鼠标拖拽选多个） | [src/js/app.js](src/js/app.js) | `handleBoxSelectStart` / `handleBoxSelectMove`（raf 节流） / `handleBoxSelectEnd` |
| 文件夹创建（拖到图标） | [src/js/app.js](src/js/app.js) | `handleDropOnTile()` 内的 `droppedOnIcon` 分支 |
| 文件夹解散 | [src/js/app.js](src/js/app.js) | `dissolveFolder(folderId)` |
| 文件夹覆盖层 | [src/js/app.js](src/js/app.js) | `openFolder()` / `closeFolder()` |

### 16.5 模态框与设置

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| 模态框模板 | [src/js/app.js](src/js/app.js) | `openModal()` + `document.createElement` 安全渲染 |
| 添加/编辑卡片 | [src/js/app.js](src/js/app.js) | `openAddModal()` / `openEditModal(node)` |
| 设置面板 | [src/js/app.js](src/js/app.js) | `openSettingsModal()` + `renderSettingsContent()` |
| 导入导出 | [src/js/import-export.js](src/js/import-export.js) | `openManualExportModal()` / `openImportModal()` 三种策略 |
| 批量导入网址 | [src/js/import-export.js](src/js/import-export.js) | `openImportUrlModal()` |
| 备份管理 | [src/js/import-export.js](src/js/import-export.js) | `openBackupModal()` |
| 删除与撤销 | [src/js/app.js](src/js/app.js) | `deleteNodes()` / `undoDelete()` + `UNDO_TIMEOUT_MS`（10秒） |
| 批量删除 | [src/js/app.js](src/js/app.js) | `btnBatchDelete` 点击事件 |

### 16.6 图标系统

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| favicon 候选生成 | [src/js/icons.js](src/js/icons.js) | `getFaviconCandidates()`（按浏览器排列优先级） |
| 图标缓存（dataURL） | [src/js/icons.js](src/js/icons.js) | `_iconCacheMemory` + `loadIconCache()` / `saveIconCache()` |
| 图标加载与尺寸校验 | [src/js/icons.js](src/js/icons.js) | `probeImage()`（≥16x16 才接受） |
| 预加载缓存 | [src/js/icons.js](src/js/icons.js) | `preloadAllIcons()`（单次读取，避免渲染循环多次 IO） |
| 批量刷新图标 | [src/js/icons.js](src/js/icons.js) | `refreshAllIcons()`（6 并发） |
| 失败重试调度 | [src/js/icons.js](src/js/icons.js) | `retryFailedIconsIfDue()` + `iconRetryHour` 设置 |
| 字母头像生成 | [src/js/icons.js](src/js/icons.js) | `generateLetterIcon()` / `generateColorIcon()` |
| 图标展示入口 | [src/js/icons.js](src/js/icons.js) | `resolveIcon()`（带 preloadedCache 参数优化性能） |

### 16.7 Bing 每日背景

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| 获取每日壁纸 | [src/js/bing-wallpaper.js](src/js/bing-wallpaper.js) | `fetchBingWallpaper()` |
| 背景缓存策略 | [src/js/bing-wallpaper.js](src/js/bing-wallpaper.js) | `BING_CACHE_KEY`（同日 key）+ `MAX_CACHE_AGE`（6 小时） |
| 缓存读写 | [src/js/bing-wallpaper.js](src/js/bing-wallpaper.js) | `getCachedWallpaper()` / `setCachedWallpaper()` |
| 失败回退 | [src/js/app.js](src/js/app.js) | `loadBackground()` 内的三级降级（Bing → 缓存 → 纯色） |

### 16.8 国际化

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| 语言列表（设置用） | [src/js/app-i18n.js](src/js/app-i18n.js) | `APP_SUPPORTED_LANGUAGES`（8 种） |
| 翻译函数 | [src/js/app-i18n.js](src/js/app-i18n.js) | `translateAppText()`，缓存静态字典，支持翻译回退 |
| 语言检测 | [src/js/storage.js](src/js/storage.js) | `detectPreferredLanguage()` |
| 存储侧语言列表 | [src/js/storage.js](src/js/storage.js) | `SUPPORTED_LANGUAGES`、`STORAGE_SUPPORTED_LANGUAGES` |

### 16.9 Popup 与内容脚本

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| Popup 主逻辑 | [src/popup.js](src/popup.js) | `init()` + 保存当前页到分组 |
| Popup 获取当前标签页 | [src/popup.js](src/popup.js) | `getCurrentTab()`（含 lastError 检查） |
| 固定分组自动保存 | [src/popup.js](src/popup.js) | `defaultGroupMode === "fixed"` 时自动关闭 |
| 页面内 Toast | [src/js/content-toast.js](src/js/content-toast.js) | `showToast()` + `onMessage` 监听 + 注入守卫 |
| Toast 注入守卫 | [src/js/content-toast.js](src/js/content-toast.js) | `window.__homepageToastInjected` |

### 16.10 历史页

| 功能 | 文件 | 关键函数/位置 |
|------|------|-------------|
| 读取最近历史 | [src/js/app.js](src/js/app.js) | `loadRecentHistory()`（7天/24条/URL去重） |
| 历史项添加到快捷 | [src/js/app.js](src/js/app.js) | `addHistoryItemToShortcuts()` |
| Safari 兼容（无 history 权限） | 运行时自动降级 | 空列表不报错 |

### 16.11 构建系统

| 功能 | 文件 | 关键位置 |
|------|------|---------|
| 主构建脚本 | [scripts/build.sh](scripts/build.sh) | 复制资源 + 写 manifest + 打包 + Safari 转换 + 签名 |
| 版本号自增 | [scripts/bump-version.mjs](scripts/bump-version.mjs) | `bumpVersion()`（满十进一） |
| 构建入口 | [package.json](package.json) | `npm run build` → `bash scripts/build.sh` |
| macOS 一键入口 | [scripts/build-macos.command](scripts/build-macos.command) | 默认仅打包；显式安装时才走原生构建链 |
| Firefox ESM 打包 | [scripts/bundle-firefox.mjs](scripts/bundle-firefox.mjs) | `bundle()` 合并 + `patchHtml()` 替换脚本标签 |
| Chrome 构建 | [scripts/build.sh](scripts/build.sh) | `build_chrome` 函数 |
| Firefox 构建 | [scripts/build.sh](scripts/build.sh) | `build_firefox` 函数 + 调 bundle-firefox.mjs |
| Safari 构建 | [scripts/build.sh](scripts/build.sh) | 扩展打包；显式安装入口另行调用 `build_safari_project` |
| Safari Info.plist 补丁 | [scripts/build.sh](scripts/build.sh) | `fix_safari_extension_info_plist`（加 SFSafariWebsiteAccess） |
| Safari 安装后登记 | [scripts/build-macos.command](scripts/build-macos.command) | 仅显式安装后执行 |

### 16.12 安全防护

| 功能 | 文件 | 关键位置 |
|------|------|---------|
| XSS：模态框安全渲染 | [src/js/app.js](src/js/app.js) | 统一用 `document.createElement` + `textContent` |
| XSS：背景样式转义 | [src/js/app.js](src/js/app.js) | `setBackground()` 使用 `CSS.escape()` + 白名单 |
| XSS：用户数据进入 DOM | 全部渲染路径 | 标题/URL 均经 `textContent` 或 `setAttribute` |
| 内容脚本重复注入 | [src/js/content-toast.js](src/js/content-toast.js) | `window.__homepageToastInjected` 守卫 |
| 错误引导脚本重复注入 | [src/js/error-bootstrap.js](src/js/error-bootstrap.js) | `window.__homepageErrorBootstrapInjected` 守卫 |
| 调试接口生产隐藏 | [src/js/app.js](src/js/app.js) | `if (typeof DEBUG !== "undefined" && DEBUG)` |
| chrome API 错误检查 | [src/popup.js](src/popup.js) | `chrome.runtime.lastError` 检查 |
| 存储读取重试（Safari） | [src/js/storage.js](src/js/storage.js) | `storageGet()` 3 次重试 + 递增间隔 |

### 16.13 测试与 CI（持续集成）

| 入口 | 覆盖范围 |
|------|----------|
| `npm run check` | Biome（代码检查工具）：格式、静态检查、导入排序 |
| `npm test` | 数据修复、存储、图标、历史、同步投影与合并、设置/位置时钟、HTTP 服务与网络重试、构建和 Safari 脚本 |
| [tests/sync-server-isolation.test.js](tests/sync-server-isolation.test.js) | 占用端口时禁止误连已有服务、动态端口与子进程退出 |
| [tests/app-ui.test.js](tests/app-ui.test.js) | 语言切换/回退、模板转义、异步按钮防重复提交 |
| `npm run test:browser-smoke` | Chrome / Firefox 临时配置：设置、语言落盘、新增、删除、撤销、刷新恢复；全程使用合成数据 |
| `npm run test:browser-smoke -- chrome` | 只运行 Chrome；可用 `CHROME_E2E_BINARY` 指定测试浏览器路径 |
| `npm run test:browser-smoke -- firefox` | 只运行 Firefox；可用 `FIREFOX_E2E_BINARY` 指定开发者版路径 |
| `npm run test:sync-e2e` | 既有跨浏览器同步专项流程，会使用配置的远程测试端点与存储快照；与隔离冒烟入口独立 |
| [dist/run-build.command](dist/run-build.command) | macOS（苹果桌面系统）三端打包、Safari 原生构建、签名、数据保护和安装 |

浏览器冒烟测试需先构建 `dist/chrome` 和 `dist/firefox`；测试缺少浏览器会明确失败，不会静默跳过。Chrome 必须使用 Chrome for Testing（测试版浏览器）或 Chromium（开源浏览器），普通发行版会在启动检查时明确拒绝；脚本记录实际版本与可执行文件路径。持续集成先解析官方测试版的完整版本号，再交给安装步骤，不能把普通 `stable` 通道误当成测试版。测试只修改临时扩展副本，不读取日常浏览器配置或真实同步端点，不做网络依赖下载。Firefox 使用开发者版以加载临时未签名扩展，并固定无界面模式；macOS 与 Linux 下等待整个测试进程组退出后才删除临时配置。

[CI 工作流](.github/workflows/ci.yml) 在推送/合并请求时执行检查、单元与集成测试、三端扩展包构建和 Chrome 冒烟测试。Firefox 本机冒烟、Safari 原生签名/新标签页运行仍属于专项验证，不能由 ZIP（压缩包）构建结果推断。
