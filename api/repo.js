// ============================================================
// repo.js — 书阁对书籍仓库的读写接口（BFF，不是代理）
// ------------------------------------------------------------
// 为什么要有这层
//   浏览器直连 api.github.com 在国内网络下经常不通/极慢，原先靠站点
//   /proxy/<host>/<path> 透传，但 Vercel 的 Acceptable Use Policy §2
//   明确禁止 "Scrape, proxy, act as a VPN, or host media for hot-linking"，
//   Fair Use Guidelines 也把 "Proxies and VPNs" 列为 never fair use。
//
//   而 Fair Use Guidelines 的 Examples of fair use 明确包含
//   "Functions that query DBs or APIs" —— 所以正确做法是我们自己的
//   Function 去查 GitHub，并把结果整理成业务语义返回，而不是让浏览器
//   把本站当成 GitHub 的镜像域名。
//
// 边界（别放开）
//   · 只碰 docs/ 下的路径，拒绝 .. / 绝对路径 / 反斜杠 / 控制字符；
//   · 只提供固定动作：读文件、列目录、仓库信息、令牌自检、写、删；
//   · 写与删必须带用户自己的令牌，服务端不代写；
//   · 不接受任意 host，不接受把 GitHub 的响应原样透传。
//
// 为什么 gist 也在这里：Vercel Hobby 每次部署最多 12 个 Serverless Functions
// （超出时构建能过、部署报 exceeded_serverless_functions_per_deployment）。
// 书阁原本已有 11 个，再加 repo + gist 就是 13 个；草稿箱与书籍同属
// 「用用户令牌访问 GitHub 账号侧资源」，合到一个函数里，用 ?gist= 区分动作。
// ============================================================

import { cors, sendJSON, readBody, ghToken } from '../lib/cloud.mjs';
import { makeGh } from '../lib/gh-publish.mjs';

const OWNER = process.env.BOOK_REPO_OWNER || 'Chengxidaxia';
const REPO = process.env.BOOK_REPO_NAME || 'BookBlackNet';
const BRANCH = process.env.BOOK_REPO_BRANCH || 'main';
const ROOT = 'docs/';                 // 只允许访问书籍目录
const MAX_TEXT = 8 * 1024 * 1024;     // 单文件上限：8MiB 纯文本
const API = 'https://api.github.com';
const GIST = API + '/gists';
const MAX_GIST_FILES = 40;
const MAX_GIST_CHARS = 1024 * 1024;    // 单个草稿文件 1MiB

function tokenOf(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim());
  if (m) return m[1].trim();
  return ghToken(req);
}

/** 归一化仓库内路径；不合法返回空串 */
function safePath(v) {
  let p = String(v || '').trim();
  if (!p || p.length > 400) return '';
  if (p[0] === '/' || p[0] === '\\') return '';
  if (p.indexOf('\\') >= 0 || p.indexOf('..') >= 0) return '';
  if (/[\u0000-\u001f]/.test(p)) return '';
  p = p.replace(/^\.\//, '');
  return p.indexOf(ROOT) === 0 ? p : '';
}

/** gist 请求体只保留接口认识的字段，避免把任意 JSON 送到 GitHub */
function gistPayload(body, forUpdate) {
  const out = {};
  if (!body || typeof body !== 'object') return out;
  if (typeof body.description === 'string') out.description = body.description.slice(0, 300);
  if (!forUpdate && typeof body.public === 'boolean') out.public = body.public;
  if (body.files && typeof body.files === 'object') {
    const files = {};
    for (const name of Object.keys(body.files).slice(0, MAX_GIST_FILES)) {
      const f = body.files[name];
      if (f === null) { files[name] = null; continue; }
      if (!f || typeof f !== 'object' || typeof f.content !== 'string') continue;
      if (f.content.length > MAX_GIST_CHARS) {
        const e = new Error('单个草稿文件过大（上限 1MiB）：' + name);
        e.status = 413;
        throw e;
      }
      files[name] = { content: f.content };
    }
    out.files = files;
  }
  return out;
}

function ghHeaders(token) {
  const h = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'BookBlackNet-Repo',
  };
  if (token) h.Authorization = 'Bearer ' + token;
  return h;
}

async function ghJson(path, token) {
  const r = await fetch(API + '/repos/' + OWNER + '/' + REPO + path, { headers: ghHeaders(token) });
  const text = await r.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch (e) { j = null; }
  if (!r.ok) {
    const e = new Error((j && j.message) || ('HTTP ' + r.status));
    e.status = r.status;
    throw e;
  }
  return j;
}

/** 无令牌时从 raw 取公开文件（私有仓库会 404，前端按「不存在」处理即可） */
async function rawText(path) {
  const url = 'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/' + BRANCH
    + '/' + path.split('/').map(encodeURIComponent).join('/');
  const r = await fetch(url, { headers: { 'User-Agent': 'BookBlackNet-Repo' } });
  if (r.status === 404) return null;
  if (!r.ok) {
    const e = new Error('raw HTTP ' + r.status);
    e.status = r.status;
    throw e;
  }
  return r.text();
}

function fact(res, n) {
  return { path: res.path || '', name: res.name || '', sha: res.sha || '', size: res.size || 0, type: res.type || 'file' };
}

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }

  const u = new URL(req.url, 'https://x');
  const q = u.searchParams;
  const token = tokenOf(req);
  const gh = token ? makeGh({ token, owner: OWNER, repo: REPO, branch: BRANCH }) : null;
  const method = (req.method || 'GET').toUpperCase();

  try {
    /* ---- 草稿箱（GitHub Gist）：?gist=list|get|create|update ---- */
    const gistAction = q.get('gist');
    if (gistAction) {
      if (!token) return sendJSON(res, 401, { error: '未登录：gist 操作需要 GitHub 令牌' });
      const gid = String(q.get('id') || '').trim();
      if (gid && !/^[A-Za-z0-9]{6,64}$/.test(gid)) return sendJSON(res, 400, { error: 'gist id 不合法' });

      if (gistAction === 'list' && method === 'GET') {
        const r = await fetch(GIST + '?per_page=100', { headers: ghHeaders(token) });
        const j = await r.json().catch(() => null);
        if (!r.ok) return sendJSON(res, r.status === 401 ? 401 : 502, { error: (j && j.message) || ('HTTP ' + r.status) });
        return sendJSON(res, 200, Array.isArray(j)
          ? j.map(g => ({ id: g.id, description: g.description, updated_at: g.updated_at, files: Object.keys(g.files || {}) }))
          : []);
      }

      if (gistAction === 'get' && method === 'GET') {
        if (!gid) return sendJSON(res, 400, { error: '读取需要 ?id=' });
        const r = await fetch(GIST + '/' + gid, { headers: ghHeaders(token) });
        const j = await r.json().catch(() => ({}));
        if (r.status === 404) return sendJSON(res, 404, { error: 'Gist 不存在（404）' });
        if (r.status === 401) return sendJSON(res, 401, { error: '登录已失效（401）' });
        if (!r.ok) return sendJSON(res, 502, { error: (j && j.message) || ('Gist API ' + r.status) });
        return sendJSON(res, 200, j);
      }

      if ((gistAction === 'create' || gistAction === 'update') && (method === 'POST' || method === 'PATCH' || method === 'PUT')) {
        if (gistAction === 'update' && !gid) return sendJSON(res, 400, { error: '更新需要 ?id=' });
        const payload = gistPayload(await readBody(req), gistAction === 'update');
        const r = await fetch(gistAction === 'create' ? GIST : GIST + '/' + gid, {
          method: gistAction === 'create' ? 'POST' : 'PATCH',
          headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders(token)),
          body: JSON.stringify(payload),
        });
        const j = await r.json().catch(() => ({}));
        if (r.status === 401) return sendJSON(res, 401, { error: '登录已失效（401）：请填写含 gist 权限的令牌' });
        if (r.status === 403) return sendJSON(res, 403, { error: '账号缺少 gist 权限（403）：请重新登录并同意 gist' });
        if (r.status === 404) return sendJSON(res, 404, { error: 'Gist 不存在（404）' });
        if (!r.ok) return sendJSON(res, 502, { error: (j && j.message) || ('Gist API ' + r.status) });
        return sendJSON(res, 200, j);
      }

      return sendJSON(res, 405, { error: '不支持的动作或方法：' + gistAction + ' / ' + method });
    }

    /* ---- 令牌自检（登录名 + scope，供前端提前发现 gist 权限缺失） ---- */
    if (method === 'GET' && q.get('user')) {
      if (!token) return sendJSON(res, 401, { error: '未登录' });
      const r = await fetch(API + '/user', { headers: ghHeaders(token) });
      if (!r.ok) return sendJSON(res, r.status === 401 ? 401 : 502, { error: 'GitHub 令牌校验失败（HTTP ' + r.status + '）' });
      const j = await r.json();
      const scopes = r.headers.get('x-oauth-scopes');
      res.setHeader('X-OAuth-Scopes', scopes === null ? '' : scopes);
      return sendJSON(res, 200, { login: j.login || '', scopes: scopes === null ? null : scopes });
    }

    /* ---- 仓库信息（是否私有 / 有没有写权限） ---- */
    if (method === 'GET' && q.get('info')) {
      const j = await ghJson('', token);
      return sendJSON(res, 200, {
        full_name: j.full_name,
        private: !!j.private,
        branch: BRANCH,
        push: !!(j.permissions && j.permissions.push),
      });
    }

    /* ---- 列目录 ---- */
    if (method === 'GET' && q.get('list')) {
      const dir = safePath(q.get('list'));
      if (!dir) return sendJSON(res, 400, { error: '路径不合法（只允许 docs/ 下的目录）' });
      if (!token) return sendJSON(res, 401, { error: '列目录需要登录令牌' });
      const j = await ghJson('/contents/' + encodeURI(dir) + '?ref=' + BRANCH, token);
      if (!Array.isArray(j)) return sendJSON(res, 400, { error: '不是目录：' + dir });
      return sendJSON(res, 200, { path: dir, entries: j.map(fact) });
    }

    /* ---- 纯文本读取（.book / .json）----
       先走 raw：书籍仓库是公开的，raw 走 GitHub CDN，不消耗 API 配额，
       也能被 Vercel CDN 缓存；只有 raw 拿不到（私有仓库 / 私有书）才用令牌走
       contents API，避免「每读一章都打一次 GitHub API」。 */
    if (method === 'GET' && q.get('text')) {
      const p = safePath(q.get('p'));
      if (!p) return sendJSON(res, 400, { error: '路径不合法（只允许 docs/ 下的文件）' });

      const rawHit = await rawText(p);
      if (rawHit != null) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
        return res.end(rawHit);
      }
      if (token) {
        const f = await gh.getFile(p);
        if (f) {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('X-Book-Sha', f.sha);
          res.setHeader('Cache-Control', 'private, no-store');   // 私有内容不进 CDN
          return res.end(f.text);
        }
      }
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.end('');
    }

    /* ---- 读文件（含 sha，写回时做冲突检测） ---- */
    if (method === 'GET' && q.get('p')) {
      const p = safePath(q.get('p'));
      if (!p) return sendJSON(res, 400, { error: '路径不合法（只允许 docs/ 下的文件）' });
      if (!token) return sendJSON(res, 401, { error: '读取文件元信息需要登录令牌' });
      const f = await gh.getFile(p);
      if (!f) return sendJSON(res, 404, { error: '文件不存在：' + p });
      return sendJSON(res, 200, { path: p, sha: f.sha, text: f.text, size: f.text.length });
    }

    /* ---- 写文件 ---- */
    if (method === 'PUT' || method === 'POST') {
      const p = safePath(q.get('p'));
      if (!p) return sendJSON(res, 400, { error: '路径不合法（只允许 docs/ 下的文件）' });
      if (!token) return sendJSON(res, 401, { error: '写文件需要登录令牌' });
      const body = await readBody(req);
      if (!body || typeof body.text !== 'string') return sendJSON(res, 400, { error: '请求体需要 { text, message, sha? }' });
      if (body.text.length > MAX_TEXT) return sendJSON(res, 413, { error: '文件过大（单文件上限 8MiB）' });
      const message = String(body.message || '').trim() || ('book: update ' + p);
      if (message.length > 200) return sendJSON(res, 400, { error: '提交信息过长（≤200 字）' });
      const out = await gh.putFile(p, body.text, message, body.sha || undefined);
      return sendJSON(res, 200, { path: p, sha: (out && out.content && out.content.sha) || '' });
    }

    /* ---- 删文件 ---- */
    if (method === 'DELETE') {
      const p = safePath(q.get('p'));
      if (!p) return sendJSON(res, 400, { error: '路径不合法（只允许 docs/ 下的文件）' });
      if (!token) return sendJSON(res, 401, { error: '删除文件需要登录令牌' });
      const body = await readBody(req);
      if (!body || !body.sha) return sendJSON(res, 400, { error: '请求体需要 { sha, message }' });
      const message = String(body.message || '').trim() || ('book: remove ' + p);
      await gh.deleteFile(p, message, body.sha);
      return sendJSON(res, 200, { path: p, deleted: true });
    }

    return sendJSON(res, 405, { error: '不支持的方法：' + method });
  } catch (e) {
    const st = e && e.status;
    if (st === 413) return sendJSON(res, 413, { error: e.message });
    if (st === 404) return sendJSON(res, 404, { error: '仓库或路径不存在' });
    if (st === 401) return sendJSON(res, 401, { error: '令牌无效或已过期' });
    if (st === 403) return sendJSON(res, 403, { error: '权限不足或被限流：' + (e.message || '') });
    if (st === 409 || st === 422) return sendJSON(res, 409, { error: '写入冲突（文件已被改动，请刷新后重试）：' + (e.message || '') });
    return sendJSON(res, 502, { error: String((e && e.message) || e) });
  }
}
