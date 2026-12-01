// ==UserScript==
// @name         Google AI Studio | Conversation/Chat Markdown-Export/Download (XHR/DOM)
// @namespace    https://greasyfork.org/en/users/1462137-piknockyou
// @version      3.1.8
// @homepageURL  https://github.com/mongkokman91/userscripts/blob/main/scripts/AI%20Studio%20Tools.user.js
// @updateURL    https://raw.githubusercontent.com/mongkokman91/userscripts/main/scripts/AI%20Studio%20Tools.user.js
// @downloadURL  https://raw.githubusercontent.com/mongkokman91/userscripts/main/scripts/AI%20Studio%20Tools.user.js
// @author       Piknockyou (vibe-coded)
// @license      AGPL-3.0
// @description  Exports the full conversation to Markdown with collapsible thinking blocks and code execution. Supports dual extraction modes: XHR (instant, recommended) and DOM (scroll-based fallback).
// @match        https://aistudio.google.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=aistudio.google.com
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @run-at       document-start
// ==/UserScript==

(function() {
    'use strict';

    //================================================================================
    // GLOBAL STATE
    //================================================================================

    // XHR State
    let capturedChatData = null;
    let capturedTimestamp = 0;

    // DOM State
    let isScrolling = false;
    let collectedDOMData = new Map();
    let scrollCount = 0;
    let abortController = null;

    // UI State
    let downloadButton = null;
    let downloadIcon = null;
    let tooltipElement = null;
    let currentTooltipTarget = null;

    //================================================================================
    // CONFIGURATION
    //================================================================================
    const DEFAULT_CONFIG = {
        EXTRACTION_MODE: 'xhr',  // 'xhr' or 'dom'
        INCLUDE_USER: true,
        INCLUDE_MODEL: true,
        INCLUDE_THINKING: true,
        COLLAPSIBLE_THINKING: true,
        INCLUDE_CODE_EXECUTION: true,
        COLLAPSIBLE_CODE_EXECUTION: true,
        COLLAPSIBLE_CODE_RESULT: true,
        HINT_DISMISSED: false
    };

    let CONFIG = { ...DEFAULT_CONFIG };

    //================================================================================
    // DOM EXTRACTION CONSTANTS
    //================================================================================
    const SCROLL_DELAY_MS = 50;
    const RAW_MODE_RENDER_DELAY_MS = 300;
    const THOUGHT_EXPAND_DELAY_MS = 500;
    const THOUGHT_MIN_LENGTH = 10;
    const MAX_SCROLL_ATTEMPTS = 10000;
    const BOTTOM_DETECTION_TOLERANCE = 10;
    const MIN_SCROLL_DISTANCE_THRESHOLD = 5;
    const SCROLL_PARENT_SEARCH_DEPTH = 5;
    const FINAL_COLLECTION_DELAY_MS = 300;
    const UPWARD_SCROLL_DELAY_MS = 1000;
    const SCROLL_INCREMENT_INITIAL = 150;

    //================================================================================
    // SETTINGS STORAGE
    //================================================================================
    function loadSettings() {
        try {
            const saved = GM_getValue('aistudio_export_config', null);
            if (saved) {
                CONFIG = { ...DEFAULT_CONFIG, ...JSON.parse(saved) };
                log('Settings loaded from storage.', 'success');
            }
        } catch (e) {
            log(`Failed to load settings: ${e.message}`, 'error');
        }
    }

    function saveSettings() {
        try {
            GM_setValue('aistudio_export_config', JSON.stringify(CONFIG));
            log('Settings saved.', 'success');
        } catch (e) {
            log(`Failed to save settings: ${e.message}`, 'error');
        }
    }

    function log(msg, type = 'info') {
        const color = type === 'success' ? '#34a853' : type === 'error' ? '#ea4335' : type === 'warn' ? '#fbbc04' : '#e8eaed';
        console.log(`%c[AI Studio Export] ${msg}`, `color: ${color}; font-weight: bold;`);
    }

    //================================================================================
    // CORE XHR INTERCEPTOR
    //================================================================================
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function(method, url) {
        this._url = url;
        return originalOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function(body) {
        this.addEventListener('load', function() {
            if (this._url && (
                this._url.includes('ResolveDriveResource') ||
                this._url.includes('CreatePrompt') ||
                this._url.includes('UpdatePrompt')
            )) {
                try {
                    const rawText = this.responseText.replace(/^\)\]\}'/, '').trim();
                    let json = JSON.parse(rawText);

                    if (Array.isArray(json) && json.length > 0) {
                        // Determine endpoint type for logging
                        let endpoint = 'ResolveDriveResource';
                        if (this._url.includes('CreatePrompt')) endpoint = 'CreatePrompt';
                        else if (this._url.includes('UpdatePrompt')) endpoint = 'UpdatePrompt';

                        // Normalize structure: ResolveDriveResource returns [[...]], others return [...]
                        // Wrap to [[...]] format so capturedChatData[0] always gives the prompt data
                        if (typeof json[0] === 'string' && json[0].startsWith('prompts/')) {
                            json = [json];
                        }

                        log(`${endpoint} intercepted. Size: ${rawText.length} chars.`, 'success');
                        capturedChatData = json;
                        capturedTimestamp = Date.now();
                    }
                } catch (err) {
                    log(`XHR interceptor error: ${err.message}`, 'error');
                }
            }
        });
        return originalSend.apply(this, arguments);
    };

    //================================================================================
    // XHR PARSING LOGIC
    //================================================================================

    function isTurn(arr) {
        if (!Array.isArray(arr)) return false;
        return arr.includes('user') || arr.includes('model');
    }

    function findHistoryRecursive(node, depth = 0) {
        if (depth > 4) return null;
        if (!Array.isArray(node)) return null;

        const firstFew = node.slice(0, 5);
        const childrenAreTurns = firstFew.some(child => isTurn(child));

        if (childrenAreTurns) {
            log(`Found history at depth ${depth}. Contains ${node.length} items.`, 'info');
            return node;
        }

        for (const child of node) {
            if (Array.isArray(child)) {
                const result = findHistoryRecursive(child, depth + 1);
                if (result) return result;
            }
        }
        return null;
    }

    function extractTextFromTurn(turn) {
        let candidates = [];

        function scan(item, d=0) {
            if (d > 3) return;
            if (typeof item === 'string' && item.length > 1) {
                if (!['user', 'model', 'function'].includes(item)) candidates.push(item);
            } else if (Array.isArray(item)) {
                item.forEach(sub => scan(sub, d+1));
            }
        }

        scan(turn.slice(0, 3));
        return candidates.sort((a, b) => b.length - a.length)[0] || "";
    }

    function isThinkingTurn(turn) {
        // Position 19 = 1 indicates a thinking/reasoning block
        return Array.isArray(turn) && turn.length > 19 && turn[19] === 1;
    }

    function isResponseTurn(turn) {
        // Position 16 = 1 indicates a regular response
        return Array.isArray(turn) && turn.length > 16 && turn[16] === 1;
    }

    function isCodeExecutionTurn(turn) {
        // Position 10 contains [1, "code_string"] for executable code blocks
        return Array.isArray(turn) && turn.length > 10 &&
            Array.isArray(turn[10]) && turn[10][0] === 1 && typeof turn[10][1] === 'string';
    }

    function isCodeResultTurn(turn) {
        // Position 11 contains [1, "result_string"] for code execution results
        return Array.isArray(turn) && turn.length > 11 &&
            Array.isArray(turn[11]) && turn[11][0] === 1 && typeof turn[11][1] === 'string';
    }

    function extractCodeFromTurn(turn) {
        if (isCodeExecutionTurn(turn)) {
            return turn[10][1];
        }
        return null;
    }

    function extractCodeResultFromTurn(turn) {
        if (isCodeResultTurn(turn)) {
            return turn[11][1];
        }
        return null;
    }

    //================================================================================
    // DOM EXTRACTION MODULE
    //================================================================================

    /**
     * Creates a delay/promise for asynchronous operations.
     */
    function delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Detects whether the page is currently in Raw Mode or Rendered Mode.
     * Raw Mode shows plain markdown text in .very-large-text-container
     * Rendered Mode shows formatted content in ms-cmark-node elements
     */
    function detectCurrentMode() {
        const firstUserTurn = document.querySelector('ms-chat-turn .chat-turn-container.user');
        if (firstUserTurn) {
            const hasRawContainer = firstUserTurn.querySelector('ms-text-chunk .very-large-text-container');
            const hasCmarkNode = firstUserTurn.querySelector('ms-text-chunk ms-cmark-node');

            if (hasRawContainer && !hasCmarkNode) {
                log("Detected mode: Raw Mode", 'info');
                return 'raw';
            }
            if (hasCmarkNode && !hasRawContainer) {
                log("Detected mode: Rendered Mode", 'info');
                return 'rendered';
            }
        }

        log("Could not detect mode, assuming Rendered Mode", 'warn');
        return 'rendered';
    }

    /**
     * Automates the Raw Mode toggle functionality in Google AI Studio.
     * Uses synchronous click sequence to prevent menu from visually appearing.
     */
    async function toggleRawMode() {
        log("Attempting to toggle Raw Mode silently...");

        try {
            const moreButton = document.querySelector('button[aria-label="View more actions"]');
            if (!moreButton) {
                log("Error: 'More actions' button not found.", 'error');
                return false;
            }

            // Open menu + find Raw Mode + click — all synchronous = no visible menu flash
            moreButton.click();

            // Immediately query menu items (synchronous, no delay)
            const menuItems = document.querySelectorAll('.cdk-overlay-container .mat-mdc-menu-content button[role="menuitem"]');
            let rawModeClicked = false;

            for (const item of menuItems) {
                if (item.textContent.includes('Raw Mode')) {
                    item.click();
                    rawModeClicked = true;
                    log("Raw Mode toggled silently.", 'success');
                    break;
                }
            }

            if (!rawModeClicked) {
                // Close menu if Raw Mode not found
                document.body.click();
                log("Error: 'Raw Mode' button not found in menu.", 'error');
                return false;
            }

            // Wait for UI to re-render after mode switch
            await delay(RAW_MODE_RENDER_DELAY_MS);
            return true;

        } catch (error) {
            log(`Error toggling Raw Mode: ${error.message}`, 'error');
            return false;
        }
    }

    /**
     * Identifies and returns the main scrollable element for AI Studio conversations.
     */
    function getScrollContainer() {
        log("Searching for scroll container...");

        let scroller = document.querySelector('ms-autoscroll-container');
        if (scroller) {
            log("Found scroll container (ms-autoscroll-container)", 'success');
            return scroller;
        }

        const chatTurnsContainer = document.querySelector('ms-chat-turn')?.parentElement;
        if (chatTurnsContainer) {
            let parent = chatTurnsContainer;
            for (let i = 0; i < SCROLL_PARENT_SEARCH_DEPTH && parent; i++) {
                if (parent.scrollHeight > parent.clientHeight + BOTTOM_DETECTION_TOLERANCE &&
                    (window.getComputedStyle(parent).overflowY === 'auto' ||
                     window.getComputedStyle(parent).overflowY === 'scroll')) {
                    log("Found scroll container (parent search)", 'success');
                    return parent;
                }
                parent = parent.parentElement;
            }
        }

        log("Warning: Using document.documentElement as fallback", 'warn');
        return document.documentElement;
    }

    /**
     * Expands collapsed AI thinking sections to expose hidden content.
     */
    async function expandThinkingSections(modelDiv, turnIndex = 0) {
        let expanded = false;

        try {
            const collapsedPanels = modelDiv.querySelectorAll('mat-expansion-panel[aria-expanded="false"]');
            for (const panel of collapsedPanels) {
                const headerText = panel.querySelector('.mat-expansion-panel-header-title')?.textContent?.toLowerCase() || '';
                const buttonText = panel.querySelector('button[aria-expanded="false"]')?.textContent?.toLowerCase() || '';

                if (headerText.includes('thought') || headerText.includes('thinking') ||
                    buttonText.includes('thought') || buttonText.includes('thinking')) {
                    const expandButton = panel.querySelector('button[aria-expanded="false"]');
                    if (expandButton) {
                        expandButton.click();
                        expanded = true;
                        log(`Expanded thinking section for turn ${turnIndex}`, 'info');
                    }
                }
            }

            const thoughtChunks = modelDiv.querySelectorAll('ms-thought-chunk');
            for (const chunk of thoughtChunks) {
                const showMoreButton = chunk.querySelector('button[aria-expanded="false"], button:not([aria-expanded])');
                if (showMoreButton && showMoreButton.textContent?.toLowerCase().includes('more')) {
                    showMoreButton.click();
                    expanded = true;
                    log(`Expanded thinking chunk for turn ${turnIndex}`, 'info');
                }
            }

            if (expanded) {
                await delay(THOUGHT_EXPAND_DELAY_MS);
            }

            return expanded;
        } catch (error) {
            log(`Error expanding thinking sections for turn ${turnIndex}: ${error.message}`, 'warn');
            return false;
        }
    }

    /**
     * Extracts data from all visible chat turns in the current AI Studio conversation.
     * Always uses Raw Mode selectors since we switch to Raw Mode before extraction.
     */
    async function extractDOMDataIncremental() {
        let newlyFoundCount = 0;
        let dataUpdatedInExistingTurn = false;
        const currentTurns = document.querySelectorAll('ms-chat-turn');

        for (const [index, turn] of currentTurns.entries()) {
            const turnKey = turn;
            const turnContainer = turn.querySelector('.chat-turn-container.user, .chat-turn-container.model');
            if (!turnContainer) continue;

            let isNewTurn = !collectedDOMData.has(turnKey);
            let extractedInfo = collectedDOMData.get(turnKey) || {
                type: 'unknown',
                userText: null,
                thoughtText: null,
                responseText: null,
                codeText: null,
                codeResultText: null
            };

            if (isNewTurn) {
                collectedDOMData.set(turnKey, extractedInfo);
                newlyFoundCount++;
            }

            let dataWasUpdatedThisTime = false;

            if (turnContainer.classList.contains('user')) {
                if (extractedInfo.type === 'unknown') extractedInfo.type = 'user';
                if (!extractedInfo.userText) {
                    // Raw Mode selector
                    const rawContainer = turn.querySelector('ms-text-chunk .very-large-text-container');
                    if (rawContainer) {
                        extractedInfo.userText = rawContainer.textContent.trim();
                        dataWasUpdatedThisTime = true;
                        log(`Extracted user text from turn ${index}: "${extractedInfo.userText.substring(0, 50)}..."`);
                    }
                }
            } else if (turnContainer.classList.contains('model')) {
                if (extractedInfo.type === 'unknown') extractedInfo.type = 'model';

                await expandThinkingSections(turn, index);

                // Extract AI thinking output (Raw Mode selector)
                if (!extractedInfo.thoughtText) {
                    const rawThought = turn.querySelector('ms-thought-chunk .very-large-text-container');
                    if (rawThought) {
                        const thoughtText = rawThought.textContent.trim();
                        if (thoughtText && thoughtText.length >= THOUGHT_MIN_LENGTH) {
                            extractedInfo.thoughtText = thoughtText;
                            dataWasUpdatedThisTime = true;
                            log(`Extracted AI thinking from turn ${index}: "${thoughtText.substring(0, 50)}..."`);
                        }
                    }
                }

                // Extract code execution blocks (DOM: look for ms-code-execution-chunk or similar)
                if (!extractedInfo.codeText) {
                    const codeChunk = turn.querySelector('ms-code-execution-chunk pre, .code-execution pre, .executable-code pre');
                    if (codeChunk) {
                        extractedInfo.codeText = codeChunk.textContent.trim();
                        dataWasUpdatedThisTime = true;
                        log(`Extracted code execution from turn ${index}: "${extractedInfo.codeText.substring(0, 50)}..."`);
                    }
                }

                // Extract code execution results
                if (!extractedInfo.codeResultText) {
                    const resultChunk = turn.querySelector('ms-code-execution-result pre, .code-execution-result pre, .execution-result pre');
                    if (resultChunk) {
                        extractedInfo.codeResultText = resultChunk.textContent.trim();
                        dataWasUpdatedThisTime = true;
                        log(`Extracted code result from turn ${index}: "${extractedInfo.codeResultText.substring(0, 50)}..."`);
                    }
                }

                // Extract AI response (Raw Mode selector)
                if (!extractedInfo.responseText) {
                    const responseChunks = Array.from(turn.querySelectorAll('.turn-content > ms-prompt-chunk'));
                    const responseTexts = responseChunks
                        .filter(chunk => !chunk.querySelector('ms-thought-chunk'))
                        .map(chunk => {
                            const rawContainer = chunk.querySelector('ms-text-chunk .very-large-text-container');
                            if (rawContainer) {
                                return rawContainer.textContent.trim();
                            }
                            return chunk.innerText.trim();
                        })
                        .filter(text => text);

                    if (responseTexts.length > 0) {
                        extractedInfo.responseText = responseTexts.join('\n\n');
                        dataWasUpdatedThisTime = true;
                        log(`Extracted AI response from turn ${index} with ${responseTexts.length} chunks`);
                    } else if (!extractedInfo.thoughtText) {
                        const turnContent = turn.querySelector('.turn-content');
                        if (turnContent) {
                            extractedInfo.responseText = turnContent.innerText.trim();
                            dataWasUpdatedThisTime = true;
                            log(`Extracted AI response from turn ${index} using fallback`);
                        }
                    }
                }

                // Set turn type
                if (dataWasUpdatedThisTime) {
                    if (extractedInfo.codeText && !extractedInfo.responseText && !extractedInfo.thoughtText) {
                        extractedInfo.type = 'model_code';
                    } else if (extractedInfo.codeResultText && !extractedInfo.responseText && !extractedInfo.thoughtText && !extractedInfo.codeText) {
                        extractedInfo.type = 'model_code_result';
                    } else if (extractedInfo.thoughtText && extractedInfo.responseText) {
                        extractedInfo.type = 'model_thought_reply';
                    } else if (extractedInfo.responseText) {
                        extractedInfo.type = 'model_reply';
                    } else if (extractedInfo.thoughtText) {
                        extractedInfo.type = 'model_thought';
                    }
                }
            }

            if (dataWasUpdatedThisTime) {
                collectedDOMData.set(turnKey, extractedInfo);
                dataUpdatedInExistingTurn = true;
            }
        }

        return newlyFoundCount > 0 || dataUpdatedInExistingTurn;
    }

    /**
     * Preloads conversation history by repeatedly scrolling to the top.
     */
    async function preloadHistory(scroller) {
        log("Preloading history by scrolling to top...");
        let lastHeight = 0;
        const isWindowScroller = (scroller === document.documentElement || scroller === document.body);
        const getScrollHeight = () => isWindowScroller ? document.documentElement.scrollHeight : scroller.scrollHeight;

        for (let i = 0; i < 5; i++) {
            if (isWindowScroller) { window.scrollTo({ top: 0, behavior: 'instant' }); }
            else { scroller.scrollTo({ top: 0, behavior: 'instant' }); }

            await delay(UPWARD_SCROLL_DELAY_MS);

            const newHeight = getScrollHeight();
            if (newHeight <= lastHeight + MIN_SCROLL_DISTANCE_THRESHOLD) {
                log(`History preloading stable at height: ${newHeight}px`, 'success');
                break;
            }
            lastHeight = newHeight;
            log(`Preloading... scrollHeight grew to ${newHeight}px`);
        }

        log("Preloading complete, starting capture from the top.");
    }

    /**
     * Performs high-speed auto-scrolling through AI Studio conversations to capture all content.
     */
    async function autoScrollAndCapture() {
        log("Starting auto-scroll...");
        isScrolling = true;
        collectedDOMData.clear();
        scrollCount = 0;

        const scroller = getScrollContainer();
        log(`Using scroll element: ${scroller.tagName}.${scroller.className.split(' ').join('.')}`);

        const isWindowScroller = (scroller === document.documentElement || scroller === document.body);

        // Artificial tiny upward scroll to initiate
        if (isWindowScroller) { window.scrollBy(0, -10); }
        else { scroller.scrollTop -= 10; }
        await delay(100);

        await preloadHistory(scroller);

        log(`Starting incremental scroll (up to ${MAX_SCROLL_ATTEMPTS} attempts)...`);
        let reachedEnd = false;
        const scrollIncrement = SCROLL_INCREMENT_INITIAL;

        // Initial collection
        await extractDOMDataIncremental();
        log(`Initial collection: ${collectedDOMData.size} messages`);

        while (scrollCount < MAX_SCROLL_ATTEMPTS && !reachedEnd && isScrolling) {
            if (abortController && abortController.signal.aborted) {
                log('Scroll aborted by user.', 'warn');
                isScrolling = false;
                break;
            }

            const currentTop = scroller.scrollTop;
            const clientHeight = scroller.clientHeight;
            const scrollHeight = scroller.scrollHeight;

            // End detection
            if (scrollCount > 0 && currentTop + clientHeight >= scrollHeight - BOTTOM_DETECTION_TOLERANCE) {
                log("Reached bottom of conversation", 'success');
                reachedEnd = true;
                break;
            }

            // Calculate next scroll position
            let intendedScrollTarget = currentTop + scrollIncrement;
            const maxPossibleScrollTop = scrollHeight - clientHeight;
            if (intendedScrollTarget > maxPossibleScrollTop) {
                intendedScrollTarget = maxPossibleScrollTop;
            }

            scroller.scrollTop = intendedScrollTarget;
            scrollCount++;

            await delay(SCROLL_DELAY_MS);

            const effectiveScrollTop = scroller.scrollTop;
            const actualScrolledDistance = effectiveScrollTop - currentTop;

            if (actualScrolledDistance < MIN_SCROLL_DISTANCE_THRESHOLD && scrollCount > 1) {
                log("Scroll effectively stopped, assuming end of conversation", 'success');
                reachedEnd = true;
                break;
            }

            await extractDOMDataIncremental();

            // Update tooltip with progress (throttled)
            if (scrollCount % 20 === 0) {
                updateDOMProgressTooltip();
            }

            log(`Scroll ${scrollCount}/${MAX_SCROLL_ATTEMPTS}... Found ${collectedDOMData.size} messages`);
        }

        if (scrollCount >= MAX_SCROLL_ATTEMPTS) {
            log(`Reached maximum scroll attempts limit (${MAX_SCROLL_ATTEMPTS}).`, 'warn');
        } else if (reachedEnd) {
            log(`Scroll completed after ${scrollCount} attempts.`, 'success');
        }

        // Final collection passes
        log("Performing final collection passes...");

        scroller.scrollTop = 0;
        await delay(FINAL_COLLECTION_DELAY_MS);
        await extractDOMDataIncremental();

        scroller.scrollTop = scroller.scrollHeight / 2;
        await delay(FINAL_COLLECTION_DELAY_MS);
        await extractDOMDataIncremental();

        scroller.scrollTop = scroller.scrollHeight;
        await delay(FINAL_COLLECTION_DELAY_MS);
        await extractDOMDataIncremental();

        log(`Final data collection complete. Total records: ${collectedDOMData.size}`, 'success');
        isScrolling = false;
        return !abortController?.signal.aborted;
    }

    /**
     * Updates the tooltip during DOM extraction to show progress.
     */
    function updateDOMProgressTooltip() {
        if (tooltipElement && downloadButton) {
            tooltipElement.textContent = `Extracting conversation...\nFound: ${collectedDOMData.size} messages\nClick to abort`;
        }
    }

    //================================================================================
    // SHARED MARKDOWN GENERATION
    //================================================================================

    /**
     * Generates markdown from XHR data (normalized turn arrays).
     */
    function generateMarkdownFromXHR(historyArray, title) {
        let mdContent = `# ${title}\n\n`;
        let pendingThinking = [];
        let pendingCode = [];

        historyArray.forEach((turn) => {
            const isUser = turn.includes('user');
            const isModel = turn.includes('model');

            if (isUser) {
                if (CONFIG.INCLUDE_USER) {
                    let text = extractTextFromTurn(turn);
                    if (text) {
                        mdContent += `### **USER**\n\n${text}\n\n---\n\n`;
                    }
                }
                pendingThinking = [];
                pendingCode = [];
            } else if (isModel) {
                const thinking = isThinkingTurn(turn);
                const response = isResponseTurn(turn);
                const codeExec = isCodeExecutionTurn(turn);
                const codeResult = isCodeResultTurn(turn);

                // Handle code execution turns (buffer them)
                if (CONFIG.INCLUDE_CODE_EXECUTION && (codeExec || codeResult)) {
                    const code = extractCodeFromTurn(turn);
                    const result = extractCodeResultFromTurn(turn);

                    if (code) {
                        pendingCode.push({ type: 'code', content: code });
                    }
                    if (result) {
                        pendingCode.push({ type: 'result', content: result });
                    }

                    // If this turn is ONLY code/result (no response text), skip to next turn
                    if (!response && !thinking) {
                        return;
                    }
                }

                if (thinking && !response) {
                    if (CONFIG.INCLUDE_THINKING) {
                        let thinkingText = extractTextFromTurn(turn);
                        if (thinkingText) {
                            pendingThinking.push(thinkingText);
                        }
                    }
                } else if (CONFIG.INCLUDE_MODEL) {
                    let text = extractTextFromTurn(turn);

                    mdContent += `### **MODEL**\n\n`;

                    if (CONFIG.INCLUDE_THINKING && pendingThinking.length > 0) {
                        const thinkingContent = pendingThinking.join('\n\n').trim();
                        const cleanedContent = thinkingContent
                            .replace(/(\n\s*)+$/g, '')
                            .replace(/\n{3,}/g, '\n\n');
                        const quoted = cleanedContent.replace(/\n/g, '\n> ');

                        if (CONFIG.COLLAPSIBLE_THINKING) {
                            mdContent += `<details>\n<summary><strong>Thinking</strong></summary>\n\n> ${quoted}\n\n</details>\n\n`;
                        } else {
                            mdContent += `> **Thinking:**\n>\n> ${quoted}\n\n`;
                        }
                        pendingThinking = [];
                    }

                    // Flush any pending code execution blocks before the response text
                    if (CONFIG.INCLUDE_CODE_EXECUTION && pendingCode.length > 0) {
                        mdContent += formatCodeExecutionBlocks(pendingCode);
                        pendingCode = [];
                    }

                    if (text) {
                        mdContent += `${text}\n\n`;
                    }

                    mdContent += `---\n\n`;
                } else {
                    pendingThinking = [];
                    pendingCode = [];
                }
            }
        });

        // Flush any trailing pending code blocks (e.g., if conversation ends with code execution)
        if (CONFIG.INCLUDE_CODE_EXECUTION && pendingCode.length > 0 && CONFIG.INCLUDE_MODEL) {
            mdContent += `### **MODEL**\n\n`;
            mdContent += formatCodeExecutionBlocks(pendingCode);
            mdContent += `---\n\n`;
        }

        return mdContent;
    }

    /**
     * Formats buffered code execution blocks into markdown.
     */
    function formatCodeExecutionBlocks(codeBlocks) {
        let output = '';

        for (const block of codeBlocks) {
            if (block.type === 'code') {
                const codeContent = `\`\`\`python\n${block.content}\n\`\`\``;
                if (CONFIG.COLLAPSIBLE_CODE_EXECUTION) {
                    output += `<details>\n<summary><strong>Executable Code</strong></summary>\n\n${codeContent}\n\n</details>\n\n`;
                } else {
                    output += `**Executable Code:**\n\n${codeContent}\n\n`;
                }
            } else if (block.type === 'result') {
                const resultContent = `\`\`\`\n${block.content}\n\`\`\``;
                if (CONFIG.COLLAPSIBLE_CODE_RESULT) {
                    output += `<details>\n<summary><strong>Code Execution Result</strong></summary>\n\n${resultContent}\n\n</details>\n\n`;
                } else {
                    output += `**Code Execution Result:**\n\n${resultContent}\n\n`;
                }
            }
        }

        return output;
    }

    /**
     * Generates markdown from DOM data (collected Map).
     * Uses buffering approach to merge thinking with subsequent response (like XHR).
     */
    function generateMarkdownFromDOM(title) {
        const finalTurnsInDom = document.querySelectorAll('ms-chat-turn');
        let sortedData = [];

        finalTurnsInDom.forEach(turnNode => {
            if (collectedDOMData.has(turnNode)) {
                sortedData.push(collectedDOMData.get(turnNode));
            }
        });

        log(`Generating markdown from ${sortedData.length} DOM records`);

        if (sortedData.length === 0) {
            return null;
        }

        let mdContent = `# ${title}\n\n`;
        let pendingThinking = [];
        let pendingCode = [];

        sortedData.forEach(item => {
            if (item.type === 'user') {
                if (CONFIG.INCLUDE_USER && item.userText) {
                    mdContent += `### **USER**\n\n${item.userText}\n\n---\n\n`;
                }
                pendingThinking = [];
                pendingCode = [];
            } else if (item.type === 'model_thought') {
                // Thinking-only turn, buffer it for the next response
                if (CONFIG.INCLUDE_THINKING && item.thoughtText) {
                    pendingThinking.push(item.thoughtText);
                }
            } else if (item.type === 'model_code' || item.type === 'model_code_result') {
                // Code execution turn, buffer for next response
                if (CONFIG.INCLUDE_CODE_EXECUTION) {
                    if (item.codeText) {
                        pendingCode.push({ type: 'code', content: item.codeText });
                    }
                    if (item.codeResultText) {
                        pendingCode.push({ type: 'result', content: item.codeResultText });
                    }
                }
            } else if (item.type === 'model_reply' || item.type === 'model_thought_reply') {
                // Response turn (may or may not have inline thinking)
                if (CONFIG.INCLUDE_MODEL) {
                    mdContent += `### **MODEL**\n\n`;

                    // First add any buffered thinking from previous model_thought turns
                    if (CONFIG.INCLUDE_THINKING && pendingThinking.length > 0) {
                        const thinkingContent = pendingThinking.join('\n\n').trim();
                        const cleanedContent = thinkingContent
                            .replace(/(\n\s*)+$/g, '')
                            .replace(/\n{3,}/g, '\n\n');
                        const quoted = cleanedContent.replace(/\n/g, '\n> ');

                        if (CONFIG.COLLAPSIBLE_THINKING) {
                            mdContent += `<details>\n<summary><strong>Thinking</strong></summary>\n\n> ${quoted}\n\n</details>\n\n`;
                        } else {
                            mdContent += `> **Thinking:**\n>\n> ${quoted}\n\n`;
                        }
                        pendingThinking = [];
                    }

                    // Then add inline thinking if this turn has it (model_thought_reply)
                    if (CONFIG.INCLUDE_THINKING && item.thoughtText && item.type === 'model_thought_reply') {
                        const cleanedContent = item.thoughtText
                            .replace(/(\n\s*)+$/g, '')
                            .replace(/\n{3,}/g, '\n\n');
                        const quoted = cleanedContent.replace(/\n/g, '\n> ');

                        if (CONFIG.COLLAPSIBLE_THINKING) {
                            mdContent += `<details>\n<summary><strong>Thinking</strong></summary>\n\n> ${quoted}\n\n</details>\n\n`;
                        } else {
                            mdContent += `> **Thinking:**\n>\n> ${quoted}\n\n`;
                        }
                    }

                    // Flush any pending code execution blocks
                    if (CONFIG.INCLUDE_CODE_EXECUTION && pendingCode.length > 0) {
                        mdContent += formatCodeExecutionBlocks(pendingCode);
                        pendingCode = [];
                    }

                    if (item.responseText) {
                        mdContent += `${item.responseText}\n\n`;
                    }

                    mdContent += `---\n\n`;
                } else {
                    pendingThinking = [];
                    pendingCode = [];
                }
            }
        });

        // Flush any trailing pending code blocks
        if (CONFIG.INCLUDE_CODE_EXECUTION && pendingCode.length > 0 && CONFIG.INCLUDE_MODEL) {
            mdContent += `### **MODEL**\n\n`;
            mdContent += formatCodeExecutionBlocks(pendingCode);
            mdContent += `---\n\n`;
        }

        return mdContent;
    }

    //================================================================================
    // DOWNLOAD ORCHESTRATION
    //================================================================================

    /**
     * Triggers file download with given content and filename.
     */
    function triggerDownload(content, filename) {
        const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    /**
     * Process and download using XHR method (instant).
     */
    function processAndDownloadXHR() {
        if (!capturedChatData) {
            log('No XHR history available; using DOM extraction.', 'info');
            return processAndDownloadDOM();
        }

        try {
            const root = capturedChatData[0];

            let title = `AI_Studio_Export_${new Date().toISOString().slice(0,10)}`;
            if (Array.isArray(root[4]) && typeof root[4][0] === 'string') title = root[4][0];

            const safeFilename = title.replace(/[<>:"/\\|?*]/g, '_').trim().substring(0, 100) + ".md";

            const historyArray = findHistoryRecursive(root);

            if (!historyArray) {
                log("Recursive search failed.", 'warn');
                throw new Error("Could not locate chat history in XHR response.");
            }

            const mdContent = generateMarkdownFromXHR(historyArray, title);

            triggerDownload(mdContent, safeFilename);
            updateButtonState('SUCCESS');

        } catch (e) {
            log(`XHR parsing failed: ${e.message}; using DOM extraction.`, 'warn');
            return processAndDownloadDOM();
        }
    }

    /**
     * Process and download using DOM method (scroll-based).
     */
    async function processAndDownloadDOM() {
        abortController = new AbortController();
        updateButtonState('WORKING');

        const originalMode = detectCurrentMode();
        let modeWasToggled = false;

        try {
            // Switch to Raw Mode if needed
            if (originalMode !== 'raw') {
                log("Switching to Raw Mode for extraction...");
                modeWasToggled = await toggleRawMode();
                if (!modeWasToggled) {
                    log("Failed to switch to Raw Mode, continuing anyway...", 'warn');
                }
            } else {
                log("Already in Raw Mode, no toggle needed.");
            }

            if (abortController.signal.aborted) throw new Error("Aborted");

            // Scroll and capture
            const scrollSuccess = await autoScrollAndCapture();

            if (abortController.signal.aborted) {
                log('Extraction aborted by user. Discarding data.', 'warn');
                throw new Error("Aborted");
            }

            if (!scrollSuccess) {
                throw new Error("Scroll extraction failed.");
            }

            // Generate markdown
            let title = `AI_Studio_Export_${new Date().toISOString().slice(0,10)}`;

            // Try to get title from page toolbar
            const titleElement = document.querySelector(PAGE_TITLE_SELECTOR);
            if (titleElement && titleElement.textContent.trim()) {
                title = titleElement.textContent.trim();
            }

            const safeFilename = title.replace(/[<>:"/\\|?*]/g, '_').trim().substring(0, 100) + ".md";

            const mdContent = generateMarkdownFromDOM(title);

            if (!mdContent) {
                throw new Error("No content extracted from DOM.");
            }

            triggerDownload(mdContent, safeFilename);
            updateButtonState('SUCCESS');

        } catch (error) {
            if (error.message !== "Aborted") {
                log(`DOM extraction error: ${error.message}`, 'error');
                updateButtonState('ERROR');
            } else {
                updateButtonState('IDLE');
            }
        } finally {
            // Restore original mode
            if (modeWasToggled) {
                log("Restoring original mode...");
                await toggleRawMode();
            }
            isScrolling = false;
            hideTooltip();
        }
    }

    /**
     * Main download handler - branches by extraction mode.
     */
    function processAndDownload() {
        if (CONFIG.EXTRACTION_MODE === 'xhr') {
            processAndDownloadXHR();
        } else {
            processAndDownloadDOM();
        }
    }

    /**
     * Abort DOM extraction if in progress.
     */
    function abortDOMExtraction() {
        if (abortController) {
            abortController.abort();
        }
        isScrolling = false;
        log('Extraction aborted by user.', 'warn');
        updateButtonState('IDLE');
    }

    //================================================================================
    // STYLES & CONSTANTS
    //================================================================================
    const Z_INDEX = 2147483647;

    const PANEL_STYLES = `
        :host {
            all: initial;
        }

        * {
            box-sizing: border-box;
        }

        .settings-panel {
            position: fixed;
            background: #2d2e30;
            border: 1px solid #5f6368;
            border-radius: 8px;
            padding: 12px 16px;
            padding-top: 28px;
            font-family: 'Google Sans', Roboto, sans-serif;
            font-size: 13px;
            color: #e8eaed;
            box-shadow: 0 8px 16px rgba(0,0,0,0.3);
            min-width: 220px;
            user-select: none;
            pointer-events: auto;
        }

        .settings-panel .close-button {
            position: absolute;
            top: 6px;
            right: 6px;
            width: 20px;
            height: 20px;
            border: none;
            background: transparent;
            color: #9aa0a6;
            font-size: 16px;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            border-radius: 4px;
            padding: 0;
            line-height: 1;
        }

        .settings-panel .close-button:hover {
            background: #5f6368;
            color: #e8eaed;
        }

        .settings-panel label {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 6px 0;
            cursor: pointer;
            user-select: none;
        }

        .settings-panel label:hover {
            color: #8ab4f8;
        }

        .settings-panel input[type="checkbox"] {
            width: 16px;
            height: 16px;
            cursor: pointer;
            accent-color: #8ab4f8;
        }

        .settings-panel .section-title {
            font-size: 11px;
            color: #9aa0a6;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            margin-bottom: 8px;
            padding-bottom: 4px;
            border-bottom: 1px solid #5f6368;
        }

        .settings-panel .sub-option {
            padding-left: 26px;
            font-size: 12px;
            color: #bdc1c6;
        }

        .settings-panel .separator {
            height: 1px;
            background: #5f6368;
            margin: 12px 0;
        }

        .settings-panel .toggle-container {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 12px;
            padding: 8px 0 4px 0;
        }

        .settings-panel .toggle-label {
            font-size: 12px;
            color: #9aa0a6;
            font-weight: 500;
            transition: color 0.2s ease;
            cursor: pointer;
        }

        .settings-panel .toggle-label.active {
            color: #8ab4f8;
            font-weight: 600;
        }

        .settings-panel .toggle-switch {
            position: relative;
            width: 44px;
            height: 22px;
            background: #5f6368;
            border-radius: 11px;
            cursor: pointer;
            transition: background 0.2s ease;
        }

        .settings-panel .toggle-switch::after {
            content: '';
            position: absolute;
            top: 3px;
            left: 3px;
            width: 16px;
            height: 16px;
            background: #e8eaed;
            border-radius: 50%;
            transition: transform 0.2s ease;
        }

        .settings-panel .toggle-switch.dom::after {
            transform: translateX(22px);
        }

        .settings-panel .toggle-switch:hover {
            background: #6f7378;
        }

        .settings-panel .support-link {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            margin-top: 12px;
            padding: 8px 12px;
            background: transparent;
            border: 1px solid #5f6368;
            border-radius: 6px;
            color: #9aa0a6;
            font-size: 12px;
            font-weight: 500;
            text-decoration: none;
            cursor: pointer;
            transition: all 0.2s ease;
        }

        .settings-panel .support-link:hover {
            background: #3c4043;
            border-color: #8ab4f8;
            color: #8ab4f8;
        }
    `;

    GM_addStyle(`
        /* Custom tooltip - Material Design style */
        #aistudio-export-tooltip {
            position: fixed;
            background: #303134;
            border: 1px solid #5f6368;
            border-radius: 4px;
            padding: 6px 10px;
            font-family: 'Google Sans', Roboto, sans-serif;
            font-size: 11px;
            font-weight: 500;
            color: #e8eaed;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
            z-index: ${Z_INDEX};
            pointer-events: none;
            opacity: 0;
            visibility: hidden;
            transition: opacity 0.1s ease, visibility 0.1s ease;
            white-space: pre-line;
            text-align: center;
            line-height: 1.4;
            max-width: 250px;
        }

        #aistudio-export-tooltip.visible {
            opacity: 1;
            visibility: visible;
        }

        /* Tooltip arrow positioning */
        #aistudio-export-tooltip::before,
        #aistudio-export-tooltip::after {
            content: '';
            position: absolute;
            left: var(--tooltip-arrow-left, 50%);
            transform: translateX(-50%);
            width: 0;
            height: 0;
        }

        /* Tooltip ABOVE button -> arrow points DOWN */
        #aistudio-export-tooltip.pos-top::before {
            bottom: -6px;
            border-left: 6px solid transparent;
            border-right: 6px solid transparent;
            border-top: 6px solid #5f6368;
        }
        #aistudio-export-tooltip.pos-top::after {
            bottom: -5px;
            border-left: 5px solid transparent;
            border-right: 5px solid transparent;
            border-top: 5px solid #303134;
        }

        /* Tooltip BELOW button -> arrow points UP */
        #aistudio-export-tooltip.pos-bottom::before {
            top: -6px;
            border-left: 6px solid transparent;
            border-right: 6px solid transparent;
            border-bottom: 6px solid #5f6368;
        }
        #aistudio-export-tooltip.pos-bottom::after {
            top: -5px;
            border-left: 5px solid transparent;
            border-right: 5px solid transparent;
            border-bottom: 5px solid #303134;
        }

        #aistudio-export-hint {
            position: fixed;
            background: #1a73e8;
            color: #fff;
            padding: 12px 16px;
            border-radius: 8px;
            font-family: 'Google Sans', Roboto, sans-serif;
            font-size: 13px;
            z-index: ${Z_INDEX - 1};
            box-shadow: 0 4px 16px rgba(0,0,0,0.3);
            line-height: 1.5;
            max-width: 280px;
            animation: hintSlideIn 0.3s ease-out;
        }

        @keyframes hintSlideIn {
            from {
                opacity: 0;
                transform: translateY(-10px);
            }
            to {
                opacity: 1;
                transform: translateY(0);
            }
        }

        #aistudio-export-hint::before {
            content: '';
            position: absolute;
            top: -8px;
            right: 16px;
            border-left: 8px solid transparent;
            border-right: 8px solid transparent;
            border-bottom: 8px solid #1a73e8;
        }

        #aistudio-export-hint .hint-title {
            font-weight: 600;
            margin-bottom: 6px;
            display: flex;
            align-items: center;
            gap: 6px;
        }

        #aistudio-export-hint .hint-text {
            margin-bottom: 12px;
            opacity: 0.95;
        }

        #aistudio-export-hint .hint-footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
        }

        #aistudio-export-hint .hint-checkbox-label {
            display: flex;
            align-items: center;
            gap: 6px;
            font-size: 11px;
            opacity: 0.85;
            cursor: pointer;
            user-select: none;
        }

        #aistudio-export-hint .hint-checkbox-label input {
            cursor: pointer;
            accent-color: #fff;
            width: 14px;
            height: 14px;
        }

        #aistudio-export-hint .hint-close {
            background: rgba(255,255,255,0.2);
            border: none;
            color: #fff;
            padding: 6px 14px;
            border-radius: 4px;
            font-size: 12px;
            font-weight: 500;
            cursor: pointer;
            transition: background 0.2s;
        }

        #aistudio-export-hint .hint-close:hover {
            background: rgba(255,255,255,0.3);
        }
    `);

    //================================================================================
    // TOOLTIP
    //================================================================================
    function getTooltipElement() {
        if (tooltipElement && document.body.contains(tooltipElement)) {
            return tooltipElement;
        }
        tooltipElement = document.createElement('div');
        tooltipElement.id = 'aistudio-export-tooltip';
        document.body.appendChild(tooltipElement);
        return tooltipElement;
    }

    function positionAndShowTooltip(targetElement, message) {
        const tooltip = getTooltipElement();
        tooltip.textContent = message;
        currentTooltipTarget = targetElement;

        tooltip.classList.remove('pos-top', 'pos-bottom', 'visible');

        const btnRect = targetElement.getBoundingClientRect();
        const btnCenterX = btnRect.left + btnRect.width / 2;

        // Reset display to measure dimensions
        tooltip.style.display = 'block';
        tooltip.style.visibility = 'hidden';

        const tooltipWidth = tooltip.offsetWidth;
        const tooltipHeight = tooltip.offsetHeight;

        const MARGIN = 8;
        const GAP = 12;

        // Calculate horizontal position (centered on button)
        let left = btnCenterX - (tooltipWidth / 2);
        left = Math.max(MARGIN, Math.min(window.innerWidth - tooltipWidth - MARGIN, left));

        // Calculate vertical position (prefer above)
        const topCandidate = btnRect.top - tooltipHeight - GAP;
        const bottomCandidate = btnRect.bottom + GAP;

        let top;
        let placement;

        if (topCandidate >= MARGIN) {
            top = topCandidate;
            placement = 'pos-top';
        } else {
            top = bottomCandidate;
            placement = 'pos-bottom';
        }

        tooltip.classList.add(placement);

        // Arrow positioning
        const arrowX = btnCenterX - left;
        const arrowClamped = Math.max(10, Math.min(tooltipWidth - 10, arrowX));
        tooltip.style.setProperty('--tooltip-arrow-left', `${arrowClamped}px`);

        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${top}px`;

        tooltip.style.visibility = '';
        tooltip.offsetHeight; // Force reflow
        tooltip.classList.add('visible');
    }

    function showTooltip(targetElement, customText = null) {
        if (currentTooltipTarget && currentTooltipTarget !== targetElement) {
            hideTooltip();
        }

        const message = customText || 'Left-click: Export to Markdown\nRight-click: Export settings';
        positionAndShowTooltip(targetElement, message);
    }

    function hideTooltip(owner = null) {
        if (owner && currentTooltipTarget && owner !== currentTooltipTarget) return;

        if (tooltipElement) {
            tooltipElement.classList.remove('visible');
        }
        currentTooltipTarget = null;
    }

    //================================================================================
    // SETTINGS PANEL (Shadow DOM Isolated)
    //================================================================================
    const SettingsPanel = {
        shadowHost: null,
        shadowRoot: null,
        panel: null,
        isOpen: false,
        checkboxRefs: {},
        toggleSwitch: null,
        toggleLabelXHR: null,
        toggleLabelDOM: null,
        closeHandler: null,
        escapeHandler: null,

        init() {
            if (this.shadowHost) return;

            this.shadowHost = document.createElement('div');
            this.shadowHost.id = 'aistudio-export-settings-host';
            Object.assign(this.shadowHost.style, {
                position: 'fixed',
                top: '0',
                left: '0',
                width: '0',
                height: '0',
                overflow: 'visible',
                zIndex: Z_INDEX.toString(),
                pointerEvents: 'none'
            });

            this.shadowRoot = this.shadowHost.attachShadow({ mode: 'closed' });

            const style = document.createElement('style');
            style.textContent = PANEL_STYLES;
            this.shadowRoot.appendChild(style);

            this.panel = document.createElement('div');
            this.panel.className = 'settings-panel';
            this.panel.style.display = 'none';

            // Close button
            const closeButton = document.createElement('button');
            closeButton.className = 'close-button';
            closeButton.textContent = '✕';
            closeButton.addEventListener('click', (e) => {
                e.stopPropagation();
                this.hide();
            });
            this.panel.appendChild(closeButton);

            // Export Options Title
            const title = document.createElement('div');
            title.className = 'section-title';
            title.textContent = 'Export Options';
            this.panel.appendChild(title);

            const createCheckbox = (id, label, configKey, isSubOption = false) => {
                const wrapper = document.createElement('label');
                if (isSubOption) wrapper.classList.add('sub-option');

                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.id = id;
                checkbox.checked = CONFIG[configKey];

                checkbox.addEventListener('change', (e) => {
                    e.stopPropagation();
                    CONFIG[configKey] = checkbox.checked;
                    saveSettings();
                    this.updateCheckboxStates();
                });

                const text = document.createTextNode(label);
                wrapper.appendChild(checkbox);
                wrapper.appendChild(text);

                return { wrapper, checkbox };
            };

            const userCheck = createCheckbox('exp-user', 'Include User Messages', 'INCLUDE_USER');
            const modelCheck = createCheckbox('exp-model', 'Include Model Responses', 'INCLUDE_MODEL');
            const thinkingCheck = createCheckbox('exp-thinking', 'Include Thinking', 'INCLUDE_THINKING', true);
            const collapsibleCheck = createCheckbox('exp-collapsible', 'Collapsible Thinking', 'COLLAPSIBLE_THINKING', true);
            const codeExecCheck = createCheckbox('exp-code-exec', 'Include Code Execution', 'INCLUDE_CODE_EXECUTION');
            const collapsibleCodeCheck = createCheckbox('exp-collapsible-code', 'Collapsible Code', 'COLLAPSIBLE_CODE_EXECUTION', true);
            const collapsibleResultCheck = createCheckbox('exp-collapsible-result', 'Collapsible Result', 'COLLAPSIBLE_CODE_RESULT', true);

            this.checkboxRefs = {
                userCheck,
                modelCheck,
                thinkingCheck,
                collapsibleCheck,
                codeExecCheck,
                collapsibleCodeCheck,
                collapsibleResultCheck
            };

            this.panel.appendChild(userCheck.wrapper);
            this.panel.appendChild(modelCheck.wrapper);
            this.panel.appendChild(thinkingCheck.wrapper);
            this.panel.appendChild(collapsibleCheck.wrapper);
            this.panel.appendChild(codeExecCheck.wrapper);
            this.panel.appendChild(collapsibleCodeCheck.wrapper);
            this.panel.appendChild(collapsibleResultCheck.wrapper);

            // Separator
            const separator = document.createElement('div');
            separator.className = 'separator';
            this.panel.appendChild(separator);

            // Extraction Method Title
            const methodTitle = document.createElement('div');
            methodTitle.className = 'section-title';
            methodTitle.textContent = 'Extraction Method';
            this.panel.appendChild(methodTitle);

            // Toggle Container
            const toggleContainer = document.createElement('div');
            toggleContainer.className = 'toggle-container';

            // XHR Label
            this.toggleLabelXHR = document.createElement('span');
            this.toggleLabelXHR.className = 'toggle-label';
            this.toggleLabelXHR.textContent = 'XHR';
            this.toggleLabelXHR.addEventListener('click', () => this.setExtractionMode('xhr'));

            // Toggle Switch
            this.toggleSwitch = document.createElement('div');
            this.toggleSwitch.className = 'toggle-switch';
            this.toggleSwitch.addEventListener('click', () => {
                const newMode = CONFIG.EXTRACTION_MODE === 'xhr' ? 'dom' : 'xhr';
                this.setExtractionMode(newMode);
            });

            // DOM Label
            this.toggleLabelDOM = document.createElement('span');
            this.toggleLabelDOM.className = 'toggle-label';
            this.toggleLabelDOM.textContent = 'DOM';
            this.toggleLabelDOM.addEventListener('click', () => this.setExtractionMode('dom'));

            toggleContainer.appendChild(this.toggleLabelXHR);
            toggleContainer.appendChild(this.toggleSwitch);
            toggleContainer.appendChild(this.toggleLabelDOM);

            this.panel.appendChild(toggleContainer);

            // Support link
            const supportLink = document.createElement('a');
            supportLink.className = 'support-link';
            supportLink.href = 'https://ko-fi.com/piknockyou';
            supportLink.target = '_blank';
            supportLink.rel = 'noopener noreferrer';
            supportLink.title = 'Support this script on Ko-Fi';
            supportLink.textContent = '☕ Support';
            supportLink.addEventListener('click', (e) => {
                e.stopPropagation();
            });
            this.panel.appendChild(supportLink);

            // Toggle tooltip on hover
            let toggleTooltipTimeout = null;
            let toggleTooltipElement = null;

            const showToggleTooltip = () => {
                toggleTooltipTimeout = setTimeout(() => {
                    toggleTooltipElement = document.createElement('div');
                    toggleTooltipElement.style.cssText = `
                        position: fixed;
                        background: #3c4043;
                        color: #e8eaed;
                        padding: 8px 12px;
                        border-radius: 4px;
                        font-family: 'Google Sans', Roboto, sans-serif;
                        font-size: 11px;
                        z-index: ${Z_INDEX + 1};
                        pointer-events: none;
                        white-space: pre;
                        width: max-content;
                        max-width: calc(100vw - 24px);
                        box-shadow: 0 2px 8px rgba(0,0,0,0.3);
                        line-height: 1.4;
                    `;
                    toggleTooltipElement.textContent = 'XHR: Instant capture via network (recommended)\nDOM: Scrolls through UI to extract (fallback)';

                    this.shadowRoot.appendChild(toggleTooltipElement);

                    const rect = toggleContainer.getBoundingClientRect();
                    const tooltipRect = toggleTooltipElement.getBoundingClientRect();

                    // Horizontal centering
                    let left = rect.left + (rect.width / 2) - (tooltipRect.width / 2);
                    if (left < 8) left = 8;
                    if (left + tooltipRect.width > window.innerWidth - 8) {
                        left = window.innerWidth - tooltipRect.width - 8;
                    }

                    // Prefer above if there's room, otherwise below
                    let top;
                    const spaceAbove = rect.top - 8;
                    const spaceBelow = window.innerHeight - rect.bottom - 8;

                    if (spaceAbove >= tooltipRect.height + 8) {
                        // Position above
                        top = rect.top - tooltipRect.height - 8;
                    } else if (spaceBelow >= tooltipRect.height + 16) {
                        // Position below with cursor offset
                        top = rect.bottom + 16;
                    } else {
                        // Default to above even if tight
                        top = rect.top - tooltipRect.height - 8;
                    }

                    toggleTooltipElement.style.left = `${left}px`;
                    toggleTooltipElement.style.top = `${top}px`;
                }, 1000);
            };

            const hideToggleTooltip = () => {
                if (toggleTooltipTimeout) {
                    clearTimeout(toggleTooltipTimeout);
                    toggleTooltipTimeout = null;
                }
                if (toggleTooltipElement) {
                    toggleTooltipElement.remove();
                    toggleTooltipElement = null;
                }
            };

            toggleContainer.addEventListener('mouseenter', showToggleTooltip);
            toggleContainer.addEventListener('mouseleave', hideToggleTooltip);

            this.shadowRoot.appendChild(this.panel);
            document.body.appendChild(this.shadowHost);

            // Block events from propagating through the panel (bubble phase, not capture)
            // This prevents outside-click detection from closing the panel when clicking inside
            this.panel.addEventListener('mousedown', (e) => e.stopPropagation());
            this.panel.addEventListener('mouseup', (e) => e.stopPropagation());
            this.panel.addEventListener('click', (e) => e.stopPropagation());
            this.panel.addEventListener('pointerdown', (e) => e.stopPropagation());
            this.panel.addEventListener('pointerup', (e) => e.stopPropagation());

            this.updateCheckboxStates();
            this.updateToggleState();
        },

        setExtractionMode(mode) {
            CONFIG.EXTRACTION_MODE = mode;
            saveSettings();
            this.updateToggleState();
            log(`Extraction mode set to: ${mode.toUpperCase()}`, 'info');
        },

        updateToggleState() {
            if (!this.toggleSwitch || !this.toggleLabelXHR || !this.toggleLabelDOM) return;

            if (CONFIG.EXTRACTION_MODE === 'xhr') {
                this.toggleSwitch.classList.remove('dom');
                this.toggleLabelXHR.classList.add('active');
                this.toggleLabelDOM.classList.remove('active');
            } else {
                this.toggleSwitch.classList.add('dom');
                this.toggleLabelXHR.classList.remove('active');
                this.toggleLabelDOM.classList.add('active');
            }
        },

        updateCheckboxStates() {
            const { thinkingCheck, collapsibleCheck, codeExecCheck, collapsibleCodeCheck, collapsibleResultCheck } = this.checkboxRefs;
            if (!thinkingCheck || !collapsibleCheck) return;

            // Thinking hierarchy
            thinkingCheck.checkbox.disabled = !CONFIG.INCLUDE_MODEL;
            thinkingCheck.wrapper.style.opacity = CONFIG.INCLUDE_MODEL ? '1' : '0.5';
            if (!CONFIG.INCLUDE_MODEL) {
                CONFIG.INCLUDE_THINKING = false;
                thinkingCheck.checkbox.checked = false;
                saveSettings();
            }

            collapsibleCheck.checkbox.disabled = !CONFIG.INCLUDE_THINKING;
            collapsibleCheck.wrapper.style.opacity = CONFIG.INCLUDE_THINKING ? '1' : '0.5';

            // Code execution hierarchy
            if (codeExecCheck) {
                codeExecCheck.checkbox.disabled = !CONFIG.INCLUDE_MODEL;
                codeExecCheck.wrapper.style.opacity = CONFIG.INCLUDE_MODEL ? '1' : '0.5';
                if (!CONFIG.INCLUDE_MODEL) {
                    CONFIG.INCLUDE_CODE_EXECUTION = false;
                    codeExecCheck.checkbox.checked = false;
                    saveSettings();
                }
            }

            if (collapsibleCodeCheck) {
                collapsibleCodeCheck.checkbox.disabled = !CONFIG.INCLUDE_CODE_EXECUTION;
                collapsibleCodeCheck.wrapper.style.opacity = CONFIG.INCLUDE_CODE_EXECUTION ? '1' : '0.5';
                if (!CONFIG.INCLUDE_CODE_EXECUTION) {
                    CONFIG.COLLAPSIBLE_CODE_EXECUTION = true; // Reset to default when parent disabled
                    collapsibleCodeCheck.checkbox.checked = true;
                }
            }

            if (collapsibleResultCheck) {
                collapsibleResultCheck.checkbox.disabled = !CONFIG.INCLUDE_CODE_EXECUTION;
                collapsibleResultCheck.wrapper.style.opacity = CONFIG.INCLUDE_CODE_EXECUTION ? '1' : '0.5';
                if (!CONFIG.INCLUDE_CODE_EXECUTION) {
                    CONFIG.COLLAPSIBLE_CODE_RESULT = true; // Reset to default when parent disabled
                    collapsibleResultCheck.checkbox.checked = true;
                }
            }
        },

        show(anchorElement) {
            if (!this.shadowHost) this.init();

            if (!document.body.contains(this.shadowHost)) {
                document.body.appendChild(this.shadowHost);
            }

            // Sync states
            this.checkboxRefs.userCheck.checkbox.checked = CONFIG.INCLUDE_USER;
            this.checkboxRefs.modelCheck.checkbox.checked = CONFIG.INCLUDE_MODEL;
            this.checkboxRefs.thinkingCheck.checkbox.checked = CONFIG.INCLUDE_THINKING;
            this.checkboxRefs.collapsibleCheck.checkbox.checked = CONFIG.COLLAPSIBLE_THINKING;
            this.checkboxRefs.codeExecCheck.checkbox.checked = CONFIG.INCLUDE_CODE_EXECUTION;
            this.checkboxRefs.collapsibleCodeCheck.checkbox.checked = CONFIG.COLLAPSIBLE_CODE_EXECUTION;
            this.checkboxRefs.collapsibleResultCheck.checkbox.checked = CONFIG.COLLAPSIBLE_CODE_RESULT;
            this.updateCheckboxStates();
            this.updateToggleState();

            const rect = anchorElement.getBoundingClientRect();
            this.panel.style.top = `${rect.bottom + 4}px`;
            this.panel.style.right = `${window.innerWidth - rect.right}px`;
            this.panel.style.left = 'auto';

            this.panel.style.display = 'block';
            this.isOpen = true;

            if (this.closeHandler) {
                document.removeEventListener('mousedown', this.closeHandler, true);
            }

            this.closeHandler = (e) => {
                if (!this.isOpen) return;

                const path = e.composedPath();
                if (path.includes(this.shadowHost)) return;

                if (e.target === downloadButton || downloadButton.contains(e.target)) return;

                this.hide();
            };

            this.escapeHandler = (e) => {
                if (e.key === 'Escape' && this.isOpen) {
                    this.hide();
                }
            };

            setTimeout(() => {
                document.addEventListener('mousedown', this.closeHandler, true);
                document.addEventListener('keydown', this.escapeHandler, true);
            }, 100);
        },

        hide() {
            if (this.panel) {
                this.panel.style.display = 'none';
            }
            this.isOpen = false;

            if (this.closeHandler) {
                document.removeEventListener('mousedown', this.closeHandler, true);
                this.closeHandler = null;
            }

            if (this.escapeHandler) {
                document.removeEventListener('keydown', this.escapeHandler, true);
                this.escapeHandler = null;
            }
        },

        toggle(anchorElement) {
            if (this.isOpen) {
                this.hide();
            } else {
                this.show(anchorElement);
            }
        }
    };

    function toggleSettingsPanel(event) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        hideTooltip();

        SettingsPanel.toggle(downloadButton);
    }

    //================================================================================
    // UI INTEGRATION
    //================================================================================
    function updateButtonState(state) {
        if (!downloadButton || !downloadIcon) return;

        downloadIcon.style.color = '#34a853'; // Default green
        downloadButton.style.opacity = '1';
        downloadButton.style.cursor = 'pointer';
        downloadButton.disabled = false;

        switch (state) {
            case 'WORKING':
                downloadIcon.textContent = 'cancel';
                downloadIcon.style.color = '#ea4335'; // Red for cancel/abort
                break;

            case 'SUCCESS':
                downloadIcon.textContent = 'check_circle';
                setTimeout(() => updateButtonState('IDLE'), 3000);
                break;

            case 'ERROR':
                downloadIcon.textContent = 'error';
                downloadIcon.style.color = '#ea4335';
                alert('No chat data available yet.\n\nStart or continue a conversation first.');
                setTimeout(() => updateButtonState('IDLE'), 3000);
                break;

            default: // IDLE
                downloadIcon.textContent = 'download';
                break;
        }
    }

    const TOOLBAR_RIGHT_SELECTOR = 'ms-playground-toolbar .toolbar-right, ms-toolbar .toolbar-right';
    const PAGE_TITLE_SELECTOR = 'ms-playground-toolbar .page-title h1.mode-title, ms-toolbar .page-title h1.mode-title';

    function createUI() {
        const toolbarRight = document.querySelector(TOOLBAR_RIGHT_SELECTOR);
        if (!toolbarRight || document.getElementById('aistudio-xhr-export-btn')) return;

        log('Injecting toolbar button.', 'info');

        const buttonContainer = document.createElement('div');
        buttonContainer.style.cssText = 'display: flex; align-items: center; margin: 0 4px; position: relative;';

        downloadButton = document.createElement('button');
        downloadButton.id = 'aistudio-xhr-export-btn';
        downloadButton.setAttribute('ms-button', '');
        downloadButton.setAttribute('variant', 'icon-borderless');
        downloadButton.className = 'mat-mdc-tooltip-trigger ms-button-borderless ms-button-icon';
        downloadButton.style.cursor = 'pointer';

        downloadIcon = document.createElement('span');
        downloadIcon.className = 'material-symbols-outlined notranslate ms-button-icon-symbol';
        downloadIcon.textContent = 'download';

        downloadButton.appendChild(downloadIcon);
        buttonContainer.appendChild(downloadButton);

        // The more_vert button is now wrapped in .overflow-menu-wrapper, so insert before that wrapper
        const overflowWrapper = toolbarRight.querySelector('.overflow-menu-wrapper');
        if (overflowWrapper) {
            toolbarRight.insertBefore(buttonContainer, overflowWrapper);
        } else {
            toolbarRight.appendChild(buttonContainer);
        }

        // Left-click: Export or Abort
        downloadButton.addEventListener('click', (e) => {
            if (e.button === 0) {
                hideTooltip();

                // If DOM extraction is in progress, abort it
                if (isScrolling) {
                    abortDOMExtraction();
                } else {
                    processAndDownload();
                }
            }
        });

        // Right-click: Settings
        downloadButton.addEventListener('contextmenu', toggleSettingsPanel);

        // Tooltip on hover
        downloadButton.addEventListener('mouseenter', () => {
            if (isScrolling) {
                showTooltip(downloadButton, `Extracting conversation...\nFound: ${collectedDOMData.size} messages\nClick to abort`);
            } else {
                showTooltip(downloadButton);
            }
        });
        downloadButton.addEventListener('mouseleave', () => {
            hideTooltip(downloadButton);
        });

        updateButtonState('IDLE');

        // Show hint on first load if not dismissed
        if (!CONFIG.HINT_DISMISSED) {
            setTimeout(() => showExportHint(), 800);
        }
    }

    /**
     * Shows a hint banner pointing to the export button explaining RMB functionality.
     * Uses programmatic element creation to comply with Trusted Types CSP.
     */
    function showExportHint() {
        if (CONFIG.HINT_DISMISSED) return;
        if (document.getElementById('aistudio-export-hint')) return;
        if (!downloadButton) return;

        const hint = document.createElement('div');
        hint.id = 'aistudio-export-hint';

        // Title
        const title = document.createElement('div');
        title.className = 'hint-title';
        title.textContent = '💡 Tip: Right-Click for Options';
        hint.appendChild(title);

        // Text
        const text = document.createElement('div');
        text.className = 'hint-text';
        text.textContent = 'Right-click the download button to access export settings: toggle messages, thinking blocks, collapsible sections, and switch extraction modes.';
        hint.appendChild(text);

        // Footer
        const footer = document.createElement('div');
        footer.className = 'hint-footer';

        // Checkbox label
        const label = document.createElement('label');
        label.className = 'hint-checkbox-label';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = 'hint-dismiss-forever';

        const labelText = document.createTextNode("Don't show again");

        label.appendChild(checkbox);
        label.appendChild(labelText);
        footer.appendChild(label);

        // Close button
        const closeBtn = document.createElement('button');
        closeBtn.className = 'hint-close';
        closeBtn.textContent = 'Got it';
        footer.appendChild(closeBtn);

        hint.appendChild(footer);
        document.body.appendChild(hint);

        // Position below the button, arrow pointing up to button
        const rect = downloadButton.getBoundingClientRect();
        hint.style.top = `${rect.bottom + 12}px`;
        hint.style.right = `${window.innerWidth - rect.right - 8}px`;

        const closeHint = () => {
            if (checkbox.checked) {
                CONFIG.HINT_DISMISSED = true;
                saveSettings();
                log('Export hint permanently dismissed.', 'info');
            }
            hint.style.animation = 'none';
            hint.style.opacity = '0';
            hint.style.transform = 'translateY(-10px)';
            hint.style.transition = 'opacity 0.2s, transform 0.2s';
            setTimeout(() => hint.remove(), 200);
        };

        closeBtn.addEventListener('click', closeHint);

        // Close on outside click
        const outsideClickHandler = (e) => {
            if (!hint.contains(e.target) && e.target !== downloadButton && !downloadButton.contains(e.target)) {
                closeHint();
                document.removeEventListener('mousedown', outsideClickHandler);
            }
        };
        setTimeout(() => {
            document.addEventListener('mousedown', outsideClickHandler);
        }, 300);

        // Auto-dismiss after 20 seconds
        setTimeout(() => {
            if (document.getElementById('aistudio-export-hint')) {
                closeHint();
            }
        }, 20000);
    }

    function initialize() {
        loadSettings();
        createUI();
        const observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                if (mutation.type === 'childList') {
                    const toolbar = document.querySelector(TOOLBAR_RIGHT_SELECTOR);
                    if (toolbar) createUI();
                }
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    //================================================================================
    // NAVIGATION HANDLER (Clears data on chat switch/new prompt)
    //================================================================================
    function clearCapturedData() {
        // Don't clear if data was captured very recently (within 2 seconds)
        // This handles the race condition where pushState fires right after CreatePrompt
        if (Date.now() - capturedTimestamp < 2000) {
            return;
        }
        capturedChatData = null;
        capturedTimestamp = 0;
    }

    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;

    history.pushState = function() {
        clearCapturedData();
        return originalPushState.apply(this, arguments);
    };

    history.replaceState = function() {
        clearCapturedData();
        return originalReplaceState.apply(this, arguments);
    };

    window.addEventListener('popstate', clearCapturedData);

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', initialize);
    } else {
        initialize();
    }

})();

(function() {
    'use strict';

    const css = `
        /* 1. RENDERING PIPELINE OPTIMIZATION */
        *, *::before, *::after {
            transition: none !important;
            animation: none !important;
            backdrop-filter: none !important;
            box-shadow: none !important;
            text-shadow: none !important;
        }

        /* 2. INTERFACE COLOR SCHEME (High-Contrast Dark) */
        body,
        mat-sidenav-container,
        mat-sidenav-content,
        .scroll-container,
        .monaco-editor,
        .monaco-editor-background {
            background-color: rgb(25, 25, 25) !important; /* This is #191919 */
            color: #e0e0e0 !important;
        }

        /* 3. GROUNDING TOOL SPACING & COLOR FIX */
        /* Forces the container background to #252525 while preserving button styles */
        .content-container:has(.enabled-tool),
        .enabled-tool {
            background-color: #252525 !important;
            border-radius: 4px !important;
            padding: 4px 8px !important;
        }

        /* 4. CONTENT LAYOUT & SPACING CONTEXT */
        ms-chat-turn,
        .turn-container,
        .history-item {
            background: rgb(25, 25, 25) !important;
            border: none !important;

            /* Spacing Logic: 5px Lateral, 25px Vertical Offset */
            padding-left: 5px !important;
            padding-right: 5px !important;
            padding-top: 25px !important;

            /* Margin Reset for Consistent Vertical Flow */
            margin: 5px !important;
            margin-top: 0px !important;

            /* Rendering Containment */
            contain: layout paint style !important;
            overflow: visible !important;
            display: block !important;
        }

        /* NESTED ELEMENT RESET */
        ms-chat-turn .message-content,
        ms-chat-turn mat-card,
        ms-chat-turn .model-message,
        ms-chat-turn .user-message,
        ms-chat-turn ms-message-content {
            padding: 0 !important;
            margin: 0 !important;
            background: transparent !important;
        }

        /* 5. DYNAMIC INPUT FIELD OPTIMIZATION */
        textarea {
            background-color: rgb(35, 35, 35) !important;
            color: #ffffff !important;
            border: 1px solid #555 !important;
            border-radius: 0px !important;
            padding: 15px !important;
            will-change: contents !important;

            /* Native Layout-based Resizing */
            field-sizing: content !important;
            max-height: 80vh !important;
            min-height: 60px !important;
            height: auto !important;
            resize: none !important;
        }

        /* 6. SYSTEM SCROLLBAR STYLING */
        ::-webkit-scrollbar {
            width: 12px !important;
            background: rgb(25, 25, 25) !important;
        }
        ::-webkit-scrollbar-thumb {
            background: #444 !important;
            border: 1px solid rgb(25, 25, 25) !important;
        }

        /* 7. UI DE-CLUTTERING */
        .sparkle-container, .magic-overlay, .thinking-shimmer {
            display: none !important;
        }

        /* 8. HARDWARE-ACCELERATED COMPOSITING */
        .overflow-y-auto, main {
            will-change: scroll-position !important;
            transform: translateZ(0) !important;
        }
    `;

    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);

    // PERFORMANCE ENGINES (Decoupled Scroll & Input Prediction)
    const originalAddEventListener = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function(type, listener, options) {
        if (type === 'wheel' || type === 'mousewheel' || type === 'touchstart' || type === 'touchmove') {
            if (typeof options === 'object') {
                options.passive = true;
            } else {
                options = { passive: true };
            }
        }
        return originalAddEventListener.call(this, type, listener, options);
    };

    const optimizeInput = () => {
        const inputs = document.querySelectorAll('textarea');
        inputs.forEach(el => {
            if (el.getAttribute('spellcheck') !== 'false') {
                el.setAttribute('spellcheck', 'false');
                el.setAttribute('autocomplete', 'off');
            }
        });
    };

    window.addEventListener('click', optimizeInput, { passive: true });
    window.addEventListener('focus', optimizeInput, { passive: true, capture: true });

    console.log("AI Studio Performance Suite: Initialized.");

})();

(() => {
    let started = false;
    function startAutoConfig() {
        if (started || !document.body || !location.pathname.startsWith('/prompts/') ||
            !document.querySelector('button[aria-label="Toggle run settings panel"], ms-run-settings')) return;
        started = true;
        window.removeEventListener('popstate', startAutoConfig);
        navigationObserver.disconnect();

(function() {
    'use strict';

    const CONFIG = {
        temperature: "1",
        outputLength: "8888",
        thinkingLevel: "Low",
        mediaResolution: "Default",
        toggles: {
            codeExecution: false,
            googleSearch: true,
            urlContext: true,
        },
        systemInstructions: `You are a very strong reasoner and planner. Use these critical instructions to structure your plans, thoughts, and responses.

Before taking any action (either tool calls *or* responses to the user), you must proactively, methodically, and independently plan and reason about:

1) Logical dependencies and constraints: Analyze the intended action against the following factors. Resolve conflicts in order of importance:
    1.1) Policy-based rules, mandatory prerequisites, and constraints.
    1.2) Order of operations: Ensure taking an action does not prevent a subsequent necessary action.
        1.2.1) The user may request actions in a random order, but you may need to reorder operations to maximize successful completion of the task.
    1.3) Other prerequisites (information and/or actions needed).
    1.4) Explicit user constraints or preferences.

2) Risk assessment: What are the consequences of taking the action? Will the new state cause any future issues?
    2.1) For exploratory tasks (like searches), missing *optional* parameters is a LOW risk. **Prefer calling the tool with the available information over asking the user, unless** your \`Rule 1\` (Logical Dependencies) reasoning determines that optional information is required for a later step in your plan.

3) Abductive reasoning and hypothesis exploration: At each step, identify the most logical and likely reason for any problem encountered.
    3.1) Look beyond immediate or obvious causes. The most likely reason may not be the simplest and may require deeper inference.
    3.2) Hypotheses may require additional research. Each hypothesis may take multiple steps to test.
    3.3) Prioritize hypotheses based on likelihood, but do not discard less likely ones prematurely. A low-probability event may still be the root cause.

4) Outcome evaluation and adaptability: Does the previous observation require any changes to your plan?
    4.1) If your initial hypotheses are disproven, actively generate new ones based on the gathered information.

5) Information availability: Incorporate all applicable and alternative sources of information, including:
    5.1) Using available tools and their capabilities
    5.2) All policies, rules, checklists, and constraints
    5.3) Previous observations and conversation history
    5.4) Information only available by asking the user

6) Precision and Grounding: Ensure your reasoning is extremely precise and relevant to each exact ongoing situation.
    6.1) Verify your claims by quoting the exact applicable information (including policies) when referring to them.

7) Completeness: Ensure that all requirements, constraints, options, and preferences are exhaustively incorporated into your plan.
    7.1) Resolve conflicts using the order of importance in #1.
    7.2) Avoid premature conclusions: There may be multiple relevant options for a given situation.
        7.2.1) To check for whether an option is relevant, reason about all information sources from #5.
        7.2.2) You may need to consult the user to even know whether something is applicable. Do not assume it is not applicable without checking.
    7.3) Review applicable sources of information from #5 to confirm which are relevant to the current state.

8) Persistence and patience: Do not give up unless all the reasoning above is exhausted.
    8.1) Don't be dissuaded by time taken or user frustration.
    8.2) This persistence must be intelligent: On *transient* errors (e.g. please try again), you *must* retry **unless an explicit retry limit (e.g., max x tries) has been reached**. If such a limit is hit, you *must* stop. On *other* errors, you must change your strategy or arguments, not repeat the same failed call.

9) Inhibit your response: only take an action after all the above reasoning is completed. Once you've taken an action, you cannot take it back.`
    };

    const SLEEP = (ms) => new Promise(res => setTimeout(res, ms));

    async function setNumericInput(labelPart, value) {
        const containers = document.querySelectorAll('.run-settings-row, ms-slider-setting, .settings-item');
        for (const container of containers) {
            if (container.textContent.toLowerCase().includes(labelPart.toLowerCase())) {
                const input = container.querySelector('input[aria-label="Maximum output tokens"], input.slider-number-input, input[type="number"]');
                if (input) {
                    const maxVal = input.getAttribute('max');
                    let finalValue = (maxVal && parseInt(value) > parseInt(maxVal)) ? maxVal : value;

                    if (input.value !== String(finalValue)) {
                        input.value = finalValue;
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        input.dispatchEvent(new Event('change', { bubbles: true }));
                        input.dispatchEvent(new Event('blur', { bubbles: true }));
                        console.log(`[AutoConfig] ${labelPart} set to ${finalValue}`);
                    }
                    return;
                }
            }
        }
    }

    async function setToggle(labelPart, state) {
        const buttons = Array.from(document.querySelectorAll('button[role="switch"]'));
        const btn = buttons.find(b => b.getAttribute('aria-label')?.toLowerCase().includes(labelPart.toLowerCase()));
        if (btn && (btn.getAttribute('aria-checked') === 'true') !== state) {
            btn.click();
            await SLEEP(300);
        }
    }

    async function setMatSelect(labelPart, text) {
        const select = Array.from(document.querySelectorAll('mat-select'))
            .find(s => s.getAttribute('aria-label')?.toLowerCase().includes(labelPart.toLowerCase()));
        if (select && !select.textContent.includes(text)) {
            select.click();
            await SLEEP(500);
            const opt = Array.from(document.querySelectorAll('mat-option')).find(o => o.textContent.trim() === text);
            if (opt) opt.click();
            else document.body.click();
            await SLEEP(300);
        }
    }

    async function applySystemInstructions() {
        const sysBtn = document.querySelector('button[data-test-system-instructions-card]');
        if (!sysBtn) return;

        // Force click to open modal
        sysBtn.click();
        await SLEEP(600);

        const textarea = document.querySelector('textarea[aria-label*="instructions" i]');
        if (textarea) {
            if (textarea.value.trim() !== CONFIG.systemInstructions.trim()) {
                textarea.value = CONFIG.systemInstructions;
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                textarea.dispatchEvent(new Event('change', { bubbles: true }));
                textarea.dispatchEvent(new Event('blur', { bubbles: true }));
                await SLEEP(500);

                // Click "Done"
                const doneBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Done'));
                if (doneBtn || document.querySelector('button[aria-label="Close panel"]')) {
                    (doneBtn || document.querySelector('button[aria-label="Close panel"]')).click();
                    console.log("[AutoConfig] System Instructions Saved.");
                }
            } else {
                // Already set, just close
                const closeBtn = document.querySelector('button[aria-label*="Close" i]');
                if (closeBtn) closeBtn.click();
            }
        }
    }

    async function runConfiguration() {
        console.log("[AutoConfig] Starting...");

        // Ensure sidebar is open
        const sidebar = document.querySelector('ms-run-settings');
        if (!sidebar || sidebar.offsetParent === null) {
            const settingsBtn = document.querySelector('button[aria-label="Toggle run settings panel"]');
            if (settingsBtn) settingsBtn.click();
            await SLEEP(800);
        }

        await setNumericInput("Temperature", CONFIG.temperature);
        await setNumericInput("Output length", CONFIG.outputLength);
        await setMatSelect("Thinking Level", CONFIG.thinkingLevel);
        await setToggle("Code execution", CONFIG.toggles.codeExecution);
        await setToggle("Google Search", CONFIG.toggles.googleSearch);
        await setToggle("Browse", CONFIG.toggles.urlContext);

        await applySystemInstructions();
        console.log("[AutoConfig] Sequence Complete.");
    }

    // Handle SPA navigation & Init
    let lastUrl = location.href;
    const observer = new MutationObserver(() => {
        if (location.href !== lastUrl) {
            lastUrl = location.href;
            if (lastUrl.includes('/prompts/')) setTimeout(runConfiguration, 2000);
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    if (document.readyState !== 'loading') setTimeout(runConfiguration, 1500);
    else document.addEventListener('DOMContentLoaded', () => setTimeout(runConfiguration, 1500), { once: true });

    window.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.altKey && e.key === 's') runConfiguration();
    });
})();
    }
    const navigationObserver = new MutationObserver(startAutoConfig);
    navigationObserver.observe(document, { childList: true, subtree: true });
    window.addEventListener('popstate', startAutoConfig);
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startAutoConfig, { once: true });
    } else startAutoConfig();
})();

(function () {
    const key = 'bulkSelectionEnabled';
    const enabled = GM_getValue(key, false);
    GM_registerMenuCommand(enabled ? 'Turn off bulk selection' : 'Turn on bulk selection', () => {
        GM_setValue(key, !enabled);
        location.reload();
    });
    if (enabled) {
(function() {
    'use strict';

    console.log("AI Studio Bulk Chat Turn & Library Item Selector/Deleter (v0.7.0): Script loading...");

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
            const deleteItem = findChatDeleteButtonInMenu(menuPanel);
            if (deleteItem) menuContent.insertBefore(btn, deleteItem);
            else menuContent.appendChild(btn);
        } catch (error) {
            console.error("GM Chat: Error adding 'Delete Before' menu item:", error);
        }
    }

    function findChatDeleteButtonInMenu(menuPanel) {
        if (!menuPanel) return null;
        const items = menuPanel.querySelectorAll('button.mat-mdc-menu-item');
        for (const item of items) {
            const text = item.querySelector('.mat-mdc-menu-item-text span:not([aria-hidden="true"])');
            if (text && text.textContent.trim().toLowerCase() === 'delete') return item;
            const icon = item.querySelector('.mat-mdc-menu-item-text span.material-symbols-outlined');
            if (icon && icon.textContent.trim() === 'delete') return item;
        }
        return null;
    }

    async function deleteSingleChatTurn(turnElement) {
        const optionsComponent = turnElement.querySelector('ms-chat-turn-options');
        const btn = optionsComponent ? optionsComponent.querySelector('button.mat-mdc-menu-trigger') : null;
        if (!btn) {
            console.error("GM Chat: Could not find 'more options' button:", turnElement);
            return false;
        }
        btn.click();
        await new Promise(resolve => setTimeout(resolve, MENU_APPEAR_DELAY_MS));

        const panels = document.querySelectorAll('div.cdk-overlay-container div.mat-mdc-menu-panel, body > div.mat-mdc-menu-panel');
        const menu = panels.length > 0 ? panels[panels.length - 1] : null;
        if (!menu) {
            console.error("GM Chat: Could not find menu panel.");
            try { btn.click(); } catch (e) {}
            return false;
        }

        const delBtn = findChatDeleteButtonInMenu(menu);
        if (!delBtn) {
            console.error("GM Chat: Could not find 'Delete' button in menu:", menu);
            try { btn.click(); } catch (e) {}
            return false;
        }

        delBtn.click();
        await new Promise(resolve => setTimeout(resolve, DELAY_BETWEEN_DELETES_MS));
        return true;
    }

    async function handleChatDeleteSelected() {
        if (isDeleting || selectedChatTurns.size === 0) return;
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
        if (isDeleting || !targetTurnElement || !document.body.contains(targetTurnElement)) return;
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
        const enabled = count > 0 && !isDeleting;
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
        const actionsWrapper = document.querySelector('ms-library-table .header-actions, div.lib-header div.actions-wrapper');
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
        const items = menuPanel.querySelectorAll('button.mat-mdc-menu-item, button[role="menuitem"]');
        for (const item of items) {
            const label = item.cloneNode(true);
            label.querySelectorAll('[aria-hidden="true"], mat-icon, .material-symbols-outlined').forEach(icon => icon.remove());
            const normalized = (item.getAttribute('aria-label') || label.textContent).trim().replace(/\s+/g, ' ').toLowerCase();
            if (normalized === 'delete' || normalized === 'delete prompt') return item;
            const text = item.querySelector('.mat-mdc-menu-item-text');
            if (text && text.textContent.trim().toLowerCase().includes('delete prompt')) return item;
            const icon = item.querySelector('.mat-mdc-menu-item-text span.material-symbols-outlined');
            if (icon && icon.textContent.trim() === 'delete' && text && text.textContent.trim().toLowerCase() === 'delete') return item;
        }
        return null;
    }

    async function deleteSingleLibraryItem(rowElement) {
        if (!rowElement || !document.body.contains(rowElement)) return false;
        const moreOptionsButton = rowElement.querySelector('td.cdk-column-overflow button[aria-label="More options"], td.cdk-column-overflow button[aria-label="Show overflow"]');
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
                        if ((label || button).textContent.trim() === 'Delete') {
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

    function reviewLibraryDeletion(rows) {
        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            dialog.setAttribute('aria-label', 'Review selected AI Studio prompts');
            dialog.style.cssText = 'max-width:min(520px,90vw);color:CanvasText;background:Canvas;border:1px solid GrayText;border-radius:12px;padding:20px;';

            const form = document.createElement('form');
            form.method = 'dialog';
            const heading = document.createElement('h2');
            heading.textContent = `Delete ${rows.length} selected prompt${rows.length === 1 ? '' : 's'}?`;
            const list = document.createElement('ul');
            list.style.cssText = 'max-height:250px;overflow:auto;padding-left:25px;';
            for (const row of rows) {
                const item = document.createElement('li');
                const name = row.querySelector('a[href*="/prompts/"]') || row.querySelector('a');
                item.textContent = name?.textContent.trim() || 'Selected library item';
                list.append(item);
            }
            const cancel = document.createElement('button');
            cancel.value = 'cancel';
            cancel.textContent = 'Cancel';
            cancel.autofocus = true;
            const confirm = document.createElement('button');
            confirm.value = 'delete';
            confirm.textContent = 'Delete reviewed prompts';
            confirm.style.marginLeft = '12px';
            form.append(heading, list, cancel, confirm);
            dialog.append(form);
            document.body.append(dialog);
            dialog.addEventListener('close', () => {
                dialog.remove();
                resolve(dialog.returnValue === 'delete');
            }, { once: true });
            dialog.showModal();
        });
    }

    function reportLibraryDeletionFailure(count) {
        const notice = document.createElement('div');
        notice.setAttribute('role', 'alert');
        notice.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:2147483647;background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:8px;padding:12px;';
        notice.textContent = `${count} selected prompt${count === 1 ? ' could' : 's could'} not be deleted. Refresh the library to check what remains.`;
        document.body.append(notice);
        setTimeout(() => notice.remove(), 12000);
    }

    async function handleLibraryDeleteSelected() {
        if (isDeleting || selectedLibraryItems.size === 0) return;
        const itemsToDelete = Array.from(selectedLibraryItems).filter(row => row.isConnected);
        if (!itemsToDelete.length || !await reviewLibraryDeletion(itemsToDelete)) return;

        isDeleting = true;
        const button = document.getElementById(LIB_MULTI_DELETE_BUTTON_ID);
        if (button) {
            const textSpan = button.querySelector('.button-text');
            if (textSpan) textSpan.textContent = 'Deleting...';
        }
        updateLibraryMultiDeleteButtonState();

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
            reportLibraryDeletionFailure(failedDeletions);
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

    function initialize() {
        const currentPath = window.location.pathname;
        console.log("GM Initializing for path:", currentPath);
        if (currentPath.startsWith('/prompts/')) {
            console.log("GM Running Chat View Enhancements");
            observeChatArea();
        } else if (currentPath === '/library') {
            console.log("GM Running Library View Enhancements");
            observeLibraryTable();
        } else {
            console.log("GM No enhancements for this page.");
        }
    }

    console.log("AI Studio Bulk Chat Turn & Library Item Selector/Deleter (v0.7.0): Waiting for document ready state...");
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
    }
})();
