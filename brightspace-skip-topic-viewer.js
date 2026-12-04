// ==UserScript==
// @name         Brightspace: skip topic viewer
// @namespace    colin.brightspace
// @version      1.8
// @description  Skip Brightspace's intermediate topic pages: PDFs open as the direct file (in Firefox's own PDF viewer), and "External Resource" links open their target directly instead of the "Open in New Window" page
// @match        https://purdue.brightspace.com/d2l/le/content/*/viewContent/*
// @run-at       document-start
// @grant        window.close
// @grant        GM_openInTab
// ==/UserScript==

(() => {
  'use strict';

  // Topic page:  /d2l/le/content/{orgUnitId}/viewContent/{topicId}/View
  // Direct file: /d2l/le/content/{orgUnitId}/topics/files/download/{topicId}/DirectFileTopicDownload
  const m = location.pathname.match(/\/d2l\/le\/content\/(\d+)\/viewContent\/(\d+)/);
  if (!m) return;
  const [, orgUnitId, topicId] = m;

  // Only act on middle-clicks / Ctrl+clicks, i.e. fresh tabs opened in the
  // background. A normal click gets the regular Brightspace viewer.
  //
  // "Hidden" alone isn't enough: a normal click on a Link topic in the content
  // list also runs Brightspace's own onclick, which opens the external URL in
  // a new *foreground* tab while this tab navigates to the topic page behind
  // it, so this tab is hidden too. What tells them apart is that a normal click
  // navigates the existing tab (history.length >= 2), while a middle-clicked
  // tab starts with only this page in its history.
  if (document.visibilityState !== 'hidden') return;
  if (history.length > 1) return;

  let done = false;
  function go(url) {
    if (done) return;
    done = true;
    // Let Tampermonkey open the target in its own tab. That tab belongs to the
    // browser, not to this page, so closing this tab can't cancel its load
    // and there's nothing to wait for.
    GM_openInTab(new URL(url, location.origin).href, { active: false, insert: true });
    window.close(); // allowed because of "@grant window.close"
  }

  // ---- PDF topics -------------------------------------------------------

  const directUrl =
    `${location.origin}/d2l/le/content/${orgUnitId}/topics/files/download/${topicId}/DirectFileTopicDownload`;

  // Ask the server what the topic actually is, so non-PDF topics
  // (HTML pages, links, videos, Word files...) are left alone.
  async function isPdf(method) {
    const res = await fetch(directUrl, {
      method,
      credentials: 'same-origin',
      headers: method === 'GET' ? { Range: 'bytes=0-0' } : {},
    });
    if (!res.ok && res.status !== 206) return false;
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const disp = (res.headers.get('content-disposition') || '').toLowerCase();
    try { res.body?.cancel(); } catch (_) {}
    return type.includes('application/pdf') || /\.pdf["';\s]*$/.test(disp) || disp.includes('.pdf');
  }

  (async () => {
    let pdf = false;
    try { pdf = await isPdf('HEAD'); } catch (_) {}
    if (!pdf) pdf = await isPdf('GET'); // some servers don't answer HEAD properly
    if (pdf) go(directUrl);
  })().catch((e) => console.warn('[skip topic viewer] PDF check failed, leaving page as-is:', e));

  // ---- External Resource (LTI link) topics -------------------------------

  // The "Open in New Window" button has no href. Its click handler lives in
  // the page's "__g1" handler table in an inline script (JSON-escaped):
  //   "12":"{\"_type\":\"func\",\"N\":\"D2L.LE.Content.Desktop.Topic.OpenInNewWindow\",\"P\":[\"<url>\"]}"
  // where <url> is either
  //   - LTI links:   /d2l/common/dialogs/quickLink/quickLink.d2l?…&contentTopicId={topicId}
  //   - plain links: the external URL itself (no topic id)
  // The table also has entries for the previous/next topics when those are
  // external too; the "<" / ">" buttons call them via onclick="D2L.O("__g1",N)()",
  // while the "Open in New Window" button is bound programmatically.
  function findExternalUrl() {
    const button = [...document.querySelectorAll('#ContentView button')]
      .find((b) => /open in new window/i.test(b.textContent));
    if (!button) return null;

    const re = /"(\d+)"\s*:\s*"\{\\"_type\\":\\"func\\",\\"N\\":\\"D2L\.LE\.Content\.Desktop\.Topic\.OpenInNewWindow\\",\\"P\\":\[\\"([^"]*?)\\"\]/g;
    const unescape = (raw) => raw
      .replace(/\\+\//g, '/')
      .replace(/\\+u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

    const candidates = [];
    for (const s of document.scripts) {
      if (!s.textContent.includes('OpenInNewWindow')) continue;
      for (const [, key, raw] of s.textContent.matchAll(re)) candidates.push({ key, url: unescape(raw) });
    }
    if (!candidates.length) return null;

    // 1. LTI link that names this topic.
    const byTopic = candidates.find((c) => {
      try { return new URL(c.url, location.origin).searchParams.get('contentTopicId') === topicId; }
      catch (_) { return false; }
    });
    if (byTopic) return byTopic.url;

    // 2. The one entry no onclick attribute points at (i.e. not prev/next).
    const referenced = new Set();
    for (const el of document.querySelectorAll('[onclick]')) {
      for (const [, n] of el.getAttribute('onclick').matchAll(/D2L\.O\("__g1",\s*(\d+)\)/g)) referenced.add(n);
    }
    const rest = candidates.filter((c) => !referenced.has(c.key));
    return rest.length === 1 ? rest[0].url : null;
  }

  function onDomReady() {
    try {
      const url = findExternalUrl();
      if (url) go(url);
    } catch (e) {
      console.warn('[skip topic viewer] external-resource check failed, leaving page as-is:', e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onDomReady, { once: true });
  } else {
    onDomReady();
  }
})();
