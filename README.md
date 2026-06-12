# Docs

轻量级 Markdown 文档预览服务。拖拽上传，即刻分享。

## 功能

- 📤 拖拽上传 `.md` 文件，生成分享链接
- 📋 一键复制纯链接或 HTML 富文本链接
- 🎨 Vercel 风格的 Markdown 渲染
- 📑 自动生成可折叠的目录侧边栏（TOC），点击跳转 + 滚动高亮
- 🇨🇳 完整中文文件名支持
- ⚡ 内存缓存，毫秒级响应

## 快速开始

```bash
# 安装依赖
npm install

# 启动服务
npm start

# 访问
open http://localhost:3000/upload
```

## 使用方式

1. 打开 `/upload` 页面
2. 拖拽 `.md` 文件到上传区域（或点击选择文件）
3. 自动生成 `/s/{uuid}` 预览链接并复制到剪贴板
4. 分享链接即可查看渲染后的文档

## API

| 路由 | 说明 |
|------|------|
| `GET /upload` | 上传页面 |
| `POST /upload` | 上传文件，返回 `{ uuid, link, filename, title }` |
| `GET /s/:uuid` | 文档预览页 |
| `GET /raw/:uuid` | 原始 Markdown 文本 |
| `GET /health` | 健康检查 |

## 部署

```bash
# systemd
sudo cp docs.service /etc/systemd/system/
sudo systemctl enable --now docs

# Nginx 反代示例
server {
    listen 443 ssl;
    server_name docs.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## 存储

无数据库，使用文件系统：

- `data/store.json` — UUID 到文件名映射
- `data/uploads/{uuid}.md` — 原始文件

## 技术栈

- Node.js + Express
- marked（Markdown 渲染）
- multer（文件上传）

## License

MIT
