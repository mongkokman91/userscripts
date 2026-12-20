// ==UserScript==
// @name         PC Optimum Auto-Select All Offers
// @namespace    http://tampermonkey.net/
// @version      1.1.0
// @homepageURL  https://github.com/mongkokman91/userscripts/blob/main/scripts/PC%20Optimum%20Auto-Select%20All%20Offers.user.js
// @updateURL    https://raw.githubusercontent.com/mongkokman91/userscripts/main/scripts/PC%20Optimum%20Auto-Select%20All%20Offers.user.js
// @downloadURL  https://raw.githubusercontent.com/mongkokman91/userscripts/main/scripts/PC%20Optimum%20Auto-Select%20All%20Offers.user.js
// @description  Selects eligible PC Optimum offers and supports an opt-in scheduled coupon load.
// @author       You
// @match        https://www.pcoptimum.ca/offers*
// @match        https://www.pcoptimum.ca/load*
// @noframes
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(() => {
    'use strict';

    // These are the two published Load Coupons links from Loblaws and RCSS.
    // An ordinary visit remains select-only. Background submit needs explicit opt-in.
    const knownCampaigns = new Set(['MKDigitalCoupon20230202', 'RCSSDigitalCouponBoard20220929']);
    const route = new URL(location.href);
    const isCouponPage = route.pathname.replace(/\/$/, '') === '/load';
    const campaign = route.searchParams.get('page') || '';
    const setting = 'allowScheduledCouponLoad';
    const scheduled = route.hash === '#pco-dot-auto';
    GM_registerMenuCommand(GM_getValue(setting, false) ? 'Disable scheduled coupon loading' : 'Enable scheduled coupon loading', () => {
        const enabled = GM_getValue(setting, false);
        if (!enabled && !window.confirm('Allow this userscript to load eligible coupons from the official Loblaws and Real Canadian Superstore campaign pages when your local schedule opens them? No buys, redemptions, or sign-ins.')) return;
        GM_setValue(setting, !enabled);
        window.alert(enabled ? 'Scheduled coupon loading disabled.' : 'Scheduled coupon loading enabled on this browser.');
    });
    const auto = scheduled && GM_getValue(setting, false) === true && isCouponPage && knownCampaigns.has(campaign);
    const runState = name => 'lastCouponResult:' + name;
    GM_registerMenuCommand('Show last scheduled coupon results', () => {
        const names = [
            ['Loblaws', 'MKDigitalCoupon20230202'],
            ['Real Canadian Superstore', 'RCSSDigitalCouponBoard20220929'],
        ];
        window.alert(names.map(([name,id]) => {
            const info = GM_getValue(runState(id), null);
            return name + ': ' + (info ? new Date(info.at).toLocaleString() + ' — ' + info.message : 'No scheduled result yet');
        }).join('\n'));
    });
    const selectors = {
        box: 'input[type="checkbox"],[role="checkbox"]',
        button: 'button,[role="button"],input[type="submit"]',
        scope: 'main,[role="main"]',
        halt: 'input[type="password"],input[autocomplete="one-time-code"],iframe[src*="captcha" i],iframe[title*="captcha" i]',
        status: '[role="status"],[role="alert"],[aria-live]',
    };
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const tidy = text => String(text || '').trim().replace(/\s+/g, ' ');
    const clean = text => tidy(text).toLowerCase();
    const rendered = el => Boolean(el?.isConnected && !el.closest('[hidden],[aria-hidden="true"],[inert]') &&
        el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    // Some visual checkbox widgets hide the native input; only accept the visible associated label.
    const visibleBox = el => rendered(el) || [...(el.labels || [])].some(rendered);
    const enabled = el => !el.matches(':disabled,[disabled],[aria-disabled="true"]');
    const selected = el => el.checked === true || el.getAttribute('aria-checked') === 'true';

    function label(el) {
        const tagged = el.getAttribute('aria-labelledby')?.trim().split(/\s+/)
            .map(id => document.getElementById(id)?.textContent || '').join(' ');
        return tidy(el.getAttribute('aria-label') || tagged ||
            Array.from(el.labels || []).map(node => node.textContent).join(' ') ||
            el.closest('label')?.textContent || el.innerText || el.value);
    }

    // Never touch marketing, consent, filters, saved-for-next-week, redemption or other checkbox actions.
    function offerBoxes(scope) {
        return Array.from(scope.querySelectorAll(selectors.box))
            .filter(box => visibleBox(box) && enabled(box) && clean(label(box)) === 'select offer');
    }

    function commitControl(scope) {
        const choices = Array.from(scope.querySelectorAll(selectors.button))
            .filter(button => rendered(button) && enabled(button) &&
                /^(?:continue|add offers?|load (?:selected )?offers?)$/.test(clean(label(button))));
        return choices.length === 1 ? choices[0] : null;
    }

    function challenged() {
        return [...document.querySelectorAll(selectors.halt)].some(rendered) ||
            [...document.querySelectorAll('h1,h2,[role="alert"]')].some(node =>
                rendered(node) && /^(?:access denied|sign in(?: to .+)?|log in(?: to .+)?|verify your identity|verify (?:that )?you.re (?:human|not a robot)|too many requests|request blocked|security check)[.!]?$/.test(clean(node.textContent)));
    }

    function confirmation() {
        return [...document.querySelectorAll(selectors.status + ',h1,h2')].map(node => rendered(node) ? tidy(node.textContent) : '').find(line =>
            /^(?:(?:your |the (?:selected )?)?(?:(?:\d+ )?(?:offers?|coupons?)) (?:have been |has been |were |was )?(?:successfully )?(?:loaded|added)(?: to your (?:pc optimum )?account)?(?: successfully)?|(?:successfully )?(?:loaded|added) \d+ (?:offers?|coupons?)(?: to your (?:pc optimum )?account)?)[!.]?$/i.test(line));
    }

    function resolveCouponOutcome({challenged: blocked, message, submitted}) {
        if (blocked) return 'Sign-in or verification required. Stopped.';
        if (message) return 'Confirmed: ' + message;
        return submitted ? 'Submitted once; site confirmation not visible. Check your offers.' : 'No recognized coupon controls. No offers were submitted.';
    }

    const key = 'pco-dot:coupon:' + campaign + ':' + Intl.DateTimeFormat('en-CA', {timeZone:'America/Toronto',day:'2-digit',month:'2-digit',year:'numeric'}).format(new Date());
    const attempted = () => localStorage.getItem(key) === 'submitted';
    const findScope = () => {
        const roots = [...document.querySelectorAll(selectors.scope)].filter(rendered);
        return roots.length === 1 ? roots[0] : null;
    };
    const found = () => {
        const scope = findScope() || (!auto ? document.body : null);
        return scope ? {scope, boxes: offerBoxes(scope)} : {scope:null,boxes:[]};
    };
    const say = (message, button) => {
        if (button) { button.textContent = message; button.disabled = false; }
        console.info('PC Optimum:', message);
        if (auto) GM_setValue(runState(campaign), {at:Date.now(),message});
    };

    async function selectOffers() {
        const visited = new WeakSet();
        let clicked = 0;
        // Observe the live replacement DOM between selections. Do not keep clicking a capped or ignored offer.
        for (let i=0; i<120; i++) {
            if (challenged() || location.pathname !== route.pathname) break;
            const next = found().boxes.find(box => !selected(box) && !visited.has(box));
            if (!next) break;
            visited.add(next);
            next.click();
            clicked++;
            await sleep(70);
            if (!selected(next) && next.isConnected) break;
        }
        return clicked;
    }

    async function run({button, submit = false} = {}) {
        if (button) button.disabled = true;
        let inventory = null;
        for (let i=0; i<20; i++) {
            if (challenged()) return say(resolveCouponOutcome({challenged:true}),button);
            inventory = found();
            if (inventory.boxes.length) break;
            await sleep(450);
        }
        if (!inventory?.boxes.length) {
            return say(resolveCouponOutcome({message:confirmation()}),button);
        }
        const before = inventory.boxes.length;
        const checked = await selectOffers();
        if (!submit) return say(checked
            ? 'Offer selections updated; review before continuing.'
            : 'No additional offer selections changed.',button);
        const current = found();
        if (challenged()) return say(resolveCouponOutcome({challenged:true}),button);
        const loaded = confirmation();
        if (loaded) return say(resolveCouponOutcome({message:loaded}),button);
        // Avoid a partial or ambiguous batch, including store-imposed selection limits.
        if (!current.scope || !current.boxes.length || current.boxes.length < before ||
            current.boxes.some(box => !selected(box))) {
            return say('Some coupons could not be selected. Nothing submitted.',button);
        }
        const control = commitControl(current.scope);
        if (!control || attempted()) return say('Submit control unclear or already tried today. Nothing submitted.',button);
        // Persist before clicking, so even a redirect/error cannot lead to a second state-changing attempt.
        localStorage.setItem(key,'submitted');
        // Store the unverified status first, because Continue may navigate away.
        say(resolveCouponOutcome({submitted:true}),button);
        control.click();
        for (let i=0; i<24; i++) {
            await sleep(450);
            const blocked = challenged(), message = confirmation();
            if (blocked || message) return say(resolveCouponOutcome({challenged:blocked,message,submitted:true}),button);
        }
        return say(resolveCouponOutcome({submitted:true}),button);
    }

    function mount() {
        if (location.origin !== 'https://www.pcoptimum.ca') return;
        if (challenged()) { if (auto) say(resolveCouponOutcome({challenged:true})); return; }
        if (scheduled && !auto) return; // Weekly /offers only needs a page visit; coupons require opt-in.
        const button = document.createElement('button');
        button.textContent = 'Select eligible offers';
        button.type = 'button';
        button.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:10000;padding:12px;background:#b01804;color:white;border:none;border-radius:8px';
        button.addEventListener('click', () => void run({button}).catch(() => say('Site changed; nothing submitted.',button)));
        document.body.append(button);
        if (!auto) {
            void run({button}).catch(() => say('Site changed; nothing submitted.',button));
            return;
        }
        if (!navigator.locks) return say('Could not acquire a safe one-tab lock; nothing submitted.',button);
        void navigator.locks.request('pco-dot:' + campaign,{ifAvailable:true},async lock => {
            if (!lock || attempted()) {
                button.textContent = 'Already attempted today; nothing submitted.';
                return; // Preserve the recorded outcome of the first run.
            }
            await run({button,submit:true});
        }).catch(() => say('Stopped after an unexpected error; check offers before retrying.',button));
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',mount,{once:true});
    else mount();
})();
