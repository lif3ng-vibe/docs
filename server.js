const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { marked } = require('marked');

const app = express();
const PORT = process.env.PORT || 3000;

// Storage paths
const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

// Ensure data dirs exist
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Memory cache: uuid -> { html, raw, headings, createdAt, filename }
const cache = new Map();

// Custom marked renderer: add ids to headings, collect headings for TOC
function renderWithToc(raw) {
  const headings = [];
  const slugCounts = {};

  const renderer = new marked.Renderer();
  const origHeading = renderer.heading.bind(renderer);
  renderer.heading = function (data) {
    const text = data.text.replace(/<[^>]*>/g, ''); // strip html tags for slug
    const baseSlug = text.toLowerCase().replace(/[^\w\u4e00-\u9fff]+/g, '-').replace(/^-|-$/g, '') || 'heading';
    slugCounts[baseSlug] = (slugCounts[baseSlug] || 0) + 1;
    const slug = slugCounts[baseSlug] > 1 ? `${baseSlug}-${slugCounts[baseSlug]}` : baseSlug;
    headings.push({ level: data.depth, text: data.text, slug });
    return `<h${data.depth} id="${slug}">${data.text}</h${data.depth}>`;
  };

  const html = marked(raw, { renderer });
  return { html, headings };
}

// Load store from disk
function loadStore() {
  if (!fs.existsSync(STORE_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

// Save store to disk
function saveStore(store) {
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2));
}

// Initialize: preload all into cache
function initCache() {
  const store = loadStore();
  for (const [uuid, meta] of Object.entries(store)) {
    const filePath = path.join(UPLOAD_DIR, `${uuid}.md`);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const { html, headings } = renderWithToc(raw);
      cache.set(uuid, { html, raw, headings, createdAt: meta.createdAt, filename: meta.filename });
    }
  }
  console.log(`Loaded ${cache.size} documents into cache`);
}

// Multer config - memory storage for small files
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    if (file.originalname.endsWith('.md') || file.originalname.endsWith('.markdown')) {
      cb(null, true);
    } else {
      cb(new Error('Only .md and .markdown files are allowed'));
    }
  }
});

// Serve upload page
app.get('/upload', (req, res) => {
  res.send(getUploadPage());
});

// Handle file upload
app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file provided' });
  }

  const uuid = crypto.randomUUID();
  const raw = req.file.buffer.toString('utf8');
  const { html, headings } = renderWithToc(raw);
  // Fix garbled Chinese filename: multer may decode as latin1, re-encode to utf8
  const rawName = req.file.originalname;
  const filename = Buffer.from(rawName, 'latin1').toString('utf8');
  const createdAt = new Date().toISOString();

  // Save to disk
  fs.writeFileSync(path.join(UPLOAD_DIR, `${uuid}.md`), raw);
  const store = loadStore();
  store[uuid] = { createdAt, filename };
  saveStore(store);

  // Cache in memory
  cache.set(uuid, { html, raw, headings, createdAt, filename });

  const h1s = headings.filter(h => h.level === 1);
  const title = h1s.length === 1 ? h1s[0].text.replace(/<[^>]*>/g, '') : filename.replace(/\.(md|markdown)$/i, '');

  const link = `${req.protocol}://${req.get('host')}/s/${uuid}`;
  res.json({ uuid, link, filename, title });
});

// Preview page
app.get('/s/:uuid', (req, res) => {
  const { uuid } = req.params;
  let doc = cache.get(uuid);

  // Fallback: load from disk if not in cache
  if (!doc) {
    const filePath = path.join(UPLOAD_DIR, `${uuid}.md`);
    const store = loadStore();
    if (fs.existsSync(filePath) && store[uuid]) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const { html, headings } = renderWithToc(raw);
      doc = { html, raw, headings, createdAt: store[uuid].createdAt, filename: store[uuid].filename };
      cache.set(uuid, doc);
    }
  }

  if (!doc) {
    return res.status(404).send(getNotFoundPage());
  }

  const h1s = (doc.headings || []).filter(h => h.level === 1);
  const title = h1s.length === 1 ? h1s[0].text.replace(/<[^>]*>/g, '') : doc.filename;
  res.send(getPreviewPage(doc.html, doc.headings || [], title, doc.createdAt));
});

// Raw markdown
app.get('/raw/:uuid', (req, res) => {
  const { uuid } = req.params;
  const doc = cache.get(uuid);
  if (!doc) {
    const filePath = path.join(UPLOAD_DIR, `${uuid}.md`);
    if (fs.existsSync(filePath)) {
      return res.type('text/plain').sendFile(filePath);
    }
    return res.status(404).send('Not found');
  }
  res.type('text/plain').send(doc.raw);
});

// Health check
app.get('/health', (req, res) => res.json({ ok: true, docs: cache.size }));

// --- HTML Pages ---

function getUploadPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Docs - Upload Markdown</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #000; color: #ededed; min-height: 100vh;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
    }
    h1 { font-size: 2rem; margin-bottom: 0.5rem; letter-spacing: -0.02em; }
    .subtitle { color: #888; margin-bottom: 2rem; }
    .dropzone {
      width: 480px; max-width: 90vw; height: 260px;
      border: 2px dashed #333; border-radius: 12px;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      cursor: pointer; transition: border-color 0.2s, background 0.2s;
      position: relative;
    }
    .dropzone:hover, .dropzone.dragover {
      border-color: #0070f3; background: rgba(0,112,243,0.05);
    }
    .dropzone svg { width: 48px; height: 48px; stroke: #555; margin-bottom: 1rem; }
    .dropzone p { color: #888; font-size: 0.95rem; }
    .dropzone .hint { font-size: 0.8rem; color: #555; margin-top: 0.5rem; }
    input[type="file"] { display: none; }
    .result {
      margin-top: 1.5rem; padding: 1rem 1.5rem;
      background: #111; border: 1px solid #222; border-radius: 8px;
      width: 480px; max-width: 90vw; display: none;
    }
    .result.show { display: block; }
    .result .label { color: #888; font-size: 0.8rem; margin-bottom: 0.5rem; }
    .result .link-row { display: flex; gap: 0.5rem; align-items: center; }
    .result input {
      flex: 1; background: #1a1a1a; border: 1px solid #333; border-radius: 6px;
      padding: 0.6rem 0.8rem; color: #ededed; font-size: 0.9rem; font-family: monospace;
      outline: none;
    }
    .result button {
      background: #0070f3; color: #fff; border: none; border-radius: 6px;
      padding: 0.6rem 1rem; cursor: pointer; font-size: 0.85rem; white-space: nowrap;
      transition: background 0.2s;
    }
    .result button:hover { background: #0060df; }
    .result .copied { color: #00c853; font-size: 0.8rem; margin-left: 0.5rem; display: none; }
    .error { color: #ff4444; margin-top: 1rem; display: none; font-size: 0.9rem; }
  </style>
</head>
<body>
  <h1>📄 Docs</h1>
  <p class="subtitle">Drop a markdown file, get a preview link</p>
  <div class="dropzone" id="dropzone">
    <svg fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
      <path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"/>
    </svg>
    <p>Drag & drop your .md file here</p>
    <span class="hint">or click to browse</span>
    <input type="file" id="fileInput" accept=".md,.markdown">
  </div>
  <div class="result" id="result">
    <div class="label">Your link is ready:</div>
    <div class="link-row">
      <input type="text" id="linkInput" readonly>
      <button onclick="copyLink()">Copy URL</button>
      <span class="copied" id="copied">✓</span>
    </div>
    <div class="link-row" style="margin-top:0.5rem">
      <input type="text" id="htmlPreview" readonly style="color:#888;font-size:0.8rem">
      <button onclick="copyHtmlLink()" style="background:#333">Copy HTML</button>
      <span class="copied" id="copiedHtml">✓</span>
    </div>
  </div>
  <div class="error" id="error"></div>
  <script>
    const dropzone = document.getElementById('dropzone');
    const fileInput = document.getElementById('fileInput');
    const result = document.getElementById('result');
    const linkInput = document.getElementById('linkInput');
    const error = document.getElementById('error');

    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', e => { e.preventDefault(); dropzone.classList.remove('dragover'); if (e.dataTransfer.files.length) upload(e.dataTransfer.files[0]); });
    fileInput.addEventListener('change', e => { if (e.target.files.length) upload(e.target.files[0]); });

    async function upload(file) {
      error.style.display = 'none';
      result.classList.remove('show');
      if (!file.name.match(/\\.(md|markdown)$/i)) {
        error.textContent = 'Please upload a .md or .markdown file';
        error.style.display = 'block';
        return;
      }
      const fd = new FormData();
      fd.append('file', file);
      try {
        const res = await fetch('/upload', { method: 'POST', body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Upload failed');
        linkInput.value = data.link;
        const htmlStr = '<a href="' + data.link + '" title="' + data.title + '">' + data.title + '</a>';
        document.getElementById('htmlPreview').value = htmlStr;
        window._htmlLink = htmlStr;
        window._linkTitle = data.title;
        window._linkUrl = data.link;
        result.classList.add('show');
        // Auto copy plain URL
        await navigator.clipboard.writeText(data.link);
        document.getElementById('copied').style.display = 'inline';
        setTimeout(() => { document.getElementById('copied').style.display = 'none'; }, 2000);
      } catch (e) {
        error.textContent = e.message;
        error.style.display = 'block';
      }
    }

    function copyLink() {
      navigator.clipboard.writeText(linkInput.value);
      flash('copied');
    }

    function copyHtmlLink() {
      // Copy as both text/html and text/plain so paste works as rich link
      const html = window._htmlLink;
      const plain = window._linkUrl;
      const blob = new Blob([html], { type: 'text/html' });
      const textBlob = new Blob([plain], { type: 'text/plain' });
      const item = new ClipboardItem({ 'text/html': blob, 'text/plain': textBlob });
      navigator.clipboard.write([item]).then(() => flash('copiedHtml'));
    }

    function flash(id) {
      const el = document.getElementById(id);
      el.style.display = 'inline';
      setTimeout(() => el.style.display = 'none', 2000);
    }
  </script>
</body>
</html>`;
}

function getPreviewPage(html, headings, title, createdAt) {
  const date = new Date(createdAt).toLocaleString();
  const hasToc = headings && headings.length > 0;
  const tocJson = JSON.stringify(headings);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif;
      background: #fff; color: #171717; line-height: 1.7;
    }

    /* Nav */
    .nav {
      position: sticky; top: 0; z-index: 100;
      background: rgba(255,255,255,0.85); backdrop-filter: blur(12px);
      border-bottom: 1px solid #eaeaea;
      padding: 0.75rem 2rem;
      display: flex; align-items: center; justify-content: space-between;
      font-size: 0.85rem;
    }
    .nav .left { display: flex; align-items: center; gap: 0.75rem; }
    .nav .logo { font-weight: 700; font-size: 1rem; }
    .nav .sep { color: #ddd; }
    .nav .fname { color: #666; }
    .nav .meta { color: #999; font-size: 0.8rem; }
    .nav .toc-toggle {
      background: none; border: 1px solid #ddd; border-radius: 6px;
      padding: 0.3rem 0.7rem; cursor: pointer; font-size: 0.8rem; color: #666;
      transition: all 0.2s; display: ${hasToc ? 'inline-flex' : 'none'};
      align-items: center; gap: 0.3rem;
    }
    .nav .toc-toggle:hover { border-color: #0070f3; color: #0070f3; }
    .nav .right { display: flex; align-items: center; gap: 1rem; }

    /* Layout */
    .layout { display: flex; }

    /* TOC Sidebar */
    .toc-sidebar {
      width: 260px; min-width: 260px;
      height: calc(100vh - 49px); position: sticky; top: 49px;
      overflow-y: auto; border-right: 1px solid #eee;
      padding: 1.5rem 0; font-size: 0.82rem;
      transition: width 0.25s, min-width 0.25s, padding 0.25s, opacity 0.25s;
      background: #fafafa;
    }
    .toc-sidebar.collapsed {
      width: 0; min-width: 0; padding: 0; opacity: 0; overflow: hidden; border: none;
    }
    .toc-sidebar::-webkit-scrollbar { width: 4px; }
    .toc-sidebar::-webkit-scrollbar-thumb { background: #ddd; border-radius: 2px; }
    .toc-title {
      padding: 0 1.25rem; font-weight: 600; color: #999;
      font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.08em;
      margin-bottom: 0.75rem;
    }
    .toc-list { list-style: none; }
    .toc-item { position: relative; }
    .toc-item a {
      display: flex; align-items: center; gap: 0.3rem;
      padding: 0.3rem 1.25rem; color: #555; text-decoration: none;
      transition: color 0.15s, background 0.15s;
      line-height: 1.4;
    }
    .toc-item a:hover { color: #0070f3; background: rgba(0,112,243,0.04); }
    .toc-item a.active { color: #0070f3; font-weight: 500; }
    .toc-item[data-level="1"] a { padding-left: 1.25rem; font-weight: 500; }
    .toc-item[data-level="2"] a { padding-left: 1.75rem; }
    .toc-item[data-level="3"] a { padding-left: 2.25rem; }
    .toc-item[data-level="4"] a { padding-left: 2.75rem; }
    .toc-item[data-level="5"] a { padding-left: 3rem; }
    .toc-item[data-level="6"] a { padding-left: 3.25rem; }
    /* Collapse toggle for parent headings */
    .toc-item .toggle-btn {
      position: absolute; right: 0.5rem; top: 0.15rem;
      background: none; border: none; cursor: pointer;
      color: #bbb; font-size: 0.65rem; padding: 0.25rem;
      transition: transform 0.2s, color 0.2s;
      line-height: 1;
    }
    .toc-item .toggle-btn:hover { color: #0070f3; }
    .toc-item .toggle-btn.collapsed { transform: rotate(-90deg); }
    .toc-item .children.collapsed { display: none; }

    /* Content */
    .content {
      max-width: 780px; margin: 0 auto; padding: 3rem 2rem 6rem;
      flex: 1;
    }

    /* Markdown styles - Vercel inspired */
    .content h1, .content h2, .content h3, .content h4, .content h5, .content h6 {
      scroll-margin-top: 60px;
    }
    .content h1 { font-size: 2.5rem; font-weight: 700; letter-spacing: -0.03em; margin: 2.5rem 0 1rem; line-height: 1.2; }
    .content h2 { font-size: 1.75rem; font-weight: 700; letter-spacing: -0.02em; margin: 2rem 0 0.75rem; padding-bottom: 0.3rem; border-bottom: 1px solid #eaeaea; }
    .content h3 { font-size: 1.35rem; font-weight: 600; margin: 1.5rem 0 0.5rem; }
    .content h4 { font-size: 1.1rem; font-weight: 600; margin: 1.25rem 0 0.5rem; }
    .content p { margin: 1rem 0; font-size: 1rem; color: #333; }
    .content a { color: #0070f3; text-decoration: none; }
    .content a:hover { text-decoration: underline; }
    .content strong { font-weight: 600; color: #111; }
    .content ul, .content ol { margin: 1rem 0; padding-left: 1.5rem; }
    .content li { margin: 0.35rem 0; }
    .content blockquote {
      border-left: 3px solid #0070f3; background: #f6f9fc;
      padding: 0.75rem 1rem; margin: 1rem 0; border-radius: 0 4px 4px 0;
      color: #555;
    }
    .content blockquote p { margin: 0.25rem 0; }
    .content code {
      background: #f0f0f0; padding: 0.15rem 0.4rem; border-radius: 4px;
      font-family: 'SF Mono', 'Fira Code', 'Fira Mono', Menlo, Consolas, monospace;
      font-size: 0.88em; color: #c7254e;
    }
    .content pre {
      background: #1a1a2e; color: #e0e0e0; border-radius: 8px;
      padding: 1.25rem 1.5rem; margin: 1.25rem 0; overflow-x: auto;
      line-height: 1.6;
    }
    .content pre code {
      background: none; padding: 0; color: inherit; font-size: 0.88rem;
    }
    .content table { width: 100%; border-collapse: collapse; margin: 1rem 0; font-size: 0.9rem; }
    .content th, .content td { border: 1px solid #e0e0e0; padding: 0.6rem 1rem; text-align: left; }
    .content th { background: #f8f8f8; font-weight: 600; }
    .content img { max-width: 100%; border-radius: 6px; margin: 1rem 0; }
    .content hr { border: none; border-top: 1px solid #eaeaea; margin: 2rem 0; }

    @media (max-width: 900px) {
      .toc-sidebar {
        position: fixed; left: 0; top: 49px; z-index: 90;
        background: #fff; box-shadow: 2px 0 12px rgba(0,0,0,0.08);
      }
      .toc-sidebar.collapsed { box-shadow: none; }
    }
    @media (max-width: 640px) {
      .content { padding: 2rem 1rem 4rem; }
      .content h1 { font-size: 1.8rem; }
      .content h2 { font-size: 1.4rem; }
    }
  </style>
</head>
<body>
  <nav class="nav">
    <div class="left">
      <span class="logo">Docs</span>
      <span class="sep">/</span>
      <span class="fname">${escapeHtml(title)}</span>
    </div>
    <div class="right">
      <button class="toc-toggle" onclick="toggleToc()" id="tocToggle">☰ TOC</button>
      <span class="meta">${date}</span>
    </div>
  </nav>
  <div class="layout">
    <aside class="toc-sidebar" id="tocSidebar">
      <div class="toc-title">On this page</div>
      <ul class="toc-list" id="tocList"></ul>
    </aside>
    <article class="content">${html}</article>
  </div>
  <script>
    const headings = ${tocJson};
    const tocList = document.getElementById('tocList');
    const tocSidebar = document.getElementById('tocSidebar');

    // Build nested TOC
    function buildToc() {
      if (!headings.length) return;
      const toc = document.getElementById('tocList');
      // Build tree
      const root = { children: [], level: 0 };
      const stack = [root];
      headings.forEach(h => {
        const node = { ...h, children: [] };
        while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
        stack[stack.length - 1].children.push(node);
        stack.push(node);
      });
      toc.innerHTML = renderTree(root.children);
    }

    function renderTree(items) {
      return items.map(item => {
        const hasChildren = item.children && item.children.length > 0;
        const toggleBtn = hasChildren
          ? '<button class="toggle-btn" onclick="event.preventDefault();event.stopPropagation();toggleChildren(this)">▼</button>'
          : '';
        const childrenHtml = hasChildren
          ? '<ul class="children">' + renderTree(item.children) + '</ul>'
          : '';
        return '<li class="toc-item" data-level="' + item.level + '">' +
          '<a href="#' + item.slug + '" onclick="scrollToHeading(event,\&quot;' + item.slug + '\&quot;)" title="' + escapeAttr(item.text) + '">' + item.text + toggleBtn + '</a>' +
          childrenHtml +
          '</li>';
      }).join('');
    }

    function escapeAttr(s) { return s.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;'); }

    function toggleChildren(btn) {
      const li = btn.closest('.toc-item');
      const childList = li.querySelector(':scope > .children');
      if (!childList) return;
      btn.classList.toggle('collapsed');
      childList.classList.toggle('collapsed');
    }

    function toggleToc() {
      tocSidebar.classList.toggle('collapsed');
    }

    function scrollToHeading(e, slug) {
      e.preventDefault();
      const el = document.getElementById(slug);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      // Update active
      document.querySelectorAll('.toc-item a').forEach(a => a.classList.remove('active'));
      e.currentTarget.classList.add('active');
    }

    // Scroll spy: highlight current heading in TOC
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const id = entry.target.id;
          document.querySelectorAll('.toc-item a').forEach(a => a.classList.remove('active'));
          const link = document.querySelector('.toc-item a[href="#' + id + '"]');
          if (link) link.classList.add('active');
        }
      });
    }, { rootMargin: '-80px 0px -70% 0px' });

    // Observe all headings in content
    document.querySelectorAll('.content h1[id], .content h2[id], .content h3[id], .content h4[id], .content h5[id], .content h6[id]').forEach(h => observer.observe(h));

    buildToc();
  </script>
</body>
</html>`;
}

function getNotFoundPage() {
  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>Not Found</title>
<style>
  body { font-family: -apple-system, sans-serif; display:flex; align-items:center; justify-content:center; min-height:100vh; background:#000; color:#888; flex-direction:column; }
  h1 { color:#ededed; font-size:4rem; margin-bottom:0.5rem; }
  a { color:#0070f3; text-decoration:none; margin-top:1rem; }
  a:hover { text-decoration:underline; }
</style>
</head><body>
  <h1>404</h1>
  <p>This document doesn't exist or has been removed.</p>
  <a href="/upload">← Upload a new one</a>
</body></html>`;
}

function escapeHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

initCache();
app.listen(PORT, () => console.log(`Docs server running on :${PORT}`));
