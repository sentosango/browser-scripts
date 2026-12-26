// ==UserScript==
// @name         VK Login Popup Remover
// @namespace    https://github.com/sentosango/browser-scripts
// @version      1.1
// @description  Removes intrusive sign-in invitations from publicly accessible VK pages.
// @author       sentosango
// @license      MIT
// @match        https://vk.com/*
// @match        https://m.vk.com/*
// @match        https://vk.ru/*
// @match        https://m.vk.ru/*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/sentosango/browser-scripts/main/vk-login-popup-remover.user.js
// @downloadURL  https://raw.githubusercontent.com/sentosango/browser-scripts/main/vk-login-popup-remover.user.js
// ==/UserScript==

(() => {
    'use strict';

    const login = new Set(['sign in', 'log in', 'войти', 'вход']);
    const signup = new Set(['sign up', 'register', 'регистрация', 'зарегистрироваться', 'создать аккаунт']);
    const labelOf = element => (element.textContent || element.getAttribute('aria-label') || '')
        .trim().replace(/\s+/g, ' ').toLowerCase();
    const isAuthPage = () => /^\/(?:login(?:\.php)?|join|register|auth|restore)(?:\/|$)/i.test(location.pathname);
    const hasAuthFields = element => Boolean(element.querySelector('form, input, iframe, [contenteditable="true"]'));

    function isInvitation(controls) {
        const labels = controls.map(labelOf);
        return labels.some(label => login.has(label)) && labels.some(label => signup.has(label));
    }

    function findBanners() {
        const banners = new Set();
        // Modern VKUI banner: sibling logo/text and a group of two overlay buttons.
        for (const group of document.querySelectorAll('[role="group"]')) {
            const buttons = [...group.querySelectorAll('button')];
            if (buttons.length !== 2 || !buttons.every(button => button.classList.contains('vkuiButton__appearanceOverlay'))) continue;
            if (!isInvitation(buttons)) continue;
            const panel = group.parentElement;
            if (!panel || panel.children.length !== 2 || !panel.querySelector('svg.vkuiIcon--new_logo_vk_28') || hasAuthFields(panel)) continue;
            const outer = panel.parentElement;
            const banner = outer?.tagName === 'DIV' && outer.children.length === 1 && !outer.id && !outer.getAttribute('role')
                ? outer : panel;
            banners.add(banner);
        }
        // Older invitation components, only when both sign-in and sign-up controls are present.
        for (const banner of document.querySelectorAll('[class*="vkitFooterBanner"], .vkc__AuthRoot__authLayer')) {
            if (hasAuthFields(banner)) continue;
            const controls = [...banner.querySelectorAll('button, a, [role="button"]')];
            if (isInvitation(controls)) banners.add(banner);
        }
        return banners;
    }

    // A separate invitation dialog can appear later while browsing a community.
    // Use its built-in Close control so VK handles the overlay and scroll state.
    const dismissed = new Set();
    function dismissInvitationDialogs() {
        const closeLabels = new Set(['close', 'закрыть']);
        const inviteHeading = /^(?:sign up to view|sign in to view|log in to view|зарегистрируйтесь(?: вконтакте)?,? чтобы|войдите(?: вконтакте)?,? чтобы)(?:\s|$)/i;
        for (const dialog of dismissed) {
            if (!dialog.isConnected || !dialog.getClientRects().length) dismissed.delete(dialog);
        }
        for (const dialog of document.querySelectorAll('[data-testid="modalbox"][role="dialog"][aria-modal="true"]')) {
            if (!dialog.getClientRects().length || hasAuthFields(dialog)) continue;
            const heading = dialog.querySelector('h2, [role="heading"]');
            if (!heading || !inviteHeading.test(labelOf(heading))) continue;
            const controls = [...dialog.querySelectorAll('button, [role="button"]')];
            if (!isInvitation(controls)) continue;
            const close = controls.find(control => closeLabels.has(labelOf(control)));
            if (!close) continue;
            if (dismissed.has(dialog)) continue;
            dismissed.add(dialog);
            close.click();
        }
    }

    function restoreScrollIfNeeded() {
        // Do not unlock scrolling while a genuine dialog or authentication form is open.
        const activeDialogs = [...document.querySelectorAll('[aria-modal="true"], [role="dialog"], dialog[open], .box_layer, .popup_box_container')];
        if (activeDialogs.some(dialog => dialog.getClientRects().length)) return;
        for (const element of [document.documentElement, document.body]) {
            if (!element) continue;
            for (const property of ['overflow', 'overflow-y']) {
                if (element.style.getPropertyValue(property) === 'hidden') element.style.removeProperty(property);
            }
            element.classList.remove('noscroll', 'scroll_fix');
        }
    }

    function clean() {
        if (!document.body || isAuthPage()) return;
        dismissInvitationDialogs();
        let removed = false;
        for (const banner of findBanners()) {
            if (!banner.isConnected) continue;
            banner.remove();
            removed = true;
        }
        if (removed) restoreScrollIfNeeded();
    }

    // Observe rendering and SPA navigation for prompt removal.
    let pending = false;
    const schedule = () => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
            pending = false;
            clean();
        });
    };
    const observer = new MutationObserver(records => {
        // VK can detach and reuse a modal node. Let it be handled again if reinserted.
        for (const record of records) {
            for (const node of record.removedNodes) {
                for (const dialog of dismissed) {
                    if (node === dialog || node.contains?.(dialog)) dismissed.delete(dialog);
                }
            }
        }
        schedule();
    });
    observer.observe(document.documentElement, {
        childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['class', 'role', 'style', 'hidden', 'aria-hidden', 'aria-modal', 'data-testid']
    });
    clean();
})();
