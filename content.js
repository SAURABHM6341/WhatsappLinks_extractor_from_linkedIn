// content.js — FINAL, DOM-LOCKED, SAFE VERSION
(() => {
  const STORAGE_KEY = "collectedLinks";

  const CONFIG_DEFAULTS = {
    postSelector: "div.fie-impression-container",
    maxPosts: 100,
    maxComments: 50,
    waitPostMs: 12000,
    scrollStep: 600,
    idleWait: 900
  };

  const SHORT_HOSTS = new Set([
    "lnkd.in","bit.ly","t.co","tinyurl.com","rb.gy","goo.gl",
    "ow.ly","buff.ly","bitly.com","shorturl.at","is.gd","rebrand.ly"
  ]);

  const LINKEDIN_SHORT_HOSTS = new Set(["lnkd.in"]);

  const IGNORE_HOST_CONTAINS = ["linkedin.com","licdn.com"];

  const ALL_LINK_REGEX = /https?:\/\/[^\s)"]+/gi;
  // Comprehensive WhatsApp link detection
  const WHATSAPP_RE = /(https?:\/\/)?(www\.)?(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com|chat\.whatsapp\.com|call\.whatsapp\.com|whatsapp\.com|whatsapp:\/\/|intent:\/\/.*whatsapp)[^\s"'<>]*/gi;
  // LinkedIn redirect/outgoing URL patterns
  const LINKEDIN_REDIRECT_RE = /(https?:\/\/)?(www\.)?(lnkd\.in\/[a-zA-Z0-9]+|linkedin\.com\/(safety\/go|redir\/redirect|outgoing)\?url=)[^\s"'<>]*/gi;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  chrome.runtime.sendMessage({ type: "CONTENT_READY" });

  /* ------------------ helpers ------------------ */

  function normalize(url) {
    try {
      const u = new URL(url.trim(), location.href);
      return u.protocol + "//" + u.hostname + u.pathname + (u.search || "");
    } catch {
      return url.trim();
    }
  }

  function hostname(url) {
    try { return new URL(url, location.href).hostname.toLowerCase(); }
    catch { return ""; }
  }

  function isIgnoredHost(h) {
    return IGNORE_HOST_CONTAINS.some(x => h.includes(x));
  }

  function extractLinks(el) {
    const set = new Set();
    el.querySelectorAll("a[href]").forEach(a => a.href && set.add(a.href.trim()));
    const text = el.innerText || "";
    (text.match(ALL_LINK_REGEX) || []).forEach(m => set.add(m.trim()));
    return [...set];
  }

  function getPostLink(post) {
    try {
      // Try to find post ID from data attributes
      const dataId = post.getAttribute('data-id') || post.querySelector('[data-id]')?.getAttribute('data-id');
      if (dataId) {
        const match = dataId.match(/activity[:\-]([0-9]+)/);
        if (match) return `https://www.linkedin.com/feed/update/urn:li:activity:${match[1]}/`;
      }
      
      // Try to find permalink in post
      const timeLink = post.querySelector('a.feed-shared-actor__sub-description, a[href*="/feed/update/"], a[href*="activity-"]');
      if (timeLink?.href) return timeLink.href;
      
      // Fallback: look for post URN in comments or elsewhere
      const urnMatch = (post.innerHTML || '').match(/urn:li:activity:([0-9]+)/);
      if (urnMatch) return `https://www.linkedin.com/feed/update/urn:li:activity:${urnMatch[1]}/`;
      
      return location.href; // fallback to current page
    } catch {
      return location.href;
    }
  }

  async function readStore() {
    return new Promise(res => {
      chrome.storage.local.get([STORAGE_KEY], r => {
        const d = r[STORAGE_KEY] || { confirmed: [], unconfirmed: [], other: [] };
        d.confirmed ||= []; d.unconfirmed ||= []; d.other ||= [];
        res(d);
      });
    });
  }

  async function writeStore(d) {
    return new Promise(res => chrome.storage.local.set({ [STORAGE_KEY]: d }, res));
  }

  function exists(d, norm) {
    return [...d.confirmed, ...d.unconfirmed, ...d.other]
      .some(x => x.normalizedUrl === norm);
  }

  async function save(item, type) {
    const d = await readStore();
    if (exists(d, item.normalizedUrl)) return false;
    d[type].push(item);
    await writeStore(d);
    return true;
  }

  function sendProgress(s) {
    chrome.runtime.sendMessage({ type: "PROGRESS", ...s });
  }

  async function waitStable(el, maxMs) {
    let last = "", stable = 0;
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const now = el.innerText || "";
      if (now.length > 20 && now.length === last.length) {
        if (++stable >= 3) return;
      } else stable = 0;
      last = now;
      await sleep(400);
    }
  }

  /* ------------------ DOM-safe actions ------------------ */

  function expandPost(post) {
    // Click "see more" button to expand full post content
    post.querySelectorAll(
      'button.feed-shared-inline-show-more-text__see-more-less-toggle'
    ).forEach(b => {
      try {
        if (b.offsetParent !== null) b.click();
      } catch (e) { /* ignore */ }
    });
  }

  async function openComments(post) {
    // Find comment button by aria-label containing "comment" (not repost)
    const buttons = post.querySelectorAll('button[aria-label]');
    for (const btn of buttons) {
      const label = btn.getAttribute('aria-label') || '';
      if (label.toLowerCase().includes('comment') && !label.toLowerCase().includes('repost')) {
        try {
          if (btn.offsetParent !== null) {
            btn.click();
            await sleep(1000);
            return true;
          }
        } catch (e) { /* ignore */ }
      }
    }
    return false;
  }

  async function loadMoreComments(post, maxComments) {
    let count = 0;
    let noButtonCount = 0;
    while (count < maxComments) {
      // Find "Load more comments" button
      const btn = post.querySelector(
        'button.comments-comments-list__load-more-comments-button--cr'
      ) || [...post.querySelectorAll('button')].find(b => 
        (b.textContent || '').toLowerCase().includes('load more comments')
      );
      
      if (!btn) {
        noButtonCount++;
        if (noButtonCount > 2) break; // No button found after 2 attempts
        await sleep(800);
        continue;
      }
      
      try {
        // Scroll button into view
        btn.scrollIntoView({ block: "center", behavior: "smooth" });
        await sleep(400);
        btn.click();
        await sleep(1500);
        count++;
        noButtonCount = 0; // Reset counter after successful click
      } catch (e) {
        break;
      }
    }
  }

  function getCommentThreads(post) {
    // Get all comment articles
    return [...post.querySelectorAll("article.comments-comment-entity")];
  }

  function expandComment(comment) {
    // Expand "see more" in comments
    comment.querySelectorAll(
      'button.feed-shared-inline-show-more-text__see-more-less-toggle, .comments-comment-item__inline-show-more-text button'
    ).forEach(b => {
      try {
        if (b.offsetParent !== null) b.click();
      } catch (e) { /* ignore */ }
    });
  }

  /* ------------------ scanning ------------------ */

  async function scanLinksFromNode(node, stats, postElement) {
    const links = extractLinks(node);
    const postLink = postElement ? getPostLink(postElement) : location.href;
    
    for (const l of links) {
      const host = hostname(l);
      
      // Special handling for LinkedIn shortened URLs - don't ignore them
      const isLinkedInShortened = LINKEDIN_SHORT_HOSTS.has(host);
      
      if (!host || (!isLinkedInShortened && isIgnoredHost(host))) continue;

      const item = {
        normalizedUrl: normalize(l),
        foundUrl: l,
        pageUrl: location.href,
        postLink: postLink,
        snippet: (node.innerText || "").slice(0, 400),
        timestamp: new Date().toISOString()
      };

      // Check if it's a WhatsApp link (including various formats)
      const isWhatsApp = WHATSAPP_RE.test(l) || 
        /wa\.me|whatsapp\.com|api\.whatsapp|chat\.whatsapp|web\.whatsapp|call\.whatsapp|whatsapp:\/\//i.test(l);
      
      // Check if it's a LinkedIn redirect URL
      const isLinkedInRedirect = LINKEDIN_REDIRECT_RE.test(l);
      
      if (isWhatsApp) {
        if (await save(item, "confirmed")) stats.linksFound++;
      } else if (isLinkedInRedirect || SHORT_HOSTS.has(host)) {
        // LinkedIn redirects and shortened links that might redirect to WhatsApp
        if (await save(item, "unconfirmed")) stats.linksFound++;
      } else {
        // Other external links (skip or collect based on preference)
        // Commenting out to focus only on WhatsApp-related links
        // if (await save(item, "other")) stats.linksFound++;
      }
    }
  }

  async function scanPost(post, stats, cfg) {
    if (post.dataset.scanned) return;
    post.dataset.scanned = "1";

    // Scroll post into view
    post.scrollIntoView({ block: "center", behavior: "smooth" });
    await sleep(600);

    // Expand post content
    expandPost(post);
    await sleep(400);
    
    // Wait for content to stabilize
    await waitStable(post, cfg.waitPostMs);

    // Scan post content for links (pass post element for link extraction)
    await scanLinksFromNode(post, stats, post);

    // Open comments section
    const commentsOpened = await openComments(post);
    if (commentsOpened) {
      await sleep(1500); // Wait longer for comments section to fully load
      
      // Load more comments up to limit
      await loadMoreComments(post, cfg.maxComments);
      await sleep(800);

      // Get all comment threads
      const comments = getCommentThreads(post);
      stats.commentsScanned += comments.length;

      // Scan each comment (pass post element for link extraction)
      for (const c of comments) {
        expandComment(c);
        await sleep(200);
        await scanLinksFromNode(c, stats, post);
      }
    }

    stats.postsScanned++;
    sendProgress(stats);
  }

  /* ------------------ runner ------------------ */

  async function run(cfg = {}) {
    const cfgFinal = { ...CONFIG_DEFAULTS, ...cfg };
    const stats = { postsScanned: 0, commentsScanned: 0, linksFound: 0 };
    sendProgress(stats);

    while (stats.postsScanned < cfgFinal.maxPosts) {
      const posts = [...document.querySelectorAll(cfgFinal.postSelector)]
        .filter(p => !p.dataset.scanned);

      if (!posts.length) {
        window.scrollBy(0, cfgFinal.scrollStep);
        await sleep(1200);
        continue;
      }

      for (const p of posts) {
        if (stats.postsScanned >= cfgFinal.maxPosts) break;
        await scanPost(p, stats, cfgFinal);
        await sleep(cfgFinal.idleWait);
      }
    }

    sendProgress({ ...stats, finished: true });
  }

  chrome.runtime.onMessage.addListener((msg, _, sendResponse) => {
    if (msg?.type === "START_ACTIVE") {
      run(msg.config || {});
      sendResponse({ ok: true });
    }
  });
})();
