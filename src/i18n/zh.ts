/**
 * 中文（默认语言）字典。`en.ts` must mirror these keys exactly —
 * `MessageKey = keyof typeof zh` is the single source of truth for type safety.
 */
export const zh = {
  /* — meta — */
  'meta.siteName': '静态空洞的观测站',
  'meta.title': '静态空洞的观测站',
  'meta.description':
    '静态空洞的观测站 —— 一座用圆角、毛玻璃、灰阶与克莱因蓝搭建的观测台。Astro 7 + Svelte 5 islands 的博客界面组件库。',
  'boot.loading': '正在加载',

  /* — 导航 — */
  'nav.observe': '观测',
  'nav.articles': '记录',
  'nav.archive': '归档',
  'nav.about': '关于',
  'nav.beacon': '信标',
  'nav.label': '主导航',
  'nav.caption': '导航',
  'nav.dateLabel': '按日期导航',
  'nav.open': '展开导航',
  'nav.close': '收起导航',

  /* — 最近记录 — */
  'records.metaTitle': '最近记录 · 静态空洞的观测站',
  'records.metaDescription': '静态空洞观测站的最近记录：最新五条信号。更早的全部记录收在归档页中。',
  'records.title': '最近记录',
  'records.statCount': '记录',
  'records.statLatest': '最新一次记录',
  'records.recentAria': '最近的五条记录',
  'records.navLabel': '按日期浏览最近记录',
  'records.emptyBefore': '还没有记录。往 ',
  'records.emptyAfter': ' 里放一份 Markdown 就会出现。',
  'records.archiveLabel': '记录归档',
  'records.viewAll': '查看全部 {count} 条记录',
  'records.readingTime': '约 {minutes} 分钟',

  /* — 记录归档 — */
  'archive.metaTitle': '记录归档 · 静态空洞的观测站',
  'archive.metaDescription':
    '静态空洞观测站的全部记录：按时间顺序归档的观测日志，每条记录的文本都被换算成一张独一无二的信号地形。',
  'archive.title': '记录归档',
  'archive.statCount': '记录',
  'archive.statYears': '年份',
  'archive.statLatest': '最新一次记录',
  'archive.navLabel': '按月份浏览记录归档',
  'archive.timelineAria': '按时间顺序排列的全部记录',
  'archive.emptyBefore': '归档里还没有记录。往 ',
  'archive.emptyAfter': ' 里放一份 Markdown 就会出现。',

  /* — 记录索引（归档 · 多维筛选） — */
  'index.metaTitle': '记录索引 · 静态空洞的观测站',
  'index.metaDescription':
    '静态空洞观测站的记录索引：不走时间线，而是按分类、标签与年份筛选全部记录，并按发布时间、修订时间或阅读时长重新排序。',
  'index.title': '记录索引',
  'index.statCount': '记录',
  'index.statCategories': '分类',
  'index.statTags': '标签',
  'index.toArchive': '按时间归档',
  'index.toIndex': '记录索引',
  'index.navLabel': '选择记录的排序方式',
  'index.navCaption': '排序',
  'index.sortLatest': '最新发布',
  'index.sortEarliest': '最早发布',
  'index.sortUpdated': '最近修订',
  'index.sortShortest': '阅读最短',
  'index.sortLongest': '阅读最长',
  'index.filterCategory': '分类',
  'index.filterSubcategory': '子类',
  'index.filterTag': '标签',
  'index.filterYear': '年份',
  'index.all': '全部',
  'index.reset': '清空筛选',
  'index.count': '显示 {shown} / {total} 条',
  'index.listAria': '筛选并排序后的记录列表',
  'index.toolsAria': '筛选条件',
  'index.emptyTitle': '没有符合条件的记录',
  'index.emptyHint': '减少一两个筛选条件，或清空后重新挑选。',
  'index.revised': '修订',
  'index.revisedOn': '修订于 {date}',
  'index.reading': '约 {minutes} 分钟',

  /* — 关于页 — */
  'about.metaTitle': '关于 · 静态空洞的观测站',
  'about.metaDescription':
    '关于静态空洞的观测站：台站由静态空洞一人值守，并附上由全部记录实时汇总的观测参数与接收频段。',
  'about.title': '关于',
  'about.eyebrow': '台站档案 · STATION FILE',
  'about.statMaster': '站长',
  'about.statFounded': '建站',
  'about.statStatus': '状态',
  'about.statusObserving': '观测中',
  'about.sectionLog': '站志',
  'about.sectionParams': '观测参数',
  'about.sectionBands': '接收频段',
  'about.navLabel': '浏览关于页各节',
  'about.readingsAria': '由全部记录汇总的观测参数',
  'about.paramsRecords': '记录',
  'about.paramsChars': '累计字数',
  'about.paramsReading': '累积预估时长',
  'about.paramsFirst': '首条记录',
  'about.paramsReadingValue': '约 {minutes} 分钟',
  'about.bandsAria': '按栏目汇总的接收频段',
  'about.channelsAria': '站外信道',
  'about.channelCopy': '复制 {label}',
  'about.channelCopied': '{label} 已复制',
  'about.channelCopyPrompt': '请手动复制 {label} 号：',
  'about.channelCopyFailed': '复制失败，请手动复制号码',
  'about.copiedShort': '已复制',
  'about.uncategorized': '未分类',
  'about.bandsEmpty': '还没有记录，频段暂空。',

  /* — 信标页 — */
  'beacon.metaTitle': '信标 · 静态空洞的观测站',
  'beacon.metaDescription':
    '静态空洞观测站的信标阵列：三维等高线测图上的三角面线框信标，各自指向一座站外站点。',
  'beacon.title': '信标',
  'beacon.eyebrow': '信标阵列 · BEACON ARRAY',
  'beacon.lead': '信标沿测区的等高线而立，每一座都指向一处站外站点。它们替观测站把天线伸得更远，在各自的频段里安静地亮着。',
  'beacon.navLabel': '移动镜头到信标',
  'beacon.external': '打开站点',

  /* — 记录阅读页 — */
  'article.tocLabel': '记录目录',
  'article.coverAria': '记录封面',
  'article.back': '记录归档',
  'article.tagsAria': '标签',
  'article.metaPublished': '发布',
  'article.metaUpdated': '修订',
  'article.metaReading': '阅读',
  'article.metaSections': '章节',
  'article.readingTime': '约 {minutes} 分钟',
  'article.sectionCount': '{count} 节',
  'article.cue': '向下滚动 · 进入正文',
  'article.cueSections': '{count} 节',
  'article.bodyLabel': 'BODY SIGNAL · 正文',
  'article.bodyCount': '{count} 节',
  'article.sectionFallback': '第 {n} 节',
  'article.sectionJumpAria': '章节跳转',
  'article.sectionAria': '第 {n} 节：{title}',
  'article.pagerAria': '记录导航',
  'article.newer': '较新一篇',
  'article.older': '较早一篇',
  'article.bodyFallback': '正文',
  'article.untranslatedNotice': '这篇记录的英文版尚未完成，以下为中文原文。',

  /* — Hero — */
  'hero.display': 'OBSERVATORY',
  'hero.subtitle': '静态空洞的观测站',
  'hero.enter': '进入',

  /* — 首页三维线框望远镜 — */
  'model.badge': 'RT-65 · 三角面线框阵列',
  'model.points': '顶点',
  'model.triangles': '三角面',
  'model.reset': '重置视角',
  'model.export': '导出 OBJ',
  'model.exported': '已导出纯顶点与三角面的 OBJ 模型',
  'model.scrollHint': '滚轮滑动 · 平滑驱动方位与俯仰',
  'model.progress': '望远镜转动进程',
  'stage.recorderLabel': '开盘式磁带记录仪三维线框模型，两个卷盘缓慢转动。',
  'stage.cassetteLabel': '磁带三维线框模型。',
  'stage.calabiLabel':
    '卡拉比–丘流形三维线框模型：五次超曲面切片投影到三维，缓慢自转，并在四维投影之间轻轻摆动。',
  'stage.theodoliteLabel': '经纬仪三维线框模型：架在三脚架上的仪器缓慢水平转动，望远镜上下俯仰。',
  'stage.terrainLabel': '记录信号地形的三维线框模型，只显示顶点和三角形棱线。',
  'stage.beaconLabel':
    '信标阵列三维等高线地图：三角面框信标立在等高线上，蓝色光束从顶端升起。',

  /* — 首页信号等高线（记录入口）— */
  'signals.eyebrow': '信号地形 · 按创建时间排序',
  'signals.title': '最新信号',
  'signals.latest': '最新',
  'signals.open': '读取',
  'signals.archive': '更早的记录',
  'signals.note': '地形由记录文本计算生成',

  /* — 自定义光标 — */
  'cursor.locator': '定位',
  'cursor.action.open': '打开',
  'cursor.action.enter': '进入',
  'cursor.action.menu': '打开菜单',
  'cursor.action.section': '跳转',
  'cursor.action.signal': '读取信号',
  'cursor.action.toggle': '切换',
  'cursor.action.select': '选择',
  'cursor.action.beacon': '聚焦信标',

  /* — 无障碍 — */
  'a11y.skip': '跳过导航，进入正文',
  'a11y.opensInNewTab': '（在新窗口打开）',
  'a11y.quickMenu': '快捷菜单',
  'a11y.scrollArea': '可滚动区域',
  'a11y.menu': '导航菜单',
  'a11y.tools': '站点工具',
  'a11y.viewPost': '查看',
  'a11y.close': '关闭',

  /* — 侧栏工具列 — */
  'rail.tools.theme': '昼夜',
  'rail.tools.lang': '语言',
  'rail.tools.langShort': 'EN',
  'rail.tools.langToEn': '切换到英文',
  'rail.tools.langToZh': '切换到中文',
  'rail.tools.search': '检索',
  'rail.tools.github': 'GitHub 仓库',

  /* — 检索 — */
  'search.title': '检索记录',
  'search.placeholder': '输入标题、标签或关键词',
  'search.empty': '输入关键词开始检索',
  'search.loading': '正在读取检索索引…',
  'search.failed': '索引读取失败，请稍后再试',
  'search.noResults': '没有匹配的记录',
  'search.resultCount': '找到 {count} 条记录',
  'search.close': '关闭检索',

  /* — 顶栏 — */
  'topbar.menu': '导航菜单',
  'topbar.links.kit': '组件档案',
  'topbar.links.tokens': '令牌墙',
  'topbar.links.rss': 'RSS',

  /* — 展示面板 — */
  'panel.region': '观测样本',
  'panel.title': '观测样本',
  'panel.copy': '复制本页链接',
  'panel.copyDone': '链接已复制',
  'panel.copyPrompt': '请手动复制本页链接：',
  'panel.density': '布局密度',
  'panel.densityCompact': '紧凑',
  'panel.densityComfy': '宽松',
  'panel.empty': '暂时没有观测样本',
  'panel.toggleHint': '折叠或展开面板内容',

  /* — 快捷菜单 — */
  'menu.title': '快捷菜单',
  'menu.copyLink': '复制本页链接',
  'menu.theme': '切换主题',
  'menu.lang': '切换语言',
  'menu.rss': '订阅 RSS',
  'menu.top': '回到顶部',

  /* — 播报 / 提示 — */
  'toast.copied': '链接已复制',
  'toast.copyFailed': '复制失败，请手动复制地址栏链接',
  'toast.theme.paper': '已切换到浅色主题',
  'toast.theme.void': '已切换到暗色主题',
  'toast.locale.zh': '界面语言已切换为中文',
  'toast.locale.en': '语言已切换为 English',
  'toast.density.comfy': '布局密度：宽松',
  'toast.density.compact': '布局密度：紧凑',
} as const;

export type ZhMessages = typeof zh;
export type MessageKey = keyof ZhMessages;
