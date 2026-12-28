// ==UserScript==
// @name         NotebookLM - Bulk Delete Owned Notebooks
// @namespace    http://tampermonkey.net/
// @version      1.0.0
// @homepageURL  https://github.com/mongkokman91/userscripts/blob/main/scripts/NotebookLM%20-%20Bulk%20Delete%20Owned%20Notebooks.user.js
// @updateURL    https://raw.githubusercontent.com/mongkokman91/userscripts/main/scripts/NotebookLM%20-%20Bulk%20Delete%20Owned%20Notebooks.user.js
// @downloadURL  https://raw.githubusercontent.com/mongkokman91/userscripts/main/scripts/NotebookLM%20-%20Bulk%20Delete%20Owned%20Notebooks.user.js
// @description  Preview private owned notebooks on the home list; bulk-delete only after two explicit confirmations. Never auto-runs.
// @author       You
// @match        https://notebook.google.com/*
// @match        https://notebooklm.google.com/*
// @noframes
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';
  const HOSTS = new Set(['notebook.google.com', 'notebooklm.google.com']);
  const SECTION_NAMES = new Set(['recent notebooks', 'my notebooks']);
  const LABELS = ['title', 'sources', 'created', 'visibility', 'role', 'actions'];
  const PRIVATE_LABELS = new Set([
    'private', 'not shared', 'only you', 'only me',
    'indicator that this project is private', 'indicator that this notebook is private',
    'indicator that this project is not shared', 'indicator that this notebook is not shared'
  ]);
  let busy = false;

  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  const lower = s => norm(s).toLowerCase();
  const all = (el, selector) => [...el.querySelectorAll(selector)];
  const text = el => norm(el?.innerText || el?.textContent);
  const label = el => norm(el?.getAttribute('aria-label') || el?.getAttribute('title') || text(el));
  const visible = el => !!el?.isConnected && !el.closest('[hidden]') &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' &&
    getComputedStyle(el).display !== 'none';
  const shown = (el, selector) => all(el, selector).filter(visible);
  const exactly = (items, reason) => {
    if (items.length !== 1) throw Error(reason + ' (found ' + items.length + ').');
    return items[0];
  };
  const unique = items => [...new Set(items)];
  const safeHome = () => {
    const u = new URL(location.href);
    if (!HOSTS.has(u.hostname) || u.protocol !== 'https:' || u.pathname !== '/' ||
        [...u.searchParams.keys()].some(k => !['authuser','pageId','from'].includes(k)) || u.hash)
      throw Error('Open the Notebook home page, not Search or a notebook.');
  };
  const currentAccount = () => {
    const button = exactly(shown(document, 'button,[role="button"]').filter(el =>
      /^Google Account:/i.test(label(el))), 'Cannot identify exactly one signed-in Google account');
    return label(button);
  };
  const ensureAccount = expected => {
    safeHome();
    if (currentAccount() !== expected) throw Error('The signed-in account changed.');
  };
  const sectionFor = table => {
    const headings = shown(document, 'h2,[role="heading"][aria-level="2"]');
    const before = headings.filter(h => h.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING);
    return before.length ? lower(text(before.at(-1))) : '';
  };
  const cells = row => all(row, ':scope > td,:scope > th,:scope > [role="cell"],:scope > [role="gridcell"],:scope > [role="columnheader"]');
  const rowsFor = table => shown(table, 'tr,[role="row"]').filter(row => row.closest('table,[role="table"]') === table);
  const canonicalId = a => {
    try {
      const u = new URL(a.getAttribute('href'), location.href);
      if (!HOSTS.has(u.hostname) || u.protocol !== 'https:') return '';
      return /^\/notebook\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/?$/i.exec(u.pathname)?.[1].toLowerCase() || '';
    } catch (_) { return ''; }
  };
  const visibilityLabels = cell => unique([text(cell), ...[cell,...all(cell,'[aria-label],[aria-description],[title],[mattooltip],[data-tooltip]')].flatMap(el =>
    [el.getAttribute('aria-label'),el.getAttribute('aria-description'),el.getAttribute('title'),el.getAttribute('mattooltip'),el.getAttribute('data-tooltip')])]
    .map(lower).filter(Boolean));
  const privateOnly = cell => {
    const labels = visibilityLabels(cell);
    return labels.some(s => PRIVATE_LABELS.has(s)) &&
      !labels.some(s => /\b(?:public|shared|restricted|anyone|link)\b/.test(s) && !PRIVATE_LABELS.has(s));
  };
  const actionFor = cell => shown(cell,'button,[role="button"]').filter(el => lower(label(el)) === 'project actions');

  function collectInventory() {
    safeHome();
    const account = currentAccount();
    const table = exactly(shown(document,'table,[role="table"]').filter(t => SECTION_NAMES.has(sectionFor(t))),
      'Switch to List view and open All or My notebooks (one personal notebook table is required)');
    const rows = rowsFor(table);
    const header = exactly(rows.filter(row => {
      const names = cells(row).map(c => lower(text(c)));
      return LABELS.every(k => names.includes(k));
    }), 'Notebook list columns have changed');
    const columns = cells(header).map(c => lower(text(c)));
    if (LABELS.some(k => columns.filter(c => c === k).length !== 1))
      throw Error('Notebook columns are ambiguous.');
    const cell = (row, k) => cells(row)[columns.indexOf(k)];
    const eligible = [], skipped = [];
    const seen = new Set();
    for (const row of rows) {
      if (row === header) continue;
      const title = text(cell(row,'title')) || '(untitled/unknown row)';
      if (cells(row).length !== columns.length) {
        skipped.push({title,reason:'Unrecognized row structure'}); continue;
      }
      const role = lower(text(cell(row,'role')));
      if (role !== 'owner') {
        skipped.push({title,reason:'Role is ' + (role || 'unverified')}); continue;
      }
      if (!privateOnly(cell(row,'visibility'))) {
        skipped.push({title,reason:'Visibility is shared, public or unverified'}); continue;
      }
      const links = shown(cell(row,'title'),'a[href]').filter(a => canonicalId(a));
      const actions = actionFor(cell(row,'actions'));
      if (links.length !== 1 || actions.length !== 1 || !text(links[0])) {
        skipped.push({title,reason:'Unverified notebook link, title or action'}); continue;
      }
      const id = canonicalId(links[0]);
      if (seen.has(id)) throw Error('Duplicate notebook identity found; nothing will be selected.');
      seen.add(id);
      eligible.push({id,title:text(links[0]),action:actions[0]});
    }
    return {account,eligible,skipped};
  }

  const stamp = records => JSON.stringify(records.map(r => [r.id,r.title]).sort((a,b) => a[0].localeCompare(b[0])));
  const sameInventory = (expected, current) => expected.account === current.account &&
    stamp(expected.eligible) === stamp(current.eligible);
  const menus = () => shown(document,'[role="menu"]');
  const dialogs = () => unique(shown(document,'[role="dialog"],dialog[open],[role="alertdialog"]'));
  function deleteAction(container) {
    return exactly(shown(container,'button,[role="menuitem"],[role="button"]').filter(el =>
      ['delete','delete notebook','permanently delete'].includes(lower(label(el))) &&
      !el.disabled && el.getAttribute('aria-disabled') !== 'true'),
      'The native Delete control is missing or ambiguous');
  }
  function verifiedDialog(d, title) {
    const contents = text(d);
    const phrase = lower(contents);
    if (!/\bdelet(?:e|ed|ing|ion)\b/.test(phrase) ||
        !/\b(?:permanent|permanently|cannot be undone|can.t be undone|irreversible|can not be undone)\b/.test(phrase))
      throw Error('The native dialog does not clearly describe permanent deletion.');
    const quoted = ['"' + title + '"', '“' + title + '”', "'" + title + "'", '‘' + title + '’'];
    const named = quoted.some(q => contents.includes(q)) ||
      shown(d,'p,span,strong,b,h1,h2,h3,[role="heading"]').some(el => text(el) === title);
    if (!named) throw Error('Native dialog does not identify the selected notebook by its exact title.');
    return deleteAction(d);
  }
  const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
  async function waitUntil(check, reason, alive, ms = 8000) {
    const deadline = Date.now()+ms;
    do {
      if (!alive()) throw Error('Stopped by you.');
      const result = check();
      if (result) return result;
      await pause(100);
    } while (Date.now()<deadline);
    throw Error(reason);
  }

  function element(tag, content) {
    const e = document.createElement(tag);
    if (content !== undefined) e.textContent = content;
    return e;
  }
  function styled(el, css) { Object.assign(el.style,css); return el; }
  function makePanel(snapshot) {
    return new Promise(resolve => {
      const panel = element('dialog');
      panel.id = 'notebooklm-bulk-delete-preview';
      styled(panel,{width:'min(680px,92vw)',maxHeight:'85vh',padding:'20px',color:'#f4f4f4',
        background:'#202124',border:'2px solid #e99b97',borderRadius:'12px',boxSizing:'border-box',font:'14px system-ui'});
      const n = snapshot.eligible.length, phrase = 'DELETE ' + n + ' OWNED NOTEBOOKS';
      panel.append(element('h2','Preview: ' + n + ' private owned notebooks'),
        element('p',snapshot.account),
        element('p','Only notebooks loaded in the personal List view with Owner + verified private visibility qualify. Featured, public/shared, Viewer/Editor, and unverified rows are excluded. Load more notebooks before previewing if needed.'),
        element('p','WARNING: Deletion may be permanent, including notebook notes, sources within the notebook, and generated content. This is not a backup. Review every title.'));
      const list = styled(element('ol'),{maxHeight:'33vh',overflow:'auto',border:'1px solid #777',padding:'8px 8px 8px 32px'});
      snapshot.eligible.forEach(r => list.append(element('li',r.title+' [ID '+r.id.slice(-8)+']')));
      panel.append(list);
      if (snapshot.skipped.length) {
        const details=element('details'); details.append(element('summary',snapshot.skipped.length+' excluded / uncertain rows'));
        const excluded=styled(element('ul'),{maxHeight:'20vh',overflow:'auto'});
        snapshot.skipped.forEach(r=>excluded.append(element('li',r.title+' — '+r.reason)));
        details.append(excluded);panel.append(details);
      }
      panel.append(element('p','To authorize this exact preview, type: ' + phrase));
      const input = styled(element('input'),{width:'100%',padding:'8px',boxSizing:'border-box',color:'#fff',background:'#38393b'});
      input.type='text';input.autocomplete='off';input.spellcheck=false;
      input.setAttribute('aria-label','Type the exact deletion confirmation phrase');
      const cancel=element('button','Cancel'), proceed=element('button','Review final warning');
      proceed.disabled=true;styled(proceed,{marginLeft:'12px',color:'#fff',background:'#a92c24',padding:'8px'});
      const finish = result => { if (panel.open) panel.close(); panel.remove(); resolve(result); };
      cancel.addEventListener('click',()=>finish(false));
      panel.addEventListener('cancel',e=>{e.preventDefault();finish(false);});
      input.addEventListener('input',()=>{proceed.disabled=input.value!==phrase;});
      proceed.addEventListener('click',()=>{if(input.value===phrase)finish(true);});
      panel.append(input,element('br'),element('br'),cancel,proceed);
      document.body.append(panel);panel.showModal();input.focus();
    });
  }
  function makeProgress() {
    const panel=styled(element('section'),{position:'fixed',bottom:'18px',right:'18px',zIndex:'2147483647',
      background:'#202124',color:'#fff',border:'2px solid #e99b97',padding:'12px',maxWidth:'min(440px,90vw)'});
    const status=element('p','Starting…'), stop=element('button','Stop after current native confirmation');
    let stopped=false;
    stop.addEventListener('click',()=>{stopped=true;stop.disabled=true;status.textContent='Stopping…';});
    panel.append(status,stop);document.body.append(panel);
    return {alive:()=>!stopped,report:s=>{status.textContent=s;},close:()=>panel.remove()};
  }

  async function runBatch(snapshot, progress, verified) {
    const expected={account:snapshot.account,eligible:snapshot.eligible.slice()};
    while(expected.eligible.length) {
      if (!progress.alive()) throw Error('Stopped by you.');
      ensureAccount(expected.account);
      const fresh=collectInventory();
      if (!sameInventory(expected,fresh)) throw Error('The loaded owner inventory changed. Reopen the preview.');
      if (menus().length || dialogs().length) throw Error('An unrelated menu or dialog is open.');
      const target=expected.eligible[0];
      const row=exactly(fresh.eligible.filter(r=>r.id===target.id && r.title===target.title),'Notebook identity changed');
      progress.report('Checking '+target.title+' ('+(verified.length+1)+' of '+snapshot.eligible.length+')…');
      row.action.click();
      const menu=await waitUntil(()=>menus().length===1 ? menus()[0] : null,'Native notebook actions did not open.',progress.alive);
      ensureAccount(expected.account);
      if (!sameInventory(expected,collectInventory()) || dialogs().length) throw Error('Inventory or dialog changed while opening the menu.');
      deleteAction(menu).click();
      const dialog=await waitUntil(()=>dialogs().length===1 ? dialogs()[0] : null,'Native confirmation dialog did not open.',progress.alive);
      ensureAccount(expected.account);
      if (!sameInventory(expected,collectInventory())) throw Error('Inventory changed before native confirmation.');
      const nativeDelete=verifiedDialog(dialog,target.title);
      if (!progress.alive()) throw Error('Stopped by you before native confirmation.');
      nativeDelete.click();
      // No retries. Count success only after the exact row is gone and the native dialog closes.
      const remaining={account:expected.account,eligible:expected.eligible.slice(1)};
      const complete=await waitUntil(()=>{
        ensureAccount(expected.account);
        if (dialogs().length || menus().length) return null;
        const now=collectInventory();
        if (sameInventory(expected,now)) return null;
        if (!sameInventory(remaining,now)) throw Error('Unexpected inventory change after native confirmation.');
        return now;
      },'Could not verify that the notebook was removed. Do not retry blindly.',()=>true,15000);
      if (!complete) throw Error('Unverified deletion result.');
      verified.push(target.title);expected.eligible.shift();
      progress.report('Verified removed '+verified.length+' of '+snapshot.eligible.length+'.');
    }
  }

  async function openPreview() {
    if (busy) return;
    busy=true; let progress=null; const verified=[];
    try {
      const snapshot=collectInventory();
      if (!snapshot.eligible.length) {
        window.alert('No eligible private owned notebooks in the loaded personal List view. Shared/public/viewer and uncertain rows are never selected.');
        return;
      }
      if (menus().length || dialogs().length) throw Error('Close existing menus/dialogs before starting.');
      if (!(await makePanel(snapshot))) return;
      const n=snapshot.eligible.length;
      if (!window.confirm('FINAL WARNING: Permanently delete the '+n+' private owned notebooks just previewed for '+snapshot.account+'? This may not be recoverable. Cancel to make no changes.')) return;
      if (!sameInventory(snapshot,collectInventory())) throw Error('Account or notebook list changed. Reopen the preview.');
      progress=makeProgress();
      await runBatch(snapshot,progress,verified);
      window.alert('Verified removal of '+verified.length+' of '+n+' previewed notebooks. Other rows were not touched. Check the list; if it loads more, reopen the preview.');
    } catch(e) {
      window.alert('Stopped: '+(e?.message||e)+'\nVerified removed before stop: '+verified.length+
        '. Review the current page and any open native dialog before starting again. No blind retries.');
    } finally {progress?.close();busy=false;}
  }

  // The only browser entry point is a manual userscript-menu command.
  // Importing or loading a page does not click, delete, store data or make network requests.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports={collectInventory,sameInventory,verifiedDialog,deleteAction,openPreview};
  } else if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('NotebookLM: preview / bulk delete owned notebooks',openPreview);
  }
})();
