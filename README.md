# 贝壳音乐 · 曲谱库

一个纯静态的曲谱检索站：输入歌名、歌手、拼音或首字母片段就能搜，点开直接看谱。站点部署在 GitHub Pages，大曲库（6 GB+）托管在 Cloudflare R2，页面启动时合并两边索引。

## 特性

- 模糊搜索：歌名、作者、拼音全拼、拼音首字母、目录名
- PDF 与图片谱在线预览，支持翻页、缩放、下载
- 平板 / 触屏阅读：左右滑动翻页、双指缩放、双击在整页和适合宽度之间切换、轻点隐藏/显示工具栏；缩放时锚点保持在手指/光标下不动，高分屏按设备像素渲染
- 平板横竖屏下阅读器铺满全屏、控件放大到手指可点尺寸，信息栏改为覆盖式抽屉
- 没有分类和筛选，只有搜索框
- 图片入库时自动转 WebP（最长边 1800px），源目录不改
- 内容完全相同的副本自动去重，并在报告里列出
- ZIP 自动解压，修复 Windows 压缩包中文文件名乱码，防路径穿越；`xx1.jpg / xx2.jpg` 会按页码合并

## 上传曲谱（网页操作，推荐）

站点上的「上传曲谱」按钮在页面内直接上传，不会离开站点。第一次使用需要一个 GitHub fine-grained token：

1. 打开 GitHub 的 fine-grained token 创建页，Repository access 只选 `beike-music`。
2. Permissions 里把 `Contents` 设为 `Read and write`，生成后复制。
3. 回到网页粘贴 token。它只保存在当前浏览器，不写进代码。

之后把 PDF / JPG / PNG / WebP / ZIP 拖进上传框（可多选），点「开始上传」。文件提交到 `uploads/` 后，GitHub Actions 自动解压、按页码合并、转 WebP、去重、生成索引，并部署 Pages，约 1–2 分钟。

歌单里的「待补谱」上传后可以在歌单里点「挂谱」接上。

本地也可以跑 `python scripts/ingest.py --src uploads --prune` 预览。

## 本地预览

```bash
python -m http.server 8000
# 打开 http://localhost:8000
```

不要直接双击 `index.html`，浏览器会拦截模块和 fetch。

## 入库

```bash
python scripts/ingest.py --src "D:\BaiduNetdiskDownload" --prune
```

- `--src`：下载目录，只读；脚本不会改源文件
- `--prune`：显式清理 `scores/`、`thumbs/` 里这次没有生成的旧文件
- `--no-extract`：不解压 ZIP
- `--dry-run`：只统计不写文件

输出：

- `scores/`：站点用的曲谱副本（图片已转 WebP）
- `thumbs/`：首图缩略图
- `data/scores.json`：搜索索引
- `reports/ingest-report.json`：跳过项、重复项、压缩包、警告、超大文件
- `source-extracted/`：ZIP 解压缓存（已被 git 忽略）
- 旧索引备份在 `data/.backup/`

### 文件命名

- `歌名.jpg`、`歌名1.jpg`、`歌名2.jpg` → 同一份谱的第 1、2 页
- `歌名_01.jpg`、`歌名-2.jpg`、`歌名 第2页.jpg` 同样识别
- `歌名/1.jpg`、`歌名/2.jpg` → 整个文件夹是一份多页谱
- `歌名 - 作者.pdf` → 拆成标题和作者
- `歌名1.pdf`、`歌名2.pdf` 会合并成一份 PDF

### 手工修正

编辑 `meta/overrides.json`：

```json
{
  "手写乐队总谱+键盘谱+英文/乐队全部谱子/晴天.jpg": {
    "title": "晴天",
    "composer": "周杰伦",
    "tags": ["流行"],
    "aliases": ["晴天 乐队版"]
  }
}
```

键可以是源路径、文件名或条目 id。`"hide": true` 可以隐藏某条。

## 大曲库（Cloudflare R2）

站内上传 + Actions 入库走 GitHub，只适合少量新谱。成季的「本地简谱合集 + 搜谱站备份」由下面两步放到 R2 桶 `beike-music`，前端在 `assets/app.js` 的 `LIBRARY_BASE` 里填公开地址（r2.dev 或自定义域名）：

```bash
# 1) 整理成 R2 目录结构（输出到 ../puzi-library，不进 git）
python scripts/build-library.py --local "<本地简谱合集>" --shirlab "<搜谱站备份目录>"

# 2) 上传（可断点续传：先 HEAD 核对已存在的，再分批 bulk put；全部就位后才传 library.json）
python scripts/upload-library.py ../puzi-library
```

- 桶结构：`scores/<id>/score.pdf`（或 `page-001.webp …`）、`thumbs/<id>.webp`、`library.json`
- 桶需开公开访问（Public Development URL 或自定义域名），CORS 允许 `GET, HEAD`、任意来源，暴露 `Content-Length, Content-Range, Accept-Ranges`（PDF.js 分页读取要 Range）
- 数据对象 `Cache-Control: public, max-age=31536000, immutable`；`library.json` 用 gzip 上传（`Content-Encoding: gzip`）、缓存 300 秒
- 上传脚本按 `--audit-only` 可以只核对桶里是否齐全

## 部署到 GitHub Pages

仓库按 `beike-music` 命名：

```bash
git init -b main
git add .
git commit -m "贝壳音乐曲谱库"
gh repo create zisonzishen0415-stack/beike-music --public --source=. --remote=origin --push
gh api --method POST repos/zisonzishen0415-stack/beike-music/pages \
  -f "source[branch]=main" -f "source[path]=/"
```

站点地址：`https://zisonzishen0415-stack.github.io/beike-music/`

## 体积

GitHub 仓库建议 <1GB，单文件 <100MB，Pages 站点上限也是 1GB，所以大曲库放在 R2，不进仓库。GitHub 这边只保留站内上传的小库（`scores/`、`thumbs/`、`data/scores.json`）。

## 目录

```
index.html              页面
assets/style.css        样式
assets/app.js           搜索、筛选、预览
assets/brand-logo.png   logo（透明背景）
assets/brand-mark.png   favicon
assets/vendor/          pdf.js 运行时（npm run vendor 生成）
assets/fonts/           JetBrains Mono
data/scores.json        搜索索引（入库生成）
scores/                 曲谱副本（入库生成）
thumbs/                 缩略图（入库生成）
scripts/ingest.py       扫描、解压、去重、转码、入库
scripts/build-library.py  合并本地合集 + 搜谱站备份，生成 R2 大曲库目录
scripts/upload-library.py 断点续传上传大曲库到 R2
scripts/prepare-logo.py 处理 logo 白边和透明背景
meta/overrides.json     元数据修正
```

## 许可

代码可自由使用。曲谱仅用于学习与交流，版权归原作者及出版方所有；公开部署前请确认你拥有分享权利。

字体 JetBrains Mono 使用 SIL Open Font License 1.1，见 `assets/fonts/OFL.txt`。
