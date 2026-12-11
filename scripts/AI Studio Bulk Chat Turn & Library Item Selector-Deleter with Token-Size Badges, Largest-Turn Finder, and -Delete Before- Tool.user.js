// ==UserScript==
// @name         AI Studio Bulk Chat Turn & Library Item Selector/Deleter with Token-Size Badges, Largest-Turn Finder, and "Delete Before" Tool
// @namespace    http://tampermonkey.net/
// @version      0.8.0
// @homepageURL  https://github.com/mongkokman91/userscripts/blob/main/scripts/AI%20Studio%20Bulk%20Chat%20Turn%20%26%20Library%20Item%20Selector-Deleter%20with%20Token-Size%20Badges%2C%20Largest-Turn%20Finder%2C%20and%20-Delete%20Before-%20Tool.user.js
// @updateURL    https://raw.githubusercontent.com/mongkokman91/userscripts/main/scripts/AI%20Studio%20Bulk%20Chat%20Turn%20%26%20Library%20Item%20Selector-Deleter%20with%20Token-Size%20Badges%2C%20Largest-Turn%20Finder%2C%20and%20-Delete%20Before-%20Tool.user.js
// @downloadURL  https://raw.githubusercontent.com/mongkokman91/userscripts/main/scripts/AI%20Studio%20Bulk%20Chat%20Turn%20%26%20Library%20Item%20Selector-Deleter%20with%20Token-Size%20Badges%2C%20Largest-Turn%20Finder%2C%20and%20-Delete%20Before-%20Tool.user.js
// @description  In chat view: shows an estimated token-size badge on every turn (self-calibrated against AI Studio's real token count), lets you multi-select and bulk delete turns, select the largest N or all turns above a token threshold, jump directly to the largest turns via a clickable list, and delete everything before a chosen turn. In library view: adds checkboxes and bulk delete (with auto-confirm) for saved prompts. Includes Keep Last 100 with fixed batches and reload verification.
// @author       Your Name Here
// @match        https://aistudio.google.com/prompts/*
// @match        https://aistudio.google.com/library
// @icon         https://www.google.com/s2/favicons?sz=64&domain=google.com
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function() {
    'use strict';

    console.log("AI Studio Bulk Chat Turn & Library Item Selector/Deleter (v0.8.0): Script loading...");

    const aiStudioTurnDeletion = (() => {
        const normalize = text => (text || '').replace(/\s+/g, ' ').trim().toLowerCase();

        function findDeleteCommand(menu, allowAlternateMarkup = false) {
            const itemSelector = allowAlternateMarkup ? 'button, [role="menuitem"]' : 'button.mat-mdc-menu-item';
            return Array.from(menu.querySelectorAll(itemSelector)).find(item => {
                if (allowAlternateMarkup) {
                    const label = normalize(item.textContent);
                    const icon = item.querySelector('.material-symbols-outlined, mat-icon');
                    return label === 'delete' || label.includes('delete turn') ||
                        label.includes('delete message') || normalize(icon?.textContent) === 'delete';
                }

                const label = item.querySelector('.mat-mdc-menu-item-text span:not([aria-hidden="true"])');
                const icon = item.querySelector('.mat-mdc-menu-item-text span.material-symbols-outlined');
                return normalize(label?.textContent) === 'delete' || icon?.textContent.trim() === 'delete';
            }) || null;
        }

        async function initiate(turn, { getTrigger, waitForMenu, closeMenu, allowAlternateMarkup }) {
            const trigger = getTrigger(turn);
            if (!trigger) return { failure: 'missing-trigger' };

            trigger.click();
            const menu = await waitForMenu();
            if (!menu) {
                await closeMenu(trigger, 'missing-menu');
                return { failure: 'missing-menu' };
            }

            const command = findDeleteCommand(menu, allowAlternateMarkup);
            if (!command) {
                await closeMenu(trigger, 'missing-command');
                return { failure: 'missing-command', menu };
            }

            command.click();
            return {};
        }

        return { findDeleteCommand, initiate };
    })();

    // --- Configuration ---
    // Chat View
    const CHAT_CHECKBOX_CLASS = 'gm-chat-select-checkbox';
    const CHAT_SELECTED_CLASS = 'gm-chat-selected';
    const CHAT_MULTI_DELETE_BUTTON_ID = 'gm-chat-multi-delete-button';
    const CHAT_DELETE_BEFORE_CLASS = 'gm-chat-delete-before-item';
    const CHAT_TOKEN_BADGE_CLASS = 'gm-chat-token-badge';
    const CHAT_SIZE_PANEL_ID = 'gm-chat-size-panel';

    // Library View
    const LIB_CHECKBOX_CLASS = 'gm-lib-select-checkbox';
    const LIB_HEADER_CHECKBOX_CLASS = 'gm-lib-header-select-checkbox';
    const LIB_SELECTED_CLASS = 'gm-lib-selected';
    const LIB_MULTI_DELETE_BUTTON_ID = 'gm-lib-multi-delete-button';
    const LIB_CHECKBOX_CELL_CLASS = 'gm-lib-checkbox-cell';
    const LIB_CHECKBOX_HEADER_CLASS = 'gm-lib-checkbox-header';

    // General
    const DELAY_BETWEEN_DELETES_MS = 100; // Increased slightly for confirm dialog stability
    const MENU_APPEAR_DELAY_MS = 0;
    const CONFIRM_DIALOG_WAIT_MS = 100; // Time to wait for the confirmation dialog after clicking menu delete
    const CHARS_PER_TOKEN = 4; // rough heuristic for estimating token count from character count

    // --- State ---
    let selectedChatTurns = new Set();
    let selectedLibraryItems = new Set();
    let isDeleting = false;
    let rapidDeletion;
    let turnTokenEstimates = new Map(); // ms-chat-turn element -> estimated token count
    let calibratedCharsPerToken = CHARS_PER_TOKEN; // refined using AI Studio's own displayed total token count
    let lastActualTotalTokens = null;

    // --- Styles ---
    GM_addStyle(`
        /* --- Chat View Styles --- */
        ms-chat-turn .chat-turn-container {
            position: relative;
            padding-left: 35px !important;
            padding-right: 70px !important;
        }
        .${CHAT_CHECKBOX_CLASS} {
            position: absolute;
            left: 8px;
            top: 12px;
            z-index: 10;
            cursor: pointer;
            transform: scale(1.2);
        }
        .${CHAT_TOKEN_BADGE_CLASS} {
            position: absolute;
            right: 8px;
            top: 10px;
            z-index: 10;
            font-size: 11px;
            font-family: monospace;
            color: #fff;
            padding: 2px 6px;
            border-radius: 4px;
            pointer-events: none;
            white-space: nowrap;
        }
        ms-chat-turn.${CHAT_SELECTED_CLASS} > div {
            background-color: rgba(0, 100, 255, 0.1);
            border-radius: 8px;
        }
        #${CHAT_MULTI_DELETE_BUTTON_ID} {
            margin-left: 10px;
            background-color: #dc3545;
            color: white;
            border: none;
            padding: 5px 10px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 14px;
            opacity: 0.5;
            pointer-events: none;
            transition: opacity 0.2s;
        }
        #${CHAT_MULTI_DELETE_BUTTON_ID}.enabled {
            opacity: 1;
            pointer-events: auto;
        }
        #${CHAT_MULTI_DELETE_BUTTON_ID}:hover.enabled {
            background-color: #c82333;
        }
        #${CHAT_MULTI_DELETE_BUTTON_ID}:disabled {
            background-color: #a0a0a0;
            cursor: not-allowed;
        }
        .${CHAT_DELETE_BEFORE_CLASS} .delete-before-marker {
            margin-right: 8px;
            display: inline-block;
        }

        /* --- Chat Size Panel (token badges + select-largest tools) --- */
        #${CHAT_SIZE_PANEL_ID} {
            position: fixed;
            bottom: 16px;
            right: 16px;
            background: #1e1e1e;
            color: #fff;
            padding: 12px;
            border-radius: 8px;
            font-family: sans-serif;
            font-size: 13px;
            z-index: 100000;
            box-shadow: 0 2px 10px rgba(0,0,0,0.4);
            width: 230px;
        }
        #${CHAT_SIZE_PANEL_ID} .gm-panel-title {
            font-weight: bold;
            margin-bottom: 8px;
        }
        #${CHAT_SIZE_PANEL_ID} .gm-panel-status {
            margin-bottom: 8px;
            opacity: 0.85;
            line-height: 1.4;
        }
        #${CHAT_SIZE_PANEL_ID} .gm-panel-row {
            display: flex;
            gap: 6px;
            margin-bottom: 6px;
        }
        #${CHAT_SIZE_PANEL_ID} input[type=number] {
            width: 50px;
        }
        #${CHAT_SIZE_PANEL_ID} button {
            flex: 1;
            cursor: pointer;
        }
        #${CHAT_SIZE_PANEL_ID} .gm-panel-delete-btn {
            width: 100%;
            background: #c0392b;
            color: #fff;
            border: none;
            padding: 6px;
            border-radius: 4px;
            cursor: pointer;
            margin-top: 4px;
        }
        #${CHAT_SIZE_PANEL_ID} .gm-panel-section-title {
            font-weight: bold;
            margin-top: 8px;
            margin-bottom: 4px;
            border-top: 1px solid #444;
            padding-top: 8px;
        }
        #${CHAT_SIZE_PANEL_ID} .gm-jumplist {
            max-height: 160px;
            overflow-y: auto;
            margin-bottom: 8px;
        }
        #${CHAT_SIZE_PANEL_ID} .gm-jump-item {
            padding: 4px 2px;
            font-size: 11px;
            cursor: pointer;
            border-bottom: 1px solid #333;
            line-height: 1.3;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        #${CHAT_SIZE_PANEL_ID} .gm-jump-item:hover {
            background: rgba(255,255,255,0.1);
        }

        /* --- Library View Styles --- */
        th.${LIB_CHECKBOX_HEADER_CLASS}, td.${LIB_CHECKBOX_CELL_CLASS} {
            width: 40px !important;
            padding: 0 8px 0 16px !important;
            box-sizing: border-box;
        }
        th.${LIB_CHECKBOX_HEADER_CLASS} input[type=checkbox],
        td.${LIB_CHECKBOX_CELL_CLASS} input[type=checkbox] {
            cursor: pointer;
            transform: scale(1.2);
            vertical-align: middle;
        }
        tr.${LIB_SELECTED_CLASS} {
            background-color: rgba(0, 100, 255, 0.08) !important;
        }
        #${LIB_MULTI_DELETE_BUTTON_ID} {
            margin-left: 8px;
            background-color: #dc3545;
            color: white;
            border: none;
            padding: 0 12px;
            height: 36px;
            line-height: 36px;
            border-radius: 18px;
            cursor: pointer;
            font-size: 14px;
            font-weight: 500;
            opacity: 0.5;
            pointer-events: none;
            transition: opacity 0.2s;
            display: inline-flex;
            align-items: center;
        }
        #${LIB_MULTI_DELETE_BUTTON_ID} .material-symbols-outlined {
            font-size: 18px;
            margin-right: 6px;
        }
        #${LIB_MULTI_DELETE_BUTTON_ID}.enabled {
            opacity: 1;
            pointer-events: auto;
        }
        #${LIB_MULTI_DELETE_BUTTON_ID}:hover.enabled {
            background-color: #c82333;
        }
        #${LIB_MULTI_DELETE_BUTTON_ID}:disabled {
            background-color: #cccccc;
            cursor: not-allowed;
            opacity: 0.6;
        }

        /* --- General Menu Style --- */
        .mat-mdc-menu-panel { z-index: 1001 !important; }
        .cdk-overlay-container { z-index: 1002 !important; } /* Ensure dialog overlay is high */
    `);

    // ========================================================================
    // TOKEN ESTIMATION HELPERS (new)
    // ========================================================================

    // Strips out anything that isn't actual message content before measuring
    // text: icon-font buttons (copy/edit/more_vert/thumb_up render as literal
    // text like "more_vert" via Material Symbols ligatures) and our own
    // injected checkbox/badge, which would otherwise get counted too and
    // compound on every refresh.
    function getTurnCleanText(turnElement) {
        const clone = turnElement.cloneNode(true);
        clone.querySelectorAll(
            `button, .material-symbols-outlined, ms-chat-turn-options, .${CHAT_TOKEN_BADGE_CLASS}, input.${CHAT_CHECKBOX_CLASS}`
        ).forEach(n => n.remove());
        return clone.textContent || '';
    }

    function estimateTokens(turnElement) {
        // textContent (not innerText) deliberately — innerText forces a layout
        // reflow on every read, which froze the page on large conversations.
        const text = getTurnCleanText(turnElement);
        return Math.round(text.length / calibratedCharsPerToken);
    }

    let cachedTokenCountEl = null; // cached reference to AI Studio's own token-count element

    // AI Studio shows the conversation's real token count near the title
    // (e.g. "226,651 tokens"). We use that as ground truth to refine our
    // per-turn char-per-token ratio instead of relying on a fixed guess.
    function getActualTotalTokens() {
        if (cachedTokenCountEl && document.body.contains(cachedTokenCountEl)) {
            const text = cachedTokenCountEl.textContent.trim();
            const match = text.match(/^([\d,]+)\s+tokens?$/i);
            if (match) return parseInt(match[1].replace(/,/g, ''), 10);
            cachedTokenCountEl = null; // stale, fall through to rescan
        }
        // Full-page scan only happens once (or when the cached node is lost) —
        // scanning all elements every cycle was the other source of the freeze.
        const candidates = document.querySelectorAll('body *');
        for (const el of candidates) {
            if (el.children.length > 0) continue; // leaf nodes only
            const text = el.textContent.trim();
            if (/^[\d,]+\s+tokens?$/i.test(text)) {
                cachedTokenCountEl = el;
                return parseInt(text.replace(/[^\d]/g, ''), 10);
            }
        }
        return null;
    }

    function recalibrateTokenRatio() {
        const actualTotal = getActualTotalTokens();
        if (!actualTotal) return;
        const turns = document.querySelectorAll('ms-chat-session ms-chat-turn');
        let totalChars = 0;
        turns.forEach(t => { totalChars += getTurnCleanText(t).length; });
        if (totalChars > 0) {
            calibratedCharsPerToken = totalChars / actualTotal;
            lastActualTotalTokens = actualTotal;
            // Re-stamp existing badges with the refined ratio
            turns.forEach(t => upsertTokenBadge(t));
        }
    }

    function tokenBadgeColor(tokens) {
        if (tokens > 2000) return '#c0392b';
        if (tokens > 800) return '#e67e22';
        if (tokens > 300) return '#b8860b';
        return '#27ae60';
    }

    let badgeRefreshTimer = null;
    function scheduleBadgeRefresh() {
        clearTimeout(badgeRefreshTimer);
        badgeRefreshTimer = setTimeout(() => {
            document.querySelectorAll('ms-chat-session ms-chat-turn').forEach(t => upsertTokenBadge(t));
            updateChatSizePanelStatus();
        }, 1000);
    }

    function upsertTokenBadge(turnElement) {
        const tokens = estimateTokens(turnElement);
        turnTokenEstimates.set(turnElement, tokens);

        let badge = turnElement.querySelector(`.${CHAT_TOKEN_BADGE_CLASS}`);
        const container = turnElement.querySelector('.chat-turn-container') || turnElement;

        if (!badge) {
            badge = document.createElement('div');
            badge.className = CHAT_TOKEN_BADGE_CLASS;
            container.style.position = 'relative';
            container.appendChild(badge);
        }
        badge.textContent = `~${tokens} tok`;
        badge.style.background = tokenBadgeColor(tokens);
        return tokens;
    }

    // Central place that both the manual checkbox handler and the
    // "select largest" tools use, so selection state never gets out of sync.
    function setTurnSelected(turnElement, selected) {
        const checkbox = turnElement.querySelector(`input.${CHAT_CHECKBOX_CLASS}`);
        if (!checkbox || checkbox.disabled) return;
        checkbox.checked = selected;
        if (selected) {
            selectedChatTurns.add(turnElement);
            turnElement.classList.add(CHAT_SELECTED_CLASS);
        } else {
            selectedChatTurns.delete(turnElement);
            turnElement.classList.remove(CHAT_SELECTED_CLASS);
        }
        updateChatMultiDeleteButtonState();
        updateChatSizePanelStatus();
    }

    function clearChatSelection() {
        Array.from(selectedChatTurns).forEach(t => setTurnSelected(t, false));
    }

    function selectTopNByTokens(n) {
        clearChatSelection();
        const sorted = Array.from(turnTokenEstimates.entries())
            .filter(([el]) => document.body.contains(el))
            .sort((a, b) => b[1] - a[1]);
        sorted.slice(0, n).forEach(([el]) => setTurnSelected(el, true));
    }

    function selectAboveThreshold(threshold) {
        clearChatSelection();
        turnTokenEstimates.forEach((tokens, el) => {
            if (document.body.contains(el) && tokens >= threshold) {
                setTurnSelected(el, true);
            }
        });
    }

    function addChatSizePanel() {
        if (document.getElementById(CHAT_SIZE_PANEL_ID)) return;

        // Built with createElement/textContent throughout instead of innerHTML,
        // because AI Studio enforces a Trusted Types CSP that silently blocks
        // any raw innerHTML string assignment.
        const panel = document.createElement('div');
        panel.id = CHAT_SIZE_PANEL_ID;

        const title = document.createElement('div');
        title.className = 'gm-panel-title';
        title.textContent = 'Select by Size';
        panel.appendChild(title);

        const status = document.createElement('div');
        status.className = 'gm-panel-status';
        status.id = 'gm-panel-status';
        panel.appendChild(status);

        // Row: Top N selector
        const rowTopN = document.createElement('div');
        rowTopN.className = 'gm-panel-row';
        const inputTopN = document.createElement('input');
        inputTopN.type = 'number';
        inputTopN.id = 'gm-panel-topn';
        inputTopN.value = '5';
        inputTopN.min = '1';
        const btnTopN = document.createElement('button');
        btnTopN.id = 'gm-panel-select-topn';
        btnTopN.textContent = 'Select Top N';
        rowTopN.appendChild(inputTopN);
        rowTopN.appendChild(btnTopN);
        panel.appendChild(rowTopN);

        // Row: threshold selector
        const rowThreshold = document.createElement('div');
        rowThreshold.className = 'gm-panel-row';
        const inputThreshold = document.createElement('input');
        inputThreshold.type = 'number';
        inputThreshold.id = 'gm-panel-threshold';
        inputThreshold.value = '500';
        inputThreshold.min = '0';
        const btnThreshold = document.createElement('button');
        btnThreshold.id = 'gm-panel-select-threshold';
        btnThreshold.textContent = 'Select \u2265 tokens';
        rowThreshold.appendChild(inputThreshold);
        rowThreshold.appendChild(btnThreshold);
        panel.appendChild(rowThreshold);

        // Row: clear selection
        const rowClear = document.createElement('div');
        rowClear.className = 'gm-panel-row';
        const btnClear = document.createElement('button');
        btnClear.id = 'gm-panel-clear';
        btnClear.textContent = 'Clear Selection';
        rowClear.appendChild(btnClear);
        panel.appendChild(rowClear);

        // Delete button
        const btnDelete = document.createElement('button');
        btnDelete.className = 'gm-panel-delete-btn';
        btnDelete.id = 'gm-panel-delete';
        btnDelete.textContent = 'Delete Selected';
        panel.appendChild(btnDelete);

        // Jump list section
        const jumpTitle = document.createElement('div');
        jumpTitle.className = 'gm-panel-section-title';
        jumpTitle.textContent = 'Largest Turns (click to jump)';
        panel.appendChild(jumpTitle);

        const jumpList = document.createElement('div');
        jumpList.className = 'gm-jumplist';
        jumpList.id = 'gm-panel-jumplist';
        panel.appendChild(jumpList);

        document.body.appendChild(panel);

        btnTopN.addEventListener('click', () => {
            const n = parseInt(inputTopN.value, 10) || 5;
            selectTopNByTokens(n);
        });
        inputTopN.addEventListener('input', renderJumpList);
        btnThreshold.addEventListener('click', () => {
            const t = parseInt(inputThreshold.value, 10) || 0;
            selectAboveThreshold(t);
        });
        btnClear.addEventListener('click', clearChatSelection);
        btnDelete.addEventListener('click', handleChatDeleteSelected);

        updateChatSizePanelStatus();
    }

    function renderJumpList() {
        const listEl = document.getElementById('gm-panel-jumplist');
        if (!listEl) return;
        const topNInput = document.getElementById('gm-panel-topn');
        const n = parseInt(topNInput && topNInput.value, 10) || 5;

        const sorted = Array.from(turnTokenEstimates.entries())
            .filter(([el]) => document.body.contains(el))
            .sort((a, b) => b[1] - a[1])
            .slice(0, Math.max(n, 5)); // always show at least 5 for visibility

        listEl.textContent = '';
        sorted.forEach(([el, tokens], idx) => {
            const item = document.createElement('div');
            item.className = 'gm-jump-item';
            const snippet = getTurnCleanText(el).replace(/\s+/g, ' ').trim().slice(0, 45);
            item.textContent = `${idx + 1}. ~${tokens} tok — ${snippet}`;
            item.title = 'Click to jump to this turn';
            item.addEventListener('click', () => {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                const originalOutline = el.style.outline;
                el.style.outline = '2px solid #f1c40f';
                setTimeout(() => { el.style.outline = originalOutline; }, 1500);
            });
            listEl.appendChild(item);
        });
    }

    function updateChatSizePanelStatus() {
        const statusEl = document.getElementById('gm-panel-status');
        if (statusEl) {
            const allTokens = Array.from(turnTokenEstimates.values());
            const totalTokens = allTokens.reduce((sum, t) => sum + t, 0);
            const selectedTokens = Array.from(selectedChatTurns)
                .map(el => turnTokenEstimates.get(el) || 0)
                .reduce((sum, t) => sum + t, 0);
            const actualStr = lastActualTotalTokens ? `${lastActualTotalTokens.toLocaleString()}` : '?';
            statusEl.textContent = `${turnTokenEstimates.size} turns | est ~${totalTokens} tok (actual ${actualStr}) | ${selectedChatTurns.size} selected (~${selectedTokens} tok)`;
        }
        renderJumpList();
    }

    // ========================================================================
    // CHAT VIEW FUNCTIONS
    // ========================================================================

    function addChatCheckbox(turnElement) {
        if (!turnElement || turnElement.querySelector(`input.${CHAT_CHECKBOX_CLASS}`)) return true;
        let checkboxAppended = false;
        try {
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = CHAT_CHECKBOX_CLASS;
            checkbox.title = 'Select this turn for bulk actions';
            checkbox.checked = selectedChatTurns.has(turnElement);
            checkbox.disabled = isDeleting;

            checkbox.addEventListener('change', (event) => {
                if (isDeleting) {
                    event.target.checked = !event.target.checked;
                    return;
                }
                setTurnSelected(turnElement, event.target.checked);
            });

            const container = turnElement.querySelector('.chat-turn-container');
            if (container) {
                container.style.position = 'relative';
                container.style.paddingLeft = '35px';
                container.insertBefore(checkbox, container.firstChild);
                checkboxAppended = true;
            } else {
                console.warn("GM Chat: .chat-turn-container not found, using fallback for:", turnElement);
                turnElement.style.position = 'relative';
                turnElement.style.paddingLeft = '35px';
                turnElement.insertBefore(checkbox, turnElement.firstChild);
                checkboxAppended = true;
            }
            return checkboxAppended;
        } catch (error) {
            console.error("GM Chat: Error adding checkbox for turn:", turnElement, error);
            return false;
        }
    }

    function setupChatMoreOptionsListener(turnElement) {
        if (!turnElement) return;
        const optionsComponent = turnElement.querySelector('ms-chat-turn-options');
        const moreOptionsButton = optionsComponent ? optionsComponent.querySelector('button.mat-mdc-menu-trigger') : null;
        if (!moreOptionsButton || moreOptionsButton.dataset.hasDeleteBeforeListener === 'true') return;

        moreOptionsButton.dataset.hasDeleteBeforeListener = 'true';
        moreOptionsButton.addEventListener('click', () => {
            if (isDeleting) return;
            setTimeout(() => {
                const menuPanels = document.querySelectorAll('div.cdk-overlay-container div.mat-mdc-menu-panel, body > div.mat-mdc-menu-panel');
                const currentMenu = menuPanels.length > 0 ? menuPanels[menuPanels.length - 1] : null;
                if (currentMenu) {
                    addChatDeleteBeforeMenuItem(currentMenu, turnElement);
                }
            }, MENU_APPEAR_DELAY_MS / 2);
        });
    }

    function addChatDeleteBeforeMenuItem(menuPanel, targetTurnElement) {
        const menuContent = menuPanel.querySelector('.mat-mdc-menu-content');
        if (!menuContent || menuPanel.querySelector(`.${CHAT_DELETE_BEFORE_CLASS}`)) return;
        try {
            const btn = document.createElement('button');
            btn.className = `mat-mdc-menu-item mat-focus-indicator ${CHAT_DELETE_BEFORE_CLASS}`;
            btn.setAttribute('role', 'menuitem');
            btn.setAttribute('tabindex', '0');

            const textSpan = document.createElement('span');
            textSpan.className = 'mat-mdc-menu-item-text';
            const marker = document.createElement('span');
            marker.className = 'delete-before-marker';
            marker.textContent = '[X]';
            const label = document.createElement('span');
            label.textContent = 'Delete Before';
            textSpan.appendChild(marker);
            textSpan.appendChild(label);

            const ripple = document.createElement('div');
            ripple.setAttribute('matripple', '');
            ripple.className = 'mat-ripple mat-mdc-menu-ripple';

            btn.appendChild(textSpan);
            btn.appendChild(ripple);

            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                handleChatDeleteBefore(targetTurnElement);
            });
            const deleteItem = aiStudioTurnDeletion.findDeleteCommand(menuPanel);
            if (deleteItem) menuContent.insertBefore(btn, deleteItem);
            else menuContent.appendChild(btn);
        } catch (error) {
            console.error("GM Chat: Error adding 'Delete Before' menu item:", error);
        }
    }

    async function deleteSingleChatTurn(turnElement) {
        const { failure, menu } = await aiStudioTurnDeletion.initiate(turnElement, {
            getTrigger: turn => turn.querySelector('ms-chat-turn-options button.mat-mdc-menu-trigger'),
            async waitForMenu() {
                await new Promise(resolve => setTimeout(resolve, MENU_APPEAR_DELAY_MS));
                const panels = document.querySelectorAll('div.cdk-overlay-container div.mat-mdc-menu-panel, body > div.mat-mdc-menu-panel');
                return panels[panels.length - 1];
            },
            closeMenu(trigger) {
                try { trigger.click(); } catch {}
            }
        });

        if (failure) {
            const messages = {
                'missing-trigger': "Could not find 'more options' button:",
                'missing-menu': 'Could not find menu panel.',
                'missing-command': "Could not find 'Delete' button in menu:"
            };
            console.error('GM Chat:', messages[failure], failure === 'missing-trigger' ? turnElement : menu);
            return false;
        }

        await new Promise(resolve => setTimeout(resolve, DELAY_BETWEEN_DELETES_MS));
        return true;
    }

    async function handleChatDeleteSelected() {
        if (isDeleting || rapidDeletion?.isBusy() || selectedChatTurns.size === 0) return;
        if (!confirm(`Delete ${selectedChatTurns.size} selected turn(s)?`)) return;

        isDeleting = true;
        const btn = document.getElementById(CHAT_MULTI_DELETE_BUTTON_ID);
        if (btn) btn.textContent = 'Deleting...';
        updateChatMultiDeleteButtonState();

        const turns = Array.from(selectedChatTurns);
        selectedChatTurns.clear();
        turns.forEach(t => {
            t.classList.remove(CHAT_SELECTED_CLASS);
            const cb = t.querySelector(`.${CHAT_CHECKBOX_CLASS}`);
            if (cb) cb.checked = false;
        });
        updateChatSizePanelStatus();

        let failed = 0;
        for (const t of turns) {
            if (!document.body.contains(t)) continue;
            const success = await deleteSingleChatTurn(t);
            if (!success) failed++;
            turnTokenEstimates.delete(t);
        }

        console.log(`GM Chat: Multi-delete finished. ${turns.length - failed} initiated, ${failed} failed.`);
        isDeleting = false;
        updateChatMultiDeleteButtonState();
        updateChatSizePanelStatus();
        if (failed > 0) alert(`Finished deleting, but ${failed} turn(s) failed. Check console.`);
    }

    async function handleChatDeleteBefore(targetTurnElement) {
        if (isDeleting || rapidDeletion?.isBusy() || !targetTurnElement || !document.body.contains(targetTurnElement)) return;
        const allTurns = Array.from(document.querySelectorAll('ms-chat-session ms-chat-turn'));
        const idx = allTurns.findIndex(t => t === targetTurnElement);
        if (idx <= 0) {
            alert("No turns before this one.");
            return;
        }
        const turns = allTurns.slice(0, idx);
        if (!confirm(`Delete ${turns.length} turn(s) before this one?`)) return;

        isDeleting = true;
        if (selectedChatTurns.size > 0) {
            selectedChatTurns.forEach(t => {
                t.classList.remove(CHAT_SELECTED_CLASS);
                const cb = t.querySelector(`.${CHAT_CHECKBOX_CLASS}`);
                if (cb) cb.checked = false;
            });
            selectedChatTurns.clear();
        }
        updateChatMultiDeleteButtonState();
        updateChatSizePanelStatus();

        let failed = 0;
        for (const t of turns) {
            if (!document.body.contains(t)) continue;
            const success = await deleteSingleChatTurn(t);
            if (!success) failed++;
            turnTokenEstimates.delete(t);
        }

        console.log(`GM Chat: "Delete Before" finished. ${turns.length - failed} initiated, ${failed} failed.`);
        isDeleting = false;
        updateChatMultiDeleteButtonState();
        updateChatSizePanelStatus();
        if (failed > 0) alert(`Finished deleting, but ${failed} turn(s) failed. Check console.`);
    }

    function addChatMultiDeleteButton() {
        if (document.getElementById(CHAT_MULTI_DELETE_BUTTON_ID)) return;
        const toolbar = document.querySelector('ms-toolbar .toolbar-container');
        if (!toolbar) return;
        const btn = document.createElement('button');
        btn.id = CHAT_MULTI_DELETE_BUTTON_ID;
        btn.textContent = 'Delete Selected (0)';
        btn.title = 'Delete all selected chat turns';
        btn.addEventListener('click', handleChatDeleteSelected);
        const more = toolbar.querySelector('button[aria-label="View more actions"]');
        if (more) toolbar.insertBefore(btn, more);
        else toolbar.appendChild(btn);
        updateChatMultiDeleteButtonState();
    }

    function updateChatMultiDeleteButtonState() {
        const btn = document.getElementById(CHAT_MULTI_DELETE_BUTTON_ID);
        if (!btn) return;
        const count = selectedChatTurns.size;
        btn.textContent = `Delete Selected (${count})`;
        const enabled = count > 0 && !isDeleting && !rapidDeletion?.isBusy();
        btn.classList.toggle('enabled', enabled);
        btn.disabled = !enabled;
        document.querySelectorAll(`.${CHAT_CHECKBOX_CLASS}`).forEach(cb => cb.disabled = isDeleting);

        const panelDeleteBtn = document.querySelector(`#${CHAT_SIZE_PANEL_ID} .gm-panel-delete-btn`);
        if (panelDeleteBtn) panelDeleteBtn.disabled = !enabled;
    }

    function scanAndSetupChatTurns() {
        const container = document.querySelector('ms-chat-session');
        if (!container) return;
        const turns = container.querySelectorAll('ms-chat-turn');
        turns.forEach((turn) => {
            try {
                const ok = addChatCheckbox(turn);
                if (ok) setupChatMoreOptionsListener(turn);
                upsertTokenBadge(turn); // recompute every scan in case content streamed in/changed
            } catch (e) {
                console.error(`GM Chat: Error processing turn`, turn, e);
            }
        });
        addChatMultiDeleteButton();
        addChatSizePanel();
        updateChatMultiDeleteButtonState();
        updateChatSizePanelStatus();
    }

    function observeChatArea() {
        const container = document.querySelector('ms-chat-session');
        if (!container) {
            setTimeout(observeChatArea, 750);
            return;
        }
        console.log("GM Chat: Container found. Initializing & observing.");
        scanAndSetupChatTurns();
        recalibrateTokenRatio();
        setInterval(recalibrateTokenRatio, 10000); // refine the chars-per-token ratio periodically against AI Studio's real count

        const observer = new MutationObserver((mutations) => {
            try {
                let needsToolbarCheck = false;
                let selectionNeedsUpdate = false;
                let addedTurns = [];

                mutations.forEach(m => {
                    m.addedNodes.forEach(n => {
                        if (n.nodeType === 1) {
                            if (n.matches('ms-chat-turn')) {
                                addedTurns.push(n);
                                needsToolbarCheck = true;
                            } else {
                                n.querySelectorAll('ms-chat-turn').forEach(t => {
                                    addedTurns.push(t);
                                    needsToolbarCheck = true;
                                });
                            }
                            if (n.matches('ms-toolbar') || n.querySelector('ms-toolbar')) needsToolbarCheck = true;
                        }
                    });
                    m.removedNodes.forEach(n => {
                        if (n.nodeType === 1) {
                            const checkRemoved = (el) => {
                                if (selectedChatTurns.has(el)) {
                                    selectedChatTurns.delete(el);
                                    selectionNeedsUpdate = true;
                                }
                                turnTokenEstimates.delete(el);
                            };
                            if (n.matches('ms-chat-turn')) checkRemoved(n);
                            else n.querySelectorAll('ms-chat-turn').forEach(checkRemoved);
                        }
                    });
                });

                if (addedTurns.length > 0) {
                    addedTurns.forEach(t => {
                        if (document.body.contains(t) && !t.querySelector(`input.${CHAT_CHECKBOX_CLASS}`)) {
                            try {
                                const ok = addChatCheckbox(t);
                                if (ok) setupChatMoreOptionsListener(t);
                            } catch (e) {
                                console.error("GM Chat Observer: Error processing added turn:", t, e);
                            }
                        }
                    });
                }

                // Refresh token badges, but debounced — mutations can fire dozens of
                // times per second during streaming, and re-scanning every turn on
                // every single batch was what froze the page. Wait for things to
                // settle instead of running on every event.
                scheduleBadgeRefresh();

                if (needsToolbarCheck) {
                    addChatMultiDeleteButton();
                    addChatSizePanel();
                }
                if (selectionNeedsUpdate) updateChatMultiDeleteButtonState();
                updateChatSizePanelStatus();
            } catch (e) {
                console.error("GM Chat: Error in MutationObserver callback:", e);
            }
        });
        observer.observe(container, { childList: true, subtree: true });
        console.log("GM Chat: MutationObserver started.");
    }

    // ========================================================================
    // LIBRARY VIEW FUNCTIONS (unchanged from v0.5.1)
    // ========================================================================

    function addLibraryCheckbox(rowElement) {
        if (!rowElement || rowElement.querySelector(`.${LIB_CHECKBOX_CELL_CLASS}`)) return;
        try {
            const cell = document.createElement('td');
            cell.className = `mat-mdc-cell mdc-data-table__cell cdk-cell ${LIB_CHECKBOX_CELL_CLASS}`;
            cell.setAttribute('role', 'cell');
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = LIB_CHECKBOX_CLASS;
            checkbox.title = 'Select this item';
            checkbox.checked = selectedLibraryItems.has(rowElement);
            checkbox.disabled = isDeleting;
            checkbox.addEventListener('change', (event) => {
                if (isDeleting) {
                    event.target.checked = !event.target.checked;
                    return;
                }
                if (event.target.checked) {
                    selectedLibraryItems.add(rowElement);
                    rowElement.classList.add(LIB_SELECTED_CLASS);
                } else {
                    selectedLibraryItems.delete(rowElement);
                    rowElement.classList.remove(LIB_SELECTED_CLASS);
                }
                updateLibraryMultiDeleteButtonState();
            });
            cell.appendChild(checkbox);
            rowElement.insertBefore(cell, rowElement.firstChild);
        } catch (error) {
            console.error("GM Library: Error adding checkbox cell:", rowElement, error);
        }
    }

    function addLibraryHeaderCheckbox(headerRow) {
        if (!headerRow || headerRow.querySelector(`.${LIB_CHECKBOX_HEADER_CLASS}`)) return;
        try {
            const headerCell = document.createElement('th');
            headerCell.className = `mat-mdc-header-cell mdc-data-table__header-cell cdk-header-cell ${LIB_CHECKBOX_HEADER_CLASS}`;
            headerCell.setAttribute('role', 'columnheader');
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = LIB_HEADER_CHECKBOX_CLASS;
            checkbox.title = 'Select/Deselect All Visible';
            checkbox.disabled = isDeleting;
            checkbox.addEventListener('change', (event) => {
                if (isDeleting) {
                    event.target.checked = !event.target.checked;
                    return;
                }
                const isChecked = event.target.checked;
                const rows = document.querySelectorAll(`tbody tr.mat-mdc-row`);
                rows.forEach(row => {
                    const rowCheckbox = row.querySelector(`input.${LIB_CHECKBOX_CLASS}`);
                    if (rowCheckbox && !rowCheckbox.disabled) {
                        rowCheckbox.checked = isChecked;
                        if (isChecked) {
                            selectedLibraryItems.add(row);
                            row.classList.add(LIB_SELECTED_CLASS);
                        } else {
                            selectedLibraryItems.delete(row);
                            row.classList.remove(LIB_SELECTED_CLASS);
                        }
                    }
                });
                updateLibraryMultiDeleteButtonState();
            });
            headerCell.appendChild(checkbox);
            headerRow.insertBefore(headerCell, headerRow.firstChild);
        } catch (error) {
            console.error("GM Library: Error adding header checkbox:", headerRow, error);
        }
    }

    function addLibraryMultiDeleteButton() {
        if (document.getElementById(LIB_MULTI_DELETE_BUTTON_ID)) return;
        const actionsWrapper = document.querySelector('div.lib-header div.actions-wrapper');
        if (!actionsWrapper) {
            console.warn("GM Library: Actions wrapper not found for delete button.");
            return;
        }
        try {
            const button = document.createElement('button');
            button.id = LIB_MULTI_DELETE_BUTTON_ID;
            button.title = 'Delete selected library items';

            const icon = document.createElement('span');
            icon.className = 'material-symbols-outlined';
            icon.textContent = 'delete';
            const textSpan = document.createElement('span');
            textSpan.className = 'button-text';
            textSpan.textContent = 'Delete Selected (0)';

            button.appendChild(icon);
            button.appendChild(textSpan);
            button.addEventListener('click', handleLibraryDeleteSelected);
            actionsWrapper.appendChild(button);
            updateLibraryMultiDeleteButtonState();
        } catch (error) {
            console.error("GM Library: Error adding multi-delete button:", error);
        }
    }

    function updateLibraryMultiDeleteButtonState() {
        const button = document.getElementById(LIB_MULTI_DELETE_BUTTON_ID);
        const headerCheckbox = document.querySelector(`input.${LIB_HEADER_CHECKBOX_CLASS}`);
        if (!button) return;
        const count = selectedLibraryItems.size;
        const buttonTextSpan = button.querySelector('.button-text');
        if (buttonTextSpan) buttonTextSpan.textContent = `Delete Selected (${count})`;
        const enabled = count > 0 && !isDeleting;
        button.classList.toggle('enabled', enabled);
        button.disabled = !enabled;
        document.querySelectorAll(`input.${LIB_CHECKBOX_CLASS}`).forEach(cb => cb.disabled = isDeleting);

        if (headerCheckbox) {
            headerCheckbox.disabled = isDeleting;
            const totalVisibleRows = document.querySelectorAll('tbody tr.mat-mdc-row').length;
            if (count === 0) {
                headerCheckbox.checked = false;
                headerCheckbox.indeterminate = false;
            } else if (count === totalVisibleRows && totalVisibleRows > 0) {
                headerCheckbox.checked = true;
                headerCheckbox.indeterminate = false;
            } else {
                headerCheckbox.checked = false;
                headerCheckbox.indeterminate = true;
            }
        }
    }

    function findLibraryDeleteButtonInMenu(menuPanel) {
        if (!menuPanel) return null;
        const items = menuPanel.querySelectorAll('button.mat-mdc-menu-item');
        for (const item of items) {
            const text = item.querySelector('.mat-mdc-menu-item-text');
            if (text && text.textContent.trim().toLowerCase().includes('delete prompt')) return item;
            const icon = item.querySelector('.mat-mdc-menu-item-text span.material-symbols-outlined');
            if (icon && icon.textContent.trim() === 'delete' && text && text.textContent.trim().toLowerCase() === 'delete') return item;
        }
        return null;
    }

    async function deleteSingleLibraryItem(rowElement) {
        if (!rowElement || !document.body.contains(rowElement)) return false;
        const moreOptionsButton = rowElement.querySelector('td.cdk-column-overflow button[aria-label="Show overflow"]');
        if (!moreOptionsButton) {
            console.error("GM Library: Could not find 'more options' button for row:", rowElement);
            return false;
        }

        // --- Step 1: Click "more options" and find "Delete prompt" in menu ---
        moreOptionsButton.click();
        await new Promise(resolve => setTimeout(resolve, MENU_APPEAR_DELAY_MS));

        const menuPanels = document.querySelectorAll('div.cdk-overlay-container div.mat-mdc-menu-panel, body > div.mat-mdc-menu-panel');
        const currentMenu = menuPanels.length > 0 ? menuPanels[menuPanels.length - 1] : null;
        if (!currentMenu) {
            console.error("GM Library: Could not find active menu panel.");
            try { moreOptionsButton.click(); } catch (e) {}
            return false;
        }

        const deletePromptButton = findLibraryDeleteButtonInMenu(currentMenu);
        if (!deletePromptButton) {
            console.error("GM Library: Could not find 'Delete prompt' button in menu:", currentMenu);
            try { moreOptionsButton.click(); } catch (e) {}
            return false;
        }

        // --- Step 2: Click "Delete prompt" and wait for confirmation dialog ---
        deletePromptButton.click();
        console.log("GM Library: Clicked 'Delete prompt' in menu, waiting for confirmation dialog...");
        await new Promise(resolve => setTimeout(resolve, CONFIRM_DIALOG_WAIT_MS));

        // --- Step 3: Find and click the final "Delete" button in the dialog ---
        let confirmationClicked = false;
        try {
            const dialogContainers = document.querySelectorAll('div.cdk-overlay-container mat-dialog-container');
            if (dialogContainers.length === 0) {
                console.warn("GM Library: No dialog container found in overlay.");
            }
            const currentDialog = dialogContainers.length > 0 ? dialogContainers[dialogContainers.length - 1] : null;
            if (currentDialog) {
                console.log("GM Library: Found potential dialog container:", currentDialog);
                const dialogActions = currentDialog.querySelector('mat-dialog-actions');
                if (dialogActions) {
                    const buttons = dialogActions.querySelectorAll('button');
                    for (const button of buttons) {
                        const label = button.querySelector('.mdc-button__label');
                        if (label && label.textContent.trim() === 'Delete') {
                            console.log("GM Library: Found final 'Delete' button in dialog:", button);
                            button.click();
                            confirmationClicked = true;
                            console.log("GM Library: Clicked final 'Delete' button.");
                            break;
                        }
                    }
                } else {
                    console.warn("GM Library: Could not find mat-dialog-actions in dialog container.");
                }
            }
            if (!confirmationClicked) {
                console.error("GM Library: Failed to find or click the final 'Delete' button in the confirmation dialog.");
                return false;
            }
        } catch (error) {
            console.error("GM Library: Error during confirmation dialog handling:", error);
            return false;
        }

        console.log("GM Library: Confirmed delete initiated for row:", rowElement);
        await new Promise(resolve => setTimeout(resolve, DELAY_BETWEEN_DELETES_MS));
        return true;
    }

    async function handleLibraryDeleteSelected() {
        if (isDeleting || selectedLibraryItems.size === 0) return;
        if (!confirm(`Are you sure you want to delete ${selectedLibraryItems.size} selected library item(s)? This cannot be undone.`)) return;

        isDeleting = true;
        const button = document.getElementById(LIB_MULTI_DELETE_BUTTON_ID);
        if (button) {
            const textSpan = button.querySelector('.button-text');
            if (textSpan) textSpan.textContent = 'Deleting...';
        }
        updateLibraryMultiDeleteButtonState();

        const itemsToDelete = Array.from(selectedLibraryItems);
        selectedLibraryItems.clear();
        itemsToDelete.forEach(row => {
            row.classList.remove(LIB_SELECTED_CLASS);
            const checkbox = row.querySelector(`input.${LIB_CHECKBOX_CLASS}`);
            if (checkbox) checkbox.checked = false;
        });

        let failedDeletions = 0;
        for (const rowElement of itemsToDelete) {
            if (!document.body.contains(rowElement)) continue;
            const success = await deleteSingleLibraryItem(rowElement);
            if (!success) failedDeletions++;
        }

        console.log(`GM Library: Multi-delete finished. ${itemsToDelete.length - failedDeletions} initiated, ${failedDeletions} failed.`);
        isDeleting = false;
        updateLibraryMultiDeleteButtonState();
        if (failedDeletions > 0) {
            alert(`Finished deleting library items, but ${failedDeletions} item(s) failed. Please check the console (F12) and refresh the page.`);
        }
    }

    function scanAndSetupLibrary() {
        const tableBody = document.querySelector('ms-library-table table.mat-mdc-table tbody');
        const headerRow = document.querySelector('ms-library-table table.mat-mdc-table thead tr.mat-mdc-header-row');
        if (!tableBody || !headerRow) {
            console.log("GM Library: Table body or header row not found.");
            return;
        }
        console.log("GM Library: Scanning table rows...");
        addLibraryHeaderCheckbox(headerRow);
        const rows = tableBody.querySelectorAll('tr.mat-mdc-row');
        rows.forEach(row => {
            addLibraryCheckbox(row);
        });
        console.log(`GM Library: Processed ${rows.length} rows.`);
        addLibraryMultiDeleteButton();
        updateLibraryMultiDeleteButtonState();
    }

    function observeLibraryTable() {
        const tableBody = document.querySelector('ms-library-table table.mat-mdc-table tbody');
        if (!tableBody) {
            setTimeout(observeLibraryTable, 750);
            return;
        }
        console.log("GM Library: Table body found. Initializing & observing.");
        scanAndSetupLibrary();

        const observer = new MutationObserver((mutations) => {
            try {
                let selectionNeedsUpdate = false;
                let addedRows = [];
                mutations.forEach(mutation => {
                    mutation.addedNodes.forEach(node => {
                        if (node.nodeType === Node.ELEMENT_NODE && node.matches('tr.mat-mdc-row')) {
                            addedRows.push(node);
                        }
                    });
                    mutation.removedNodes.forEach(node => {
                        if (node.nodeType === Node.ELEMENT_NODE && node.matches('tr.mat-mdc-row')) {
                            if (selectedLibraryItems.has(node)) {
                                selectedLibraryItems.delete(node);
                                selectionNeedsUpdate = true;
                                console.log("GM Library Observer: Removed selected row:", node);
                            }
                        }
                    });
                });
                if (addedRows.length > 0) {
                    console.log(`GM Library Observer: Processing ${addedRows.length} added rows...`);
                    addedRows.forEach(row => {
                        if (document.body.contains(row) && !row.querySelector(`.${LIB_CHECKBOX_CELL_CLASS}`)) {
                            addLibraryCheckbox(row);
                        }
                    });
                    selectionNeedsUpdate = true;
                }
                if (selectionNeedsUpdate) {
                    updateLibraryMultiDeleteButtonState();
                }
            } catch (error) {
                console.error("GM Library: Error in MutationObserver callback:", error);
            }
        });
        observer.observe(tableBody, { childList: true });
        console.log("GM Library: MutationObserver started.");
    }

    // ========================================================================
    // SCRIPT INITIALIZATION
    // ========================================================================

    function createRapidDeletion() {
        const KEEP_LAST_TURNS = 100;
        const FIXED_BATCH_SIZE = 10;

        const FIRST_TURN_TIMEOUT_MS = 15000;
        const COUNT_SAMPLE_INTERVAL_MS = 100;
        const REQUIRED_STABLE_READINGS = 2;
        const MAX_COUNT_DETECTION_MS = 1500;

        const SCROLL_SETTLE_MS = 80;
        const OVERLAY_SETTLE_MS = 60;

        const MENU_TIMEOUT_MS = 3000;
        const CONFIRMATION_TIMEOUT_MS = 700;
        const TURN_REMOVAL_TIMEOUT_MS = 5000;

        const BETWEEN_DELETIONS_MS = 200;
        const SAVE_WAIT_AFTER_BATCH_MS = 3500;

        const MAX_ZERO_PROGRESS_BATCHES = 3;

        const START_BUTTON_ID =
            'rapid-fixed-batch-start';

        const STOP_BUTTON_ID =
            'rapid-fixed-batch-stop';

        const RESET_BUTTON_ID =
            'rapid-fixed-batch-reset';

        const STATUS_PANEL_ID =
            'rapid-fixed-batch-status';

        const STORAGE_PREFIX =
            `rapidFixedBatchKeep100:${location.pathname}:`;

        const ACTIVE_KEY =
            `${STORAGE_PREFIX}active`;

        const PENDING_BATCH_KEY =
            `${STORAGE_PREFIX}pendingBatch`;

        const COUNT_BEFORE_BATCH_KEY =
            `${STORAGE_PREFIX}countBeforeBatch`;

        const LOCALLY_DELETED_KEY =
            `${STORAGE_PREFIX}locallyDeleted`;

        const STARTING_COUNT_KEY =
            `${STORAGE_PREFIX}startingCount`;

        const VERIFIED_DELETIONS_KEY =
            `${STORAGE_PREFIX}verifiedDeletions`;

        const ZERO_PROGRESS_BATCHES_KEY =
            `${STORAGE_PREFIX}zeroProgressBatches`;

        let processing = false;
        let running = false;
        let stopRequested = false;

        GM_addStyle(`
            #${START_BUTTON_ID},
            #${STOP_BUTTON_ID},
            #${RESET_BUTTON_ID} {
                position: fixed !important;
                right: 24px !important;
                z-index: 2147483647 !important;
                min-width: 195px !important;
                padding: 12px 16px !important;
                border: none !important;
                border-radius: 8px !important;
                color: #ffffff !important;
                font-size: 14px !important;
                font-weight: 700 !important;
                cursor: pointer !important;
                white-space: nowrap !important;
                box-shadow: 0 3px 12px rgba(0, 0, 0, 0.45) !important;
                pointer-events: auto !important;
            }

            #${START_BUTTON_ID} {
                bottom: 90px !important;
                background: #1769aa !important;
            }

            #${STOP_BUTTON_ID} {
                bottom: 143px !important;
                background: #a13d00 !important;
            }

            #${RESET_BUTTON_ID} {
                bottom: 196px !important;
                background: #555555 !important;
            }

            #${STATUS_PANEL_ID} {
                position: fixed !important;
                right: 24px !important;
                bottom: 249px !important;
                z-index: 2147483647 !important;
                width: 340px !important;
                max-height: 275px !important;
                overflow: auto !important;
                padding: 12px 14px !important;
                border-radius: 8px !important;
                background: rgba(20, 20, 20, 0.97) !important;
                color: #ffffff !important;
                font-size: 12px !important;
                line-height: 1.45 !important;
                white-space: pre-wrap !important;
                box-shadow: 0 3px 12px rgba(0, 0, 0, 0.5) !important;
                pointer-events: none !important;
            }

            .cdk-overlay-container {
                z-index: 2147483646 !important;
            }
        `);

        function sleep(milliseconds) {
            return new Promise(resolve => {
                window.setTimeout(resolve, milliseconds);
            });
        }

        function getBoolean(key) {
            return localStorage.getItem(key) === 'true';
        }

        function setBoolean(key, value) {
            localStorage.setItem(
                key,
                value ? 'true' : 'false'
            );
        }

        function getNumber(key, fallback = 0) {
            const value =
                Number(localStorage.getItem(key));

            return Number.isFinite(value)
                ? value
                : fallback;
        }

        function setNumber(key, value) {
            localStorage.setItem(
                key,
                String(value)
            );
        }

        function clearAllRelatedStates() {
            for (const key of Object.keys(localStorage)) {
                if (
                    key.includes('aiStudioFastBatchedKeep100') ||
                    key.includes('aiStudioBatchedKeep100') ||
                    key.includes('rapidFixedBatchKeep100') ||
                    key.includes('aiStudioNuclearKeep100')
                ) {
                    localStorage.removeItem(key);
                }
            }
        }

        function clearCurrentState() {
            localStorage.removeItem(ACTIVE_KEY);
            localStorage.removeItem(PENDING_BATCH_KEY);
            localStorage.removeItem(COUNT_BEFORE_BATCH_KEY);
            localStorage.removeItem(LOCALLY_DELETED_KEY);
            localStorage.removeItem(STARTING_COUNT_KEY);
            localStorage.removeItem(VERIFIED_DELETIONS_KEY);
            localStorage.removeItem(ZERO_PROGRESS_BATCHES_KEY);
        }

        function isActive() {
            return getBoolean(ACTIVE_KEY);
        }

        function getTurnCount() {
            return document.querySelectorAll(
                'ms-chat-session ms-chat-turn'
            ).length;
        }

        function isVisible(element) {
            if (!element) {
                return false;
            }

            const rectangle =
                element.getBoundingClientRect();

            const style =
                window.getComputedStyle(element);

            return (
                rectangle.width > 0 &&
                rectangle.height > 0 &&
                style.display !== 'none' &&
                style.visibility !== 'hidden' &&
                style.opacity !== '0'
            );
        }

        function setStatus(message) {
            const panel =
                document.getElementById(
                    STATUS_PANEL_ID
                );

            if (panel) {
                panel.textContent = message;
            }

            console.log(
                'Rapid Fixed Batch Keep 100:',
                message
            );
        }

        function updateControls() {
            const startButton =
                document.getElementById(
                    START_BUTTON_ID
                );

            const stopButton =
                document.getElementById(
                    STOP_BUTTON_ID
                );

            const active = isActive();

            if (startButton) {
                startButton.textContent =
                    active
                        ? 'Stop Rapid Deletion'
                        : `Keep Last ${KEEP_LAST_TURNS}`;

                startButton.style.background =
                    active
                        ? '#a13d00'
                        : '#1769aa';

                startButton.disabled = false;
            }

            if (stopButton) {
                stopButton.textContent =
                    active
                        ? 'Stop Now'
                        : 'Not Running';

                stopButton.style.display =
                    active ? 'block' : 'none';

                stopButton.disabled = false;
            }

            const resetButton =
                document.getElementById(
                    RESET_BUTTON_ID
                );

            if (resetButton) {
                resetButton.disabled = false;
            }
        }

        function addControls() {
            if (
                !document.getElementById(
                    START_BUTTON_ID
                )
            ) {
                const button =
                    document.createElement('button');

                button.id = START_BUTTON_ID;

                button.addEventListener(
                    'click',
                    async () => {
                        if (isActive()) {
                            stopDeletion();
                        } else {
                            await runExclusively(startDeletion);
                        }
                    }
                );

                document.body.appendChild(button);
            }

            if (
                !document.getElementById(
                    STOP_BUTTON_ID
                )
            ) {
                const button =
                    document.createElement('button');

                button.id = STOP_BUTTON_ID;
                button.textContent = 'Stop Now';

                button.addEventListener(
                    'click',
                    stopDeletion
                );

                document.body.appendChild(button);
            }

            if (
                !document.getElementById(
                    RESET_BUTTON_ID
                )
            ) {
                const button =
                    document.createElement('button');

                button.id = RESET_BUTTON_ID;
                button.textContent =
                    'Reset Batch State';

                button.addEventListener(
                    'click',
                    resetState
                );

                document.body.appendChild(button);
            }

            if (
                !document.getElementById(
                    STATUS_PANEL_ID
                )
            ) {
                const panel =
                    document.createElement('div');

                panel.id = STATUS_PANEL_ID;
                panel.textContent =
                    'Detecting conversation...';

                document.body.appendChild(panel);
            }

            updateControls();
        }

        async function waitForCondition(
            conditionFunction,
            timeoutMilliseconds,
            intervalMilliseconds = 40
        ) {
            const startedAt = Date.now();

            while (
                Date.now() - startedAt <
                timeoutMilliseconds
            ) {
                try {
                    const result =
                        conditionFunction();

                    if (result) {
                        return result;
                    }
                } catch (error) {
                    console.debug(
                        'Condition check error:',
                        error
                    );
                }

                await sleep(intervalMilliseconds);
            }

            return false;
        }

        async function waitForChatSession() {
            return waitForCondition(
                () =>
                    document.querySelector(
                        'ms-chat-session'
                    ),
                30000,
                100
            );
        }

        async function detectTurnCountFast() {
            const firstPositiveCount =
                await waitForCondition(
                    () => {
                        const count =
                            getTurnCount();

                        return count > 0
                            ? count
                            : false;
                    },
                    FIRST_TURN_TIMEOUT_MS,
                    100
                );

            if (!firstPositiveCount) {
                throw new Error(
                    'No conversation turns were detected.'
                );
            }

            const startedAt = Date.now();

            let previousCount =
                getTurnCount();

            let stableReadings = 0;

            while (
                Date.now() - startedAt <
                MAX_COUNT_DETECTION_MS
            ) {
                await sleep(
                    COUNT_SAMPLE_INTERVAL_MS
                );

                const currentCount =
                    getTurnCount();

                setStatus(
                    `Rapid detection\n\n` +
                    `Detected turns: ${currentCount}\n` +
                    `Stable readings: ${stableReadings} of ` +
                    `${REQUIRED_STABLE_READINGS}`
                );

                if (
                    currentCount === previousCount &&
                    currentCount > 0
                ) {
                    stableReadings++;

                    if (
                        stableReadings >=
                        REQUIRED_STABLE_READINGS
                    ) {
                        return currentCount;
                    }
                } else {
                    previousCount =
                        currentCount;

                    stableReadings = 0;
                }
            }

            const finalCount =
                getTurnCount();

            if (finalCount <= 0) {
                throw new Error(
                    'The conversation count could not be detected.'
                );
            }

            return finalCount;
        }

        function getMoreOptionsButton(
            turnElement
        ) {
            if (!turnElement) {
                return null;
            }

            const optionsComponent =
                turnElement.querySelector(
                    'ms-chat-turn-options'
                );

            const root =
                optionsComponent || turnElement;

            const buttons =
                Array.from(
                    root.querySelectorAll('button')
                );

            return (
                buttons.find(button => {
                    const ariaLabel =
                        (
                            button.getAttribute(
                                'aria-label'
                            ) || ''
                        ).toLowerCase();

                    return (
                        button.matches(
                            '.mat-mdc-menu-trigger'
                        ) ||
                        button.getAttribute(
                            'aria-haspopup'
                        ) === 'menu' ||
                        ariaLabel.includes('more') ||
                        ariaLabel.includes('option')
                    );
                }) ||
                null
            );
        }

        function getOpenMenu() {
            const candidates =
                Array.from(
                    document.querySelectorAll(
                        '.cdk-overlay-container [role="menu"],' +
                        '.cdk-overlay-container .mat-mdc-menu-panel,' +
                        '.cdk-overlay-container .mat-mdc-menu-content'
                    )
                );

            return (
                candidates.find(isVisible) ||
                null
            );
        }

        function findConfirmationButton() {
            const dialogs =
                Array.from(
                    document.querySelectorAll(
                        'mat-dialog-container,' +
                        '.mat-mdc-dialog-container,' +
                        '[role="dialog"]'
                    )
                );

            const dialog =
                dialogs.find(isVisible);

            if (!dialog) {
                return null;
            }

            const buttons =
                Array.from(
                    dialog.querySelectorAll('button')
                );

            return (
                buttons.find(button => {
                    const text =
                        (
                            button.textContent || ''
                        )
                            .replace(/\s+/g, ' ')
                            .trim()
                            .toLowerCase();

                    return (
                        text === 'delete' ||
                        text === 'confirm' ||
                        (
                            button.type === 'submit' &&
                            text !== 'cancel'
                        )
                    );
                }) ||
                null
            );
        }

        async function closeOpenOverlays() {
            document.dispatchEvent(
                new KeyboardEvent(
                    'keydown',
                    {
                        key: 'Escape',
                        code: 'Escape',
                        bubbles: true
                    }
                )
            );

            await sleep(
                OVERLAY_SETTLE_MS
            );
        }

        async function deleteCurrentOldestTurn() {
            const oldestTurn =
                document.querySelector(
                    'ms-chat-session ms-chat-turn'
                );

            if (!oldestTurn) {
                return {
                    success: false,
                    reason:
                        'No oldest turn was found.'
                };
            }

            const beforeCount =
                getTurnCount();

            oldestTurn.scrollIntoView({
                block: 'center',
                behavior: 'auto'
            });

            await sleep(
                SCROLL_SETTLE_MS
            );

            await closeOpenOverlays();

            const { failure } = await aiStudioTurnDeletion.initiate(oldestTurn, {
                getTrigger: getMoreOptionsButton,
                waitForMenu: () => waitForCondition(getOpenMenu, MENU_TIMEOUT_MS, 30),
                closeMenu: (_, reason) => reason === 'missing-command' && closeOpenOverlays(),
                allowAlternateMarkup: true
            });

            if (failure) {
                const reasons = {
                    'missing-trigger': 'The oldest turn options button was not found.',
                    'missing-menu': 'The turn menu did not open.',
                    'missing-command': 'The Delete command was not found.'
                };
                return { success: false, reason: reasons[failure] };
            }

            const confirmationButton =
                await waitForCondition(
                    () =>
                        findConfirmationButton(),
                    CONFIRMATION_TIMEOUT_MS,
                    25
                );

            if (confirmationButton) {
                confirmationButton.click();
            }

            const countDecreased =
                await waitForCondition(
                    () =>
                        getTurnCount() <
                        beforeCount,
                    TURN_REMOVAL_TIMEOUT_MS,
                    50
                );

            if (!countDecreased) {
                return {
                    success: false,
                    reason:
                        `Turn count stayed at ${beforeCount}.`
                };
            }

            return {
                success: true,
                beforeCount,
                afterCount:
                    getTurnCount()
            };
        }

        async function verifyPendingBatch(
            currentCount
        ) {
            if (
                !getBoolean(
                    PENDING_BATCH_KEY
                )
            ) {
                return;
            }

            const beforeCount =
                getNumber(
                    COUNT_BEFORE_BATCH_KEY,
                    currentCount
                );

            const locallyDeleted =
                getNumber(
                    LOCALLY_DELETED_KEY,
                    0
                );

            const persistedDecrease =
                Math.max(
                    0,
                    beforeCount -
                    currentCount
                );

            setBoolean(
                PENDING_BATCH_KEY,
                false
            );

            if (persistedDecrease > 0) {
                const priorVerified =
                    getNumber(
                        VERIFIED_DELETIONS_KEY,
                        0
                    );

                setNumber(
                    VERIFIED_DELETIONS_KEY,
                    priorVerified +
                    persistedDecrease
                );

                setNumber(
                    ZERO_PROGRESS_BATCHES_KEY,
                    0
                );

                setStatus(
                    `Previous batch verified\n\n` +
                    `Before: ${beforeCount}\n` +
                    `Saved count now: ${currentCount}\n` +
                    `Locally attempted: ${locallyDeleted}\n` +
                    `Actually persisted: ${persistedDecrease}\n\n` +
                    `Next batch remains ${FIXED_BATCH_SIZE}.`
                );

                return;
            }

            const zeroProgressBatches =
                getNumber(
                    ZERO_PROGRESS_BATCHES_KEY,
                    0
                ) + 1;

            setNumber(
                ZERO_PROGRESS_BATCHES_KEY,
                zeroProgressBatches
            );

            setStatus(
                `Previous batch saved zero deletions\n\n` +
                `Saved count: ${currentCount}\n` +
                `Failure: ${zeroProgressBatches} of ` +
                `${MAX_ZERO_PROGRESS_BATCHES}`
            );

            if (
                zeroProgressBatches >=
                MAX_ZERO_PROGRESS_BATCHES
            ) {
                setBoolean(
                    ACTIVE_KEY,
                    false
                );

                throw new Error(
                    'Three consecutive batches produced zero saved deletions.'
                );
            }
        }

        async function runFixedBatch() {
            const currentCount =
                getTurnCount();

            const remainingToDelete =
                currentCount -
                KEEP_LAST_TURNS;

            const intendedBatchSize =
                Math.min(
                    FIXED_BATCH_SIZE,
                    remainingToDelete
                );

            let locallyDeleted = 0;

            for (
                let index = 0;
                index < intendedBatchSize;
                index++
            ) {
                if (
                    stopRequested ||
                    !isActive()
                ) {
                    break;
                }

                setStatus(
                    `Deleting fixed batch\n\n` +
                    `Deletion: ${index + 1} of ` +
                    `${intendedBatchSize}\n` +
                    `Visible turns: ${getTurnCount()}\n` +
                    `Keep target: ${KEEP_LAST_TURNS}`
                );

                const result =
                    await deleteCurrentOldestTurn();

                if (!result.success) {
                    setStatus(
                        `Deletion ${index + 1} failed\n\n` +
                        `${result.reason}\n\n` +
                        `Reloading to verify completed deletions.`
                    );

                    break;
                }

                locallyDeleted++;

                await sleep(
                    BETWEEN_DELETIONS_MS
                );
            }

            return {
                intendedBatchSize,
                locallyDeleted
            };
        }

        async function processNextBatch() {
            if (
                processing ||
                !isActive()
            ) {
                return;
            }

            processing = true;
            updateControls();

            try {
                const session =
                    await waitForChatSession();

                if (!session) {
                    throw new Error(
                        'The AI Studio conversation did not load.'
                    );
                }

                const detectedCount =
                    await detectTurnCountFast();

                await verifyPendingBatch(
                    detectedCount
                );

                if (!isActive()) {
                    return;
                }

                const savedCount =
                    getTurnCount();

                if (
                    savedCount <=
                    KEEP_LAST_TURNS
                ) {
                    const verifiedDeletions =
                        getNumber(
                            VERIFIED_DELETIONS_KEY,
                            0
                        );

                    setBoolean(
                        ACTIVE_KEY,
                        false
                    );

                    setBoolean(
                        PENDING_BATCH_KEY,
                        false
                    );

                    updateControls();

                    setStatus(
                        `Deletion complete\n\n` +
                        `Current saved turns: ${savedCount}\n` +
                        `Verified deletions: ${verifiedDeletions}`
                    );

                    alert(
                        `Deletion complete.\n\n` +
                        `Current saved turns: ${savedCount}\n` +
                        `Verified deletions: ${verifiedDeletions}`
                    );

                    return;
                }

                setNumber(
                    COUNT_BEFORE_BATCH_KEY,
                    savedCount
                );

                const result =
                    await runFixedBatch();

                if (
                    stopRequested ||
                    !isActive()
                ) {
                    return;
                }

                if (
                    result.locallyDeleted <= 0
                ) {
                    throw new Error(
                        'No visible turns were deleted in this batch.'
                    );
                }

                setNumber(
                    LOCALLY_DELETED_KEY,
                    result.locallyDeleted
                );

                setBoolean(
                    PENDING_BATCH_KEY,
                    true
                );

                setStatus(
                    `Batch completed locally\n\n` +
                    `Deleted locally: ${result.locallyDeleted}\n` +
                    `Visible turns now: ${getTurnCount()}\n\n` +
                    `Waiting for saving, then reloading once.`
                );

                await sleep(
                    SAVE_WAIT_AFTER_BATCH_MS
                );

                if (
                    stopRequested ||
                    !isActive()
                ) {
                    return;
                }

                location.reload();
            } catch (error) {
                console.error(error);

                setBoolean(
                    ACTIVE_KEY,
                    false
                );

                setBoolean(
                    PENDING_BATCH_KEY,
                    false
                );

                updateControls();

                setStatus(
                    `Deletion stopped\n\n${error.message}`
                );

                alert(
                    `Deletion stopped.\n\n${error.message}`
                );
            } finally {
                processing = false;
                updateControls();
            }
        }

        async function startDeletion() {
            if (processing) {
                return;
            }

            processing = true;
            updateControls();

            try {
                const session =
                    await waitForChatSession();

                if (!session) {
                    throw new Error(
                        'AI Studio has not loaded the conversation.'
                    );
                }

                const currentCount =
                    await detectTurnCountFast();

                if (
                    currentCount <=
                    KEEP_LAST_TURNS
                ) {
                    alert(
                        `Detected ${currentCount} turns.\n\n` +
                        `Nothing needs to be deleted.`
                    );

                    return;
                }

                const approved =
                    confirm(
                        `Detected turns: ${currentCount}\n\n` +
                        `Delete permanently: ` +
                        `${currentCount - KEEP_LAST_TURNS}\n` +
                        `Keep newest: ${KEEP_LAST_TURNS}\n` +
                        `Fixed batch size: ${FIXED_BATCH_SIZE}\n\n` +
                        `Proceed?`
                    );

                if (!approved) {
                    return;
                }

                clearAllRelatedStates();

                setBoolean(
                    ACTIVE_KEY,
                    true
                );

                setBoolean(
                    PENDING_BATCH_KEY,
                    false
                );

                setNumber(
                    STARTING_COUNT_KEY,
                    currentCount
                );

                setNumber(
                    VERIFIED_DELETIONS_KEY,
                    0
                );

                setNumber(
                    ZERO_PROGRESS_BATCHES_KEY,
                    0
                );

                stopRequested = false;
                processing = false;

                updateControls();

                await processNextBatch();
            } catch (error) {
                alert(
                    `Could not start deletion.\n\n` +
                    `${error.message}`
                );
            } finally {
                processing = false;
                updateControls();
            }
        }

        function stopDeletion() {
            stopRequested = true;

            setBoolean(
                ACTIVE_KEY,
                false
            );

            setBoolean(
                PENDING_BATCH_KEY,
                false
            );

            processing = false;

            updateControls();

            setStatus(
                `Deletion stopped by user\n\n` +
                `Current turns: ${getTurnCount()}\n` +
                `Verified deletions: ` +
                `${getNumber(VERIFIED_DELETIONS_KEY, 0)}`
            );
        }

        function resetState() {
            clearAllRelatedStates();

            processing = false;
            stopRequested = false;

            updateControls();

            setStatus(
                `All saved batch states reset\n\n` +
                `Detected turns: ${getTurnCount()}\n` +
                `Target retained: ${KEEP_LAST_TURNS}`
            );
        }

        async function runExclusively(action) {
            if (running || isDeleting) return;
            running = true;
            updateChatMultiDeleteButtonState();
            try {
                await action();
            } finally {
                running = false;
                updateChatMultiDeleteButtonState();
            }
        }

        async function initialize() {
            addControls();

            const session =
                await waitForChatSession();

            if (!session) {
                setStatus(
                    'The AI Studio conversation could not be found.'
                );

                return;
            }

            if (isActive()) {
                setStatus(
                    `Resuming fixed batches of ${FIXED_BATCH_SIZE}...`
                );

                await runExclusively(processNextBatch);
            } else {
                setStatus(
                    `Ready\n\n` +
                    `Currently detected turns: ${getTurnCount()}\n` +
                    `Target retained: ${KEEP_LAST_TURNS}\n` +
                    `Fixed batch size: ${FIXED_BATCH_SIZE}`
                );
            }

            updateControls();
        }

        return { initialize, isBusy: () => running || isActive() };
    }

    function initialize() {
        const currentPath = window.location.pathname;
        console.log("GM Initializing for path:", currentPath);
        if (currentPath.startsWith('/prompts/')) {
            console.log("GM Running Chat View Enhancements");
            rapidDeletion = createRapidDeletion();
            void rapidDeletion.initialize();
            observeChatArea();
        } else if (currentPath === '/library') {
            console.log("GM Running Library View Enhancements");
            observeLibraryTable();
        } else {
            console.log("GM No enhancements for this page.");
        }
    }

    console.log("AI Studio Bulk Chat Turn & Library Item Selector/Deleter (v0.8.0): Waiting for document ready state...");
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        console.log("GM Document ready, starting initialization soon...");
        setTimeout(initialize, 1300);
    } else {
        console.log("GM Adding DOMContentLoaded listener...");
        document.addEventListener('DOMContentLoaded', () => {
            console.log("GM DOMContentLoaded fired, starting initialization soon...");
            setTimeout(initialize, 1300);
        });
    }
})();
