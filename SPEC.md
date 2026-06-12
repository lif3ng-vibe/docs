# Docs - 项目规格说明

## 概述

一个轻量级的 Markdown 文档预览服务。用户通过拖拽上传 `.md` 文件，系统生成 `/s/{uuid}` 链接，打开后以 Vercel 风格渲染 HTML 预览，支持自动生成的目录（TOC）。

## 功能清单

### 文件上传 (`/upload`)

- 拖拽或点击上传 `.md` / `.markdown` 文件
- 文件大小限制 5MB
- 上传成功后返回：
  - 纯链接（自动复制到剪贴板）
  - HTML `<a>` 标签链接（可复制为富文本，粘贴后直接显示为可点击超链接）
- 自动从文件内容推断文档标题：
  - 存在唯一 `<h1>` → 使用该标题文字
  - 多个或无 `<h1>` → 使用文件名（去掉 `.md` 后缀）
- 支持中文文件名（无乱码）

### 文档预览 (`/s/:uuid`)

- Markdown 渲染为 HTML（Vercel 风格样式）
- 代码块深色主题
- 标题自动生成锚点 id（支持中文 slug）
- 页面 title 使用推断的文档标题

### 目录侧边栏 (TOC)

- 根据标题层级（h1-h6）自动生成嵌套树形目录
- 默认展开，可通过导航栏 `☰ TOC` 按钮收起/展开
- 支持折叠/展开子目录（▼ 按钮）
- 点击目录项平滑滚动到对应位置
- 滚动时自动高亮当前所在标题（IntersectionObserver scroll spy）
- 移动端侧边栏浮动覆盖

### 其他路由

- `GET /raw/:uuid` — 返回原始 Markdown 纯文本
- `GET /health` — 健康检查，返回 `{ ok: true, docs: <count> }`

## 技术架构

### 运行时

- **Runtime**: Node.js (v24+)
- **Framework**: Express.js
- **Markdown 渲染**: marked（自定义 renderer 注入 heading id + TOC 提取）
- **文件上传**: multer（内存缓冲 → 写磁盘）
- **UUID**: Node.js crypto.randomUUID()

### 存储方案

无数据库依赖，使用文件系统：

```
data/
├── store.json           # UUID → { createdAt, filename } 映射
└── uploads/
    └── {uuid}.md        # 原始 Markdown 文件
```

- `store.json`：JSON 文件，启动时自动加载
- 文件按 UUID 重命名存储，避免文件名冲突

### 缓存策略

- 进程内存 `Map` 缓存已渲染的 HTML、原始文本、TOC headings
- 服务启动时从磁盘全量预加载
- Cache miss 时从磁盘加载并加入缓存
- 缓存结构：`uuid → { html, raw, headings, createdAt, filename }`

### 部署

- systemd 服务：`/etc/systemd/system/docs.service`
- 端口：3000（可通过 `PORT` 环境变量覆盖）
- Nginx 反向代理：`docs.s.lif3ng.cn` → `127.0.0.1:3000`
- SSL：Let's Encrypt 通配符证书 `*.s.lif3ng.cn`

## API

### `POST /upload`

**Request**: multipart/form-data, field name `file`

**Response**:
```json
{
  "uuid": "string",
  "link": "https://docs.s.lif3ng.cn/s/{uuid}",
  "filename": "原始文件名.md",
  "title": "推断的文档标题"
}
```

### `GET /s/:uuid`

**Response**: HTML 预览页面

### `GET /raw/:uuid`

**Response**: text/plain 原始 Markdown

### `GET /health`

**Response**:
```json
{ "ok": true, "docs": 42 }
```

## 文件结构

```
/root/docs/
├── server.js          # 全部后端逻辑 + 内联 HTML 模板
├── package.json
├── .gitignore
├── SPEC.md            # 本文件
├── README.md
└── data/              # 运行时数据（不入 Git）
    ├── store.json
    └── uploads/
```

## 依赖

| 包 | 用途 |
|----|------|
| express | HTTP 服务 |
| marked | Markdown → HTML |
| multer | 文件上传处理 |
| uuid | （已安装，实际使用 crypto.randomUUID()） |
