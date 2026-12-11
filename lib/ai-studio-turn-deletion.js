/* Shared by the AI Studio chat-turn deletion userscripts. */
const aiStudioTurnDeletion = (() => {
    'use strict';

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
