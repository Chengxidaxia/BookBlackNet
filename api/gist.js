// ============================================================
// gist.js — 书阁草稿箱（GitHub Gist）的读写接口
// ------------------------------------------------------------
// 同样是 BFF：浏览器只跟本站说「读这个 gist / 建一个 / 改一个」，
// 由 Function 带用户令牌去问 GitHub。不做任意路径透传，符合
// Vercel Fair Use Guidelines 的 "Functions that query DBs or APIs"。
//
// 令牌来源：Authorization: Bearer <token>（优先）或 Cookie github_token。
// 不接受匿名写：gist 属于用户自己的 GitHub 账号。
// ============================================================

import { cors, sendJSON, readBody, ghToken } from '../lib/cloud.mjs';

const API = 'https://api.github.com';
const MAX_FILES = 40;
const MAX_FILE_CHARS = 1024 * 1024;    // 单个文件 1MiB 文本

function tokenOf(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim());
  if (m) return m[1].trim();
  return ghToken(req);
}

function headers(token) {
  return {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'BookBlackNet-Gist',
  };
}

/** 只保留 gist 接口认识的字段，避免把任意 JSON 原样送到 GitHub */
function gistPayload(body, forUpdate) {
  const out = {};
  if (!body || typeof body !== 'object') return out;
  if (typeof body.description === 'string') out.description = body.description.slice(0, 300);
  if (!forUpdate && typeof body.public === 'boolean') out.public = body.public;
  if (body.files && typeof body.files === 'object') {
    const files = {};
    const names = Object.keys(body.files).slice(0, MAX_FILES);
    for (const name of names) {
      const f = body.files[name];
      if (!f || typeof f !== 'object') continue;
      if (typeof f.content === 'string') {
        if (f.content.length > MAX_FILE_CHARS) {
          const e = new Error('单个文件过大（上限 1MiB）：' + name);
          e.status = 413;
          throw e;
        }
        files[name] = { content: f.content };
      } else if (f === null) {
        files[name] = null;                  // 更新时表示删除该文件
      }
    }
    out.files = files;
  }
  return out;
}

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }

  const token = tokenOf(req);
  if (!token) return sendJSON(res, 401, { error: '未登录：gist 操作需要 GitHub 令牌' });

  const u = new URL(req.url, 'https://x');
  const id = String(u.searchParams.get('id') || '').trim();
  if (id && !/^[A-Za-z0-9]{6,64}$/.test(id)) return sendJSON(res, 400, { error: 'gist id 不合法' });
  const method = (req.method || 'GET').toUpperCase();

  try {
    /* ---- 列表 ---- */
    if (method === 'GET' && !id) {
      const r = await fetch(API + '/gists?per_page=100', { headers: headers(token) });
      const j = await r.json().catch(() => null);
      if (!r.ok) return sendJSON(res, r.status === 401 ? 401 : 502, { error: (j && j.message) || ('HTTP ' + r.status) });
      return sendJSON(res, 200, Array.isArray(j) ? j.map(g => ({ id: g.id, description: g.description, updated_at: g.updated_at, files: Object.keys(g.files || {}) })) : []);
    }

    /* ---- 读一个 ---- */
    if (method === 'GET') {
      const r = await fetch(API + '/gists/' + id, { headers: headers(token) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 404) return sendJSON(res, 404, { error: 'Gist 不存在（404）' });
      if (r.status === 401) return sendJSON(res, 401, { error: '登录已失效（401）' });
      if (!r.ok) return sendJSON(res, 502, { error: (j && j.message) || ('Gist API ' + r.status) });
      return sendJSON(res, 200, j);
    }

    /* ---- 新建 ---- */
    if (method === 'POST' && !id) {
      const payload = gistPayload(await readBody(req), false);
      const r = await fetch(API + '/gists', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, headers(token)),
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) return sendJSON(res, 401, { error: '登录已失效（401）：请在设置里填写含 gist 权限的令牌' });
      if (r.status === 403) return sendJSON(res, 403, { error: '账号缺少 gist 权限（403）：请重新登录并同意 gist' });
      if (!r.ok) return sendJSON(res, 502, { error: (j && j.message) || ('Gist API ' + r.status) });
      return sendJSON(res, 200, j);
    }

    /* ---- 更新 ---- */
    if (method === 'PATCH' || method === 'PUT') {
      if (!id) return sendJSON(res, 400, { error: '更新需要 ?id=' });
      const payload = gistPayload(await readBody(req), true);
      const r = await fetch(API + '/gists/' + id, {
        method: 'PATCH',
        headers: Object.assign({ 'Content-Type': 'application/json' }, headers(token)),
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status === 404) return sendJSON(res, 404, { error: 'Gist 不存在（404）' });
      if (r.status === 401) return sendJSON(res, 401, { error: '登录已失效（401）' });
      if (r.status === 403) return sendJSON(res, 403, { error: '账号缺少 gist 权限（403）' });
      if (!r.ok) return sendJSON(res, 502, { error: (j && j.message) || ('Gist API ' + r.status) });
      return sendJSON(res, 200, j);
    }

    return sendJSON(res, 405, { error: '不支持的方法：' + method });
  } catch (e) {
    const st = e && e.status;
    if (st === 413) return sendJSON(res, 413, { error: e.message });
    return sendJSON(res, 502, { error: String((e && e.message) || e) });
  }
}
