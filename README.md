# 巴菲特致股东信本地化资料库

沃伦·巴菲特致伯克希尔·哈撒韦股东信的双语资料库网站。收录 **1965–2024 年，共 60 封**，每封信含英文原文与中文译文，纯静态、可离线阅读、可一键部署到 Cloudflare Pages。

- 首页：年份索引、年代筛选、收录状态筛选、跳转年份、全文搜索
- 阅读页：默认英文，可切换中文/双栏（逐段行内对齐）、章节目录、字号调节
- 内容：全部存放在仓库内，阅读时不请求任何第三方站点

## 目录结构

```text
buffett-letters-site/
├── content/                 生成的本地资料库（构建产物，已提交）
│   └── 1965/
│       ├── en.md            英文原文（带 YAML 头，记录来源与版本）
│       ├── zh.md            中文译文（带 YAML 头，记录译者与校译）
│       └── letter.json      段落对齐数据，阅读页使用
├── data/
│   ├── letters.json         年份索引元数据
│   └── search.json          段落级全文检索索引
├── site/                    站点源码（HTML / CSS / JS）
│   ├── index.html
│   ├── reader.html
│   ├── help.html
│   ├── app.js
│   ├── styles.css
│   └── assets/marked.min.js
├── scripts/
│   ├── build_letters.py     对照稿 → content/ + data/
│   ├── build_site.py        组装 dist/
│   └── extract/             原始 HTML / PDF → Markdown 的转换工具（备用）
└── dist/                    部署产物（Cloudflare Pages 的 Output directory）
```

## 内容来源

| 项目 | 来源 |
|:---|:---|
| 英文原文 | 伯克希尔官方档案 `berkshirehathaway.com/letters/`，以及项目内对照稿的英文部分 |
| 中文译文 | 项目内本地对照稿，译者「芒格书院共读群友」，逐年在文件头记录整理者与校译者 |
| 1965–1976 | 官方站点未提供，采用项目内整理稿，文件头注明来源 |

每封信的文件头（YAML front matter）与阅读页的「来源与版本信息」卡片都会记录：财年、原始发布日期、英文来源、中文译者、整理与校译、是否完整收录、表格处理方式、最后更新时间。

## 构建

无需任何第三方依赖，只需要 Python 3。

```bash
# 1. 从对照稿生成 content/ 与 data/
python3 scripts/build_letters.py \
  --src "/path/to/Berkshire_Hathaway_Letters" \
  --out .

# 2. 组装站点
python3 scripts/build_site.py

# 3. 本地预览
cd dist && python3 -m http.server 8899
# 打开 http://127.0.0.1:8899/
```

`scripts/build_letters.py` 的输入是每条信件一份的双语 Markdown 对照稿，正文为「英文段 → 中文段」交替排布，标题常把中英压在同一行。脚本负责：

1. 逐行解析文件头的「原文信息」条目（对照稿里 `---` 分隔符不统一，因此不能按分隔符切）
2. 把中英段落配对成同一段落对，中文比英文多出的段落折叠进上一段，保证不丢文本
3. 拆分标题的中英两半
4. 识别并保留点线引导的定宽表格，统一转成 GFM 表格
5. 把译者的工作注释（「肖良版：…」「共读版：…」「修改为：…」）从正文剥离到 `letter.json` 的 `notes` 字段，正文只保留原信注释
6. 修复对照稿整理过程中被脚注行吞掉的英文问候语

## 部署到 Cloudflare Pages

1. 在 GitHub 建一个仓库，把本目录推上去。
2. Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git，选中该仓库。
3. 构建设置：

   | 字段 | 值 |
   |:---|:---|
   | Framework preset | None |
   | Build command | （留空） |
   | Build output directory | `dist` |
   | Root directory | 若站点就在仓库根目录则留空；若在子目录则填该子目录名 |

4. 保存并部署。之后每次 `git push` 由 Cloudflare Pages 自动重新发布。

`dist/_headers` 已经写好缓存与安全响应头（静态资源长缓存、HTML 不缓存、`nosniff` 与 `SAMEORIGIN`）。

## 更新内容

```bash
# 修改对照稿或 site/ 之后
python3 scripts/build_letters.py --src "/path/to/Berkshire_Hathaway_Letters" --out .
python3 scripts/build_site.py
git add -A && git commit -m "更新信件内容" && git push
```

## 说明

- 中文侧的财务表格保留英文原样，数字与科目名称不做逐格翻译，表格上方有说明。
- 双栏采用「一个滚动容器 + 每个段落对占一个网格行」的布局：同一段中英文固定同行，因此对齐是布局属性，不依赖两侧滚动同步。窄屏自动改为每段英文在上、译文在下。
- 搜索为段落级索引，命中时会同时给出英文片段与中文片段；索引约 6.5 MB，首屏异步加载，不阻塞索引页渲染。
- 阅读偏好（字号、阅读模式）保存在浏览器本地。
- 英文原文版权归 Berkshire Hathaway Inc. 所有，中文译文版权归各译者所有。本站不提供投资建议，不收录新闻、市场点评或第三方解读。
