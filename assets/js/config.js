/* ============================================================
   config.js — BookBlackNet 站点配置
   部署时只改这一个文件即可（仓库、后端、站点密钥）。
   ============================================================ */
window.BOOK = {
  /* ---- 站点 ---- */
  SITE_NAME: 'BookBlackNet',
  SITE_TITLE: '群书阁',
  SITE_DESC: '长篇小说的写作与阅读空间：书架、连载、私密书稿。',
  SITE_URL:  'https://book.blacknet.cc.cd',   // 正式域名（生成分享链接用）
  HOME: 'index.html',

  /* ---- 书籍仓库（.book 文件所在仓库） ---- */
  REPO_OWNER: 'Chengxidaxia',
  REPO_NAME:  'BookBlackNet',
  BRANCH:     'main',
  BOOKS_DIR:  'docs/books',            // 相对仓库根目录
  INDEX_FILE: 'docs/books/index.json', // 书目索引

  /* ---- 书籍数据源（.book / index.json 的读取顺序） ----
     site（本站同源） → cdn（jsDelivr） → repo（本站 /api/repo 读仓库）
     · 站点与书籍在同一个仓库时，同源最稳最快，CDN 只作备份；
     · 站点仓库与书籍仓库分开时（书籍在 BookBlackNet 仓库），
       同源会 404，自动落到 jsDelivr，再由 raw 兜底。
     版本戳默认按 3 分钟分桶，能吃到 CDN 缓存；发布成功后站点会
     主动换戳（bustCdn），保证立刻看到新版本。 */
  CDN: {
    enabled: true,
    hosts: [
      'cdn.jsdelivr.net',
      'fastly.jsdelivr.net',
      'gcore.jsdelivr.net'
    ],
    // 自定义镜像基地址。填了就只用它、忽略 hosts。
    // 一般留空：正式站 book.blacknet.cc.cd 的站点根就带 docs/books，
    // 「同源」这一层本身就是最快的源，无需额外镜像。
    // 真要填，应填另一个能提供 /docs/books/ 的域（如自建反代），不要填本站域名。
    base: '',
    timeout: 8000,                      // CDN / raw 单个源超时（毫秒）
    siteTimeout: 5000                   // 同源超时（毫秒），改版后立刻见新
  },

  /* ---- 发布通道 ----
     'github' : 浏览器直接用个人访问令牌（PAT）调 GitHub Contents API
                —— 无需任何后端，令牌只存在本机 localStorage；
     'worker' : 走你自己的 Cloudflare Worker（约定 POST /publish），
                令牌留在服务端。后端部署在 CF，不在本仓库。 */
  PUBLISH_MODE: 'github',

  /* ---- 自建后端（PUBLISH_MODE='worker' 时使用；仅调用，不含实现） ---- */
  API_BASE:   '',        // 例：https://book.blacknet.cc.cd
  OAUTH_BASE: '',        // 例：https://oauth.blacknet.cc.cd（可选，用于显示登录态）

  /* ---- 邮箱账号服务（本站注册/登录） ----
     邮箱账号已停用（2026-11），只保留 CF auth Worker 作为兜底；
     Vercel 侧没有 /api/auth 接口，请求失败会自动走 AUTH_URL_FALLBACK。 */
  AUTH_URL: '/api/auth',
  AUTH_URL_FALLBACK: 'https://auth.blacknet.cc.cd',

  /* ---- 同源反代：已停用（合规）----
     Vercel 的 Fair Use / 使用条款把「代理」列为禁止用途，不允许把平台当成
     反向代理转发第三方流量。原 /proxy/<host>/<path> 转发规则已从
     vercel.json 删除，前端也不再发这类请求。

     生产域 book.blacknet.cc.cd 在后端 CORS 白名单里，api.github.com /
     oauth / upload / img 全部直连；GitHub 的 api 与 raw 本身返回
     Access-Control-Allow-Origin: *，跨域读写不需要中转。
     换域名部署若被 CORS 拦，请把新域加进后端白名单，不要恢复站点转发。 */
  PROXY: {
    mode: 'off',
    base: '/proxy',
    skipOn: [],
    hosts: []
  },

  /* ---- 站点主密钥 ----
     用于「公开书」的自动解密：读者无需输入口令。
     注意：静态站的主密钥必然随前端下发，它防的是
     「仓库里出现明文正文 / 随手抓取」，不是密码学级别的保密。
     需要真正私密的书，请把书籍可见性设为「私密」，用作者口令加密。 */
  SITE_KEY: 'bbn-site-4f2c9a71d8e35b60a4c7e29f1d6b83ac',

  /* ---- 分类 ---- */
  CATEGORIES: ['玄幻', '仙侠', '都市', '历史', '科幻', '悬疑', '言情', '游戏', 'R18G', '其他'],

  /* ---- 标签上限 ----
     用户自己输入的标签最多保留几个。这里是唯一定义处，前端各处都读它；
     服务端两份副本（api/publish.js、api/works.js 的 MAX_TAGS）要同步改。 */
  MAX_TAGS: 12,

  /* ---- 阅读器默认值 ---- */
  READER: {
    fontSize: 19,
    lineHeight: 1.95,
    width: 720,
    theme: 'paper',      // paper | sepia | night
    font: 'serif'        // serif | sans
  }
};
