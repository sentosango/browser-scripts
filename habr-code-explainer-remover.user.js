// ==UserScript==
// @name         Habr Code Explainer Remover
// @namespace    https://github.com/sentosango/browser-scripts
// @version      1.0
// @description  Removes the code explanation interface from Habr articles.
// @match        https://habr.com/*
// @grant        none
// @run-at       document-start
// @author       sentosango
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/sentosango/browser-scripts/main/habr-code-explainer-remover.user.js
// @downloadURL  https://raw.githubusercontent.com/sentosango/browser-scripts/main/habr-code-explainer-remover.user.js
// ==/UserScript==

(function() {
    'use strict';

    // Скрываем элементы сразу при появлении в DOM
    const style = document.createElement('style');
    style.textContent = '.code-explainer { display: none !important; }';
    (document.head || document.documentElement).appendChild(style);

    // Функция удаления элементов
    const removeExplainers = () => {
        document.querySelectorAll('.code-explainer').forEach(el => el.remove());
    };

    // Наблюдатель за изменениями DOM
    const observer = new MutationObserver(() => {
        removeExplainers();
    });

    // Запуск при готовности документа
    if (document.body) {
        removeExplainers();
        observer.observe(document.body, { childList: true, subtree: true });
    } else {
        document.addEventListener('DOMContentLoaded', () => {
            removeExplainers();
            observer.observe(document.body, { childList: true, subtree: true });
        });
    }
})();