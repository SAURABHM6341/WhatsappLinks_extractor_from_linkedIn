// popup.js — replacement: shows confirmed/unconfirmed/other lists, exports CSV with `type` column
(() => {
  const STORAGE_KEY = "collectedLinks";

  const $ = (s) => document.querySelector(s);
  const btnStart = $("#btn-start");
  const btnStop = $("#btn-stop");
  const btnScan = $("#btn-scan");
  const btnExport = $("#btn-export");
  const btnClear = $("#btn-clear");
  const selPost = $("#sel-post");
  const maxPostsEl = $("#max-posts");
  const maxCommentsEl = $("#max-comments");

  const statusEl = $("#status");
  const summaryEl = $("#summary");
  const listEl = $("#list");
  const progressBar = $("#progress-bar");

  // defaults
  if (!selPost.value) selPost.value = "div.fie-impression-container";
  if (!maxPostsEl.value) maxPostsEl.value = 50;
  if (!maxCommentsEl.value) maxCommentsEl.value = 20;

  function setStatus(t) { statusEl.textContent = "Status: " + t; }

  function runtimeSend(msg) {
    return new Promise(res => {
      chrome.runtime.sendMessage(msg, (r) => {
        if (chrome.runtime.lastError) res({ ok: false, error: chrome.runtime.lastError.message });
        else res(r || { ok: false, error: "No response" });
      });
    });
  }

  async function readStorage() {
    return new Promise(resolve => {
      chrome.storage.local.get([STORAGE_KEY], (res) => {
        const obj = res[STORAGE_KEY] || { confirmed: [], unconfirmed: [], other: [] };
        obj.confirmed = obj.confirmed || [];
        obj.unconfirmed = obj.unconfirmed || [];
        obj.other = obj.other || [];
        resolve(obj);
      });
    });
  }

  async function clearStorage() {
    return new Promise(resolve => {
      const payload = {};
      payload[STORAGE_KEY] = { confirmed: [], unconfirmed: [], other: [] };
      chrome.storage.local.set(payload, () => resolve());
    });
  }

  function renderSection(title, items) {
    const wrapper = document.createElement("div");
    wrapper.className = "section";
    const h = document.createElement("h4");
    h.textContent = `${title} (${items.length})`;
    wrapper.appendChild(h);
    if (!items.length) {
      const msg = document.createElement("div");
      msg.className = "meta";
      msg.textContent = "none";
      wrapper.appendChild(msg);
      return wrapper;
    }
    items.slice().reverse().forEach(it => {
      const row = document.createElement("div");
      row.className = "item";
      const a = document.createElement("a");
      a.href = it.foundUrl || it.normalizedUrl;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = it.foundUrl || it.normalizedUrl;
      const meta = document.createElement("div");
      meta.className = "meta";
      meta.textContent = `${it.pageUrl || ""} • ${it.timestamp ? new Date(it.timestamp).toLocaleString() : ""}`;
      if (it.postLink) {
        const postA = document.createElement("a");
        postA.href = it.postLink;
        postA.target = "_blank";
        postA.rel = "noopener noreferrer";
        postA.textContent = " 📌 Post link";
        postA.style.color = "#0073b1";
        postA.style.marginLeft = "10px";
        meta.appendChild(postA);
      }
      const snip = document.createElement("div");
      snip.className = "meta";
      snip.textContent = it.snippet || "";
      row.appendChild(a);
      row.appendChild(meta);
      row.appendChild(snip);
      wrapper.appendChild(row);
    });
    return wrapper;
  }

  async function refreshUI() {
    const obj = await readStorage();
    listEl.innerHTML = "";
    const confirmedSect = renderSection("CONFIRMED (WhatsApp groups)", obj.confirmed);
    const unconfirmedSect = renderSection("UNCONFIRMED (shortened / needs verification)", obj.unconfirmed);
    const otherSect = renderSection("OTHER (external)", obj.other);
    listEl.appendChild(confirmedSect);
    listEl.appendChild(unconfirmedSect);
    listEl.appendChild(otherSect);
    const total = obj.confirmed.length + obj.unconfirmed.length + obj.other.length;
    summaryEl.textContent = `${total} links • ${obj.confirmed.length} confirmed • ${obj.unconfirmed.length} unconfirmed • ${obj.other.length} other`;
    // simple progress relative to configured max posts
    const maxPosts = Number(maxPostsEl.value) || 50;
    progressBar.style.width = `${Math.min(100, Math.round((total / maxPosts) * 100))}%`;
  }

  // PROGRESS updates
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === "PROGRESS") {
      const ps = msg.postsScanned ?? 0;
      const cs = msg.commentsScanned ?? 0;
      const ls = msg.linksFound ?? 0;
      if (msg.finished) {
        setStatus(`Done — posts ${ps}, comments ${cs}, links ${ls}`);
        progressBar.style.width = "100%";
        // refresh after small delay to let storage settle
        setTimeout(() => refreshUI(), 300);
      } else {
        setStatus(`Scanning — posts ${ps}, comments ${cs}, links ${ls}`);
        summaryEl.textContent = `${ps} posts • ${cs} comments • ${ls} links`;
        const maxPosts = Number(maxPostsEl.value) || 50;
        progressBar.style.width = `${Math.min(100, Math.round((ps / maxPosts) * 100))}%`;
      }
    }
  });

  // keep UI live when storage changes
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[STORAGE_KEY]) refreshUI();
  });

  btnStart.addEventListener("click", async () => {
    setStatus("starting...");
    const cfg = { maxPosts: Number(maxPostsEl.value) || 50, maxComments: Number(maxCommentsEl.value) || 20, postSelector: selPost.value || "div.fie-impression-container" };
    const r = await runtimeSend({ type: "START_ACTIVE", config: cfg });
    if (!r.ok) setStatus("Error: " + (r.error || "failed"));
    else setStatus("active");
  });

  btnStop.addEventListener("click", async () => {
    setStatus("stopping...");
    const r = await runtimeSend({ type: "STOP_ACTIVE" });
    if (!r.ok) setStatus("Error: " + (r.error || "failed"));
    else setStatus("idle");
  });

  btnScan.addEventListener("click", async () => {
    setStatus("quick scan...");
    const cfg = { maxPosts: 6, maxComments: Number(maxCommentsEl.value) || 20, postSelector: selPost.value || "div.fie-impression-container" };
    const r = await runtimeSend({ type: "FORCE_SCAN", config: cfg });
    if (!r.ok) setStatus("Error: " + (r.error || "failed"));
    else setTimeout(async () => { await refreshUI(); setStatus("idle"); }, 900);
  });

  btnExport.addEventListener("click", async () => {
    const obj = await readStorage();
    const header = ["type","normalizedUrl","foundUrl","postLink","pageUrl","snippet","timestamp"];
    const allRows = [];
    const pushRows = (type, arr) => {
      for (const r of arr) {
        const row = header.map(h => {
          let val = (h === "type") ? type : (r[h] ?? "");
          if (Array.isArray(val)) val = val.join(";");
          val = String(val).replace(/"/g, '""');
          return `"${val}"`;
        }).join(",");
        allRows.push(row);
      }
    };
    pushRows("confirmed", obj.confirmed || []);
    pushRows("unconfirmed", obj.unconfirmed || []);
    pushRows("other", obj.other || []);
    if (!allRows.length) { alert("No links to export."); return; }
    const csv = [header.join(","), ...allRows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `links_export_${new Date().toISOString().slice(0,19).replace(/[:T]/g,'_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });

  btnClear.addEventListener("click", async () => {
    if (!confirm("Clear saved links?")) return;
    await clearStorage();
    await refreshUI();
    setStatus("idle");
  });

  // initialization
  (async () => {
    await refreshUI();
    setStatus("idle");
  })();
})();
