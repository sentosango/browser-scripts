// ==UserScript==
// @name         FamilySearch Extractor
// @namespace    https://github.com/sentosango/browser-scripts
// @version      1.1
// @description  Select a frame range and filename mask, copy DZ links or open an HTML list
// @author       sentosango
// @match        https://www.familysearch.org/*/search/film/*
// @match        https://www.familysearch.org/search/film/*
// @grant        none
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/sentosango/browser-scripts/main/familysearch-extractor.user.js
// @downloadURL  https://raw.githubusercontent.com/sentosango/browser-scripts/main/familysearch-extractor.user.js
// ==/UserScript==

(function() {
    'use strict';

    // @match supports every language prefix; restrict execution to the film viewer.
    if (!/^\/(?:[^/]+\/)?search\/film\/[^/]+\/?$/.test(location.pathname)) return;

    let capturedImages = null;
    let panel = null;

    const acceptImages = (images) => {
        if (!Array.isArray(images) || !images.length) return;
        capturedImages = images;
        if (panel) {
            const total = images.length;
            panel.from.max = panel.to.max = String(total);
            if (!panel.toEdited) panel.to.value = String(total);
            panel.refresh();
        }
    };

    // ========================
    // Intercept XHR
    // ========================
    const origXHROpen = XMLHttpRequest.prototype.open;
    const origXHRSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function(method, url, ...args) {
        this._fs_dz_method = method;
        this._fs_dz_url = url;
        return origXHROpen.call(this, method, url, ...args);
    };

    XMLHttpRequest.prototype.send = function(body) {
        const xhr = this;
        if (xhr._fs_dz_url &&
            xhr._fs_dz_method === 'POST' &&
            xhr._fs_dz_url.includes('/search/filmdatainfo/film-data')) {

            xhr.addEventListener('load', () => {
                if (xhr.status === 200) {
                    try {
                        const data = JSON.parse(xhr.responseText);
                        acceptImages(data.images);
                    } catch (e) {}
                }
            });
        }
        return origXHRSend.call(xhr, body);
    };

    // ========================
    // Intercept fetch
    // ========================
    const origFetch = window.fetch;
    window.fetch = function(...args) {
        const fetchResult = origFetch.apply(this, args);
        fetchResult.then(response => {
            if (response && response.url && response.url.includes('/search/filmdatainfo/film-data')) {
                response.clone().json().then(data => {
                    acceptImages(data.images);
                }).catch(() => {});
            }
            return response;
        }).catch(() => {});
        return fetchResult;
    };

    // ========================
    // Utility
    // ========================
    const getFilmNumber = () => {
        const m = window.location.pathname.match(/\/film\/([^/]+)/);
        return m ? m[1] : 'film';
    };

    const getFrameRange = (from, to, total) => {
        const first = from === '' ? 1 : Number(from);
        const last = to === '' ? total : Number(to);
        if (!Number.isInteger(first) || !Number.isInteger(last) ||
            first < 1 || last > total || first > last) {
            throw new Error(`Укажите диапазон от 1 до ${total}`);
        }
        return { first, last };
    };

    const frameURL = (url) => {
        const seg = new URL(url).pathname.split('/').filter(Boolean);
        if (seg.length < 2) throw new Error('Некорректная ссылка кадра');
        return `https://sg30p0.familysearch.org/service/records/storage/deepzoomcloud/dz/v1/${seg[seg.length - 2]}/$dist`;
    };

    const filenameFor = (mask, film, frame, total) => {
        if (!mask.trim()) throw new Error('Введите маску имени файла');
        const name = mask.replace(/\{film\}|\{frame(?::([1-9]|1[0-2]))?\}/g,
            (token, width) => token === '{film}' ? film :
                String(frame).padStart(width ? Number(width) : String(total).length, '0'));
        if (/[{}]/.test(name)) throw new Error('Неизвестный параметр в маске');
        if (/[/\\:*?"<>|\x00-\x1f]/.test(name) || !name.trim() || name === '.' || name === '..') {
            throw new Error('Недопустимый символ в имени файла');
        }
        return name;
    };

    const getSelection = (withNames = false) => {
        const total = capturedImages.length;
        const { first, last } = getFrameRange(panel.from.value, panel.to.value, total);
        const film = getFilmNumber();
        const mask = panel.mask.value;
        const entries = [];
        const filenames = new Set();
        for (let frame = first; frame <= last; frame++) {
            let link;
            try { link = frameURL(capturedImages[frame - 1]); }
            catch { throw new Error(`Нет корректной ссылки для кадра ${frame}`); }
            const entry = { frame, link };
            if (withNames) {
                entry.name = filenameFor(mask, film, frame, total);
                if (filenames.has(entry.name)) throw new Error('Маска создаёт одинаковые имена файлов');
                filenames.add(entry.name);
            }
            entries.push(entry);
        }
        return entries;
    };

    const escapeHTML = value => String(value).replace(/[&<>"']/g, c =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const buildHTML = (entries, film) => {
        let h = '<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8">';
        h += `<title>Film ${escapeHTML(film)} - Images</title></head>\n<body>\n<ul>\n`;
        entries.forEach(({link, name}) => {
            h += `  <li><a href="${escapeHTML(link)}" download="${escapeHTML(name)}">${escapeHTML(name)}</a></li>\n`;
        });
        return h + '</ul>\n</body>\n</html>';
    };

    const saveFile = (name, content, mime = 'text/html') => {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const copyToClipboard = async (text) => {
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch {}
        }
        // Fallback
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.top = '-999px';
        document.body.appendChild(ta);
        ta.focus(); ta.select();
        try {
            if (!document.execCommand('copy')) throw new Error('copy failed');
            return true;
        } catch { throw new Error('copy failed'); }
        finally { document.body.removeChild(ta); }
    };

    const writeToTab = (win, html) => {
        win.document.open();
        win.document.write(html);
        win.document.close();
    };

    // ========================
    // UI
    // ========================
    const createPanel = () => {
        const container = document.createElement('div');
        container.id = 'fs-film-extractor-panel';
        container.style.cssText = 'position:fixed;top:20px;left:20px;z-index:99999;display:flex;flex-direction:column;gap:10px;width:308px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);padding:12px;box-sizing:border-box;background:#202124;color:#f1f3f5;border:1px solid #44464b;border-radius:14px;box-shadow:0 10px 28px #0005;font:13px/1.45 system-ui,sans-serif;color-scheme:dark;';

        const style = document.createElement('style');
        style.textContent = `
            #fs-film-extractor-panel, #fs-film-extractor-panel * { box-sizing: border-box; }
            #fs-film-extractor-panel .fse-header { display:flex; align-items:center; gap:8px; border-bottom:1px solid #393b40; padding-bottom:7px; }
            #fs-film-extractor-panel .fse-heading { flex:1; min-width:0; cursor:grab; user-select:none; touch-action:none; }
            #fs-film-extractor-panel .fse-button.fse-toggle { flex:0 0 20px; width:20px; height:20px; min-height:20px; padding:1px; border-radius:4px; background:transparent; border-color:transparent; touch-action:none; color:#b9bec5; }
            #fs-film-extractor-panel .fse-button.fse-toggle:hover { background:#41444a; color:#fff; }
            #fs-film-extractor-panel .fse-button.fse-toggle svg { width:14px; height:14px; flex-basis:14px; }
            #fs-film-extractor-panel.fse-collapsed { width:36px !important; height:36px; padding:3px !important; border-radius:9px !important; }
            #fs-film-extractor-panel.fse-collapsed .fse-header { border:0; padding:0; height:100%; }
            #fs-film-extractor-panel.fse-collapsed .fse-heading, #fs-film-extractor-panel.fse-collapsed .fse-body { display:none !important; }
            #fs-film-extractor-panel.fse-collapsed .fse-button.fse-toggle { flex:1; width:100%; height:100%; cursor:grab; }
            #fs-film-extractor-panel.fse-collapsed .fse-button.fse-toggle svg { width:20px; height:20px; flex-basis:20px; }
            #fs-film-extractor-panel .fse-body { display:flex; flex-direction:column; gap:10px; min-height:0; overflow:auto; }
            #fs-film-extractor-panel.fse-dragging .fse-heading, #fs-film-extractor-panel.fse-dragging .fse-toggle { cursor:grabbing; }
            #fs-film-extractor-panel .fse-input {
                display: block; width: 100%; min-width: 0; height: 36px;
                background: #2c2d31; color: #f1f3f5;
                border: 1px solid #494b50; border-radius: 7px;
                padding: 7px 10px; outline: none; font: 13px/1.45 system-ui,sans-serif;
                transition: border-color .15s, box-shadow .15s;
            }
            #fs-film-extractor-panel .fse-input:focus {
                border-color: #9cabb8; box-shadow: 0 0 0 2px #a0b0c02a;
            }
            #fs-film-extractor-panel .fse-input::placeholder { color: #a0a4ab; }
            #fs-film-extractor-panel .fse-button {
                display: flex; align-items: center; justify-content: center; gap: 7px;
                flex: 1; min-width: 0; min-height: 36px; padding: 7px 8px; border-radius: 7px;
                border: 1px solid #54575d; background: #303238; color: #f1f3f5;
                font: 600 12px/1.4 system-ui,sans-serif; cursor: pointer;
                transition: background .15s, border-color .15s, transform .1s;
            }
            #fs-film-extractor-panel .fse-button:hover { background: #41444a; border-color: #81858c; }
            #fs-film-extractor-panel .fse-button:active { transform: translateY(1px); }
            #fs-film-extractor-panel .fse-button:focus-visible { outline: 2px solid #adb9c6; outline-offset: 2px; }
            #fs-film-extractor-panel .fse-button:disabled { opacity: .48; cursor: wait; transform: none; }
            #fs-film-extractor-panel .fse-button svg { width: 15px; height: 15px; flex: 0 0 15px; display: block; }
        `;
        container.appendChild(style);

        const header = document.createElement('div');
        header.className = 'fse-header';
        const heading = document.createElement('strong');
        heading.className = 'fse-heading';
        heading.textContent = 'FamilySearch Extractor';
        heading.title = 'Перетащите панель';
        heading.style.cssText = 'font:600 14px/1.4 system-ui,sans-serif;letter-spacing:-.15px;';
        header.appendChild(heading);
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'fse-button fse-toggle';
        header.appendChild(toggle);
        container.appendChild(header);
        const body = document.createElement('div');
        body.className = 'fse-body';
        body.id = 'fs-film-extractor-controls';
        container.appendChild(body);
        toggle.setAttribute('aria-controls', body.id);
        const collapseIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M6 12h12"/></svg>';
        const expandIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>';
        let collapsed = false;
        let drag = null;
        let skipClick = false;
        const positionKey = 'fs-film-extractor:panel-layout-v2';
        const clampPosition = (left, top) => {
            const rect = container.getBoundingClientRect();
            const maxLeft = Math.max(0, window.innerWidth - rect.width - 8);
            const maxTop = Math.max(0, window.innerHeight - rect.height - 8);
            container.style.left = `${Math.max(0, Math.min(left, maxLeft))}px`;
            container.style.top = `${Math.max(0, Math.min(top, maxTop))}px`;
        };
        const keepInView = () => {
            const rect = container.getBoundingClientRect();
            clampPosition(rect.left, rect.top);
        };
        const saveLayout = () => {
            try {
                const rect = container.getBoundingClientRect();
                window.localStorage.setItem(positionKey, JSON.stringify({ left: rect.left, top: rect.top, collapsed }));
            } catch { /* storage unavailable */ }
        };
        const setCollapsed = value => {
            const before = container.getBoundingClientRect();
            const anchorRight = before.left + before.width / 2 > window.innerWidth / 2;
            collapsed = value;
            container.classList.toggle('fse-collapsed', collapsed);
            toggle.innerHTML = collapsed ? expandIcon : collapseIcon;
            toggle.title = collapsed ? 'Развернуть панель (можно перетащить)' : 'Свернуть панель';
            toggle.setAttribute('aria-label', toggle.title);
            toggle.setAttribute('aria-expanded', String(!collapsed));
            const after = container.getBoundingClientRect();
            clampPosition(anchorRight ? before.left + before.width - after.width : before.left, before.top);
        };
        const startDrag = (event, handle) => {
            if (event.button !== 0 || drag) return;
            skipClick = false;
            const rect = container.getBoundingClientRect();
            drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, handle, moved:false };
            handle.setPointerCapture(event.pointerId);
            event.stopPropagation();
        };
        const moveDrag = event => {
            if (!drag || drag.id !== event.pointerId) return;
            const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
            if (!drag.moved && Math.hypot(dx, dy) < 4) return;
            drag.moved = true;
            container.classList.add('fse-dragging');
            clampPosition(drag.left + dx, drag.top + dy);
            event.preventDefault();
            event.stopPropagation();
        };
        const endDrag = event => {
            if (!drag || drag.id !== event.pointerId) return;
            skipClick = drag.moved && drag.handle === toggle;
            if (drag.moved) saveLayout();
            drag = null;
            container.classList.remove('fse-dragging');
            event.stopPropagation();
        };
        for (const handle of [heading, toggle]) {
            handle.addEventListener('pointerdown', event => {
                skipClick = false;
                if (handle === heading || collapsed) startDrag(event, handle);
            });
            handle.addEventListener('pointermove', moveDrag);
            handle.addEventListener('pointerup', endDrag);
            handle.addEventListener('pointercancel', endDrag);
            handle.addEventListener('lostpointercapture', endDrag);
        }
        toggle.addEventListener('click', event => {
            event.stopPropagation();
            if (skipClick) { skipClick = false; return; }
            setCollapsed(!collapsed);
            saveLayout();
        });
        window.addEventListener('resize', keepInView);

        const rangeGroup = document.createElement('div');
        rangeGroup.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
        const rangeTitle = document.createElement('div');
        rangeTitle.textContent = 'Диапазон кадров';
        rangeTitle.style.cssText = 'font-weight:600;color:#e3e5e8;';
        rangeGroup.appendChild(rangeTitle);
        const range = document.createElement('div');
        range.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:9px;';
        const createNumber = (labelText, value) => {
            const label = document.createElement('label');
            label.style.cssText = 'display:flex;flex-direction:column;gap:4px;min-width:0;color:#aeb2b9;font-size:12px;';
            label.textContent = labelText;
            const input = document.createElement('input');
            input.type = 'number';
            input.min = input.step = '1';
            input.value = value;
            input.className = 'fse-input';
            input.title = labelText === 'С' ? 'Первый кадр (включительно)' : 'Последний кадр (включительно)';
            label.appendChild(input);
            range.appendChild(label);
            return input;
        };
        const from = createNumber('С', '1');
        const to = createNumber('По', capturedImages ? String(capturedImages.length) : '');
        to.placeholder = 'Последний';
        if (capturedImages) from.max = to.max = String(capturedImages.length);
        rangeGroup.appendChild(range);
        body.appendChild(rangeGroup);

        const maskLabel = document.createElement('label');
        maskLabel.textContent = 'Маска имени файла';
        maskLabel.style.cssText = 'display:flex;flex-direction:column;gap:6px;font-weight:600;color:#e3e5e8;';
        const mask = document.createElement('input');
        mask.type = 'text';
        mask.value = '{film}-{frame:4}.jpg';
        mask.title = '{film} — номер плёнки; {frame} — номер кадра; {frame:4} — минимум четыре цифры';
        mask.className = 'fse-input';
        mask.style.fontFamily = 'ui-monospace,SFMono-Regular,Consolas,monospace';
        maskLabel.appendChild(mask);
        body.appendChild(maskLabel);

        const hint = document.createElement('small');
        hint.style.cssText = 'margin-top:-7px;color:#aeb2b9;overflow-wrap:anywhere;font:11px/1.45 ui-monospace,SFMono-Regular,Consolas,monospace;';
        hint.textContent = '{film} · {frame} · {frame:4}';
        body.appendChild(hint);
        const linksGroup = document.createElement('div');
        linksGroup.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
        const linksTitle = document.createElement('div');
        linksTitle.textContent = 'Список ссылок';
        linksTitle.style.cssText = 'font-weight:600;color:#e3e5e8;';
        linksGroup.appendChild(linksTitle);
        const buttons = document.createElement('div');
        buttons.style.cssText = 'display:flex;gap:8px;';
        const makeButton = (text, title, icon) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.title = title;
            btn.className = 'fse-button';
            btn.innerHTML = icon + '<span>' + text + '</span>';
            buttons.appendChild(btn);
            return btn;
        };
        const copyIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>';
        const listIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/></svg>';
        const copyBtn = makeButton('Копировать', 'Копировать ссылки выбранных кадров', copyIcon);
        const htmlBtn = makeButton('Открыть', 'Открыть список ссылок с заданными именами', listIcon);
        linksGroup.appendChild(buttons);
        body.appendChild(linksGroup);

        const status = document.createElement('small');
        status.style.cssText = 'display:block;min-height:1.35em;color:#aeb2b9;overflow-wrap:anywhere;font-size:12px;padding-top:1px;';
        status.setAttribute('role', 'status');
        body.appendChild(status);

        const ui = { from, to, mask, copyBtn, htmlBtn, toEdited: false, refresh: null };
        const report = (message, error = false) => {
            status.textContent = message;
            status.style.color = error ? '#fca5a5' : '#aeb2b9';
        };
        ui.report = report;
        ui.refresh = () => {
            if (!capturedImages?.length) {
                report('Ожидание данных плёнки…');
                return;
            }
            const total = capturedImages.length;
            try {
                const { first, last } = getFrameRange(from.value, to.value, total);
                report(`Кадров: ${last - first + 1} из ${total}`);
                try {
                    const firstName = filenameFor(mask.value, getFilmNumber(), first, total);
                    const lastName = filenameFor(mask.value, getFilmNumber(), last, total);
                    if (first < last && firstName === lastName) throw new Error('Добавьте {frame} в маску');
                } catch (e) {
                    report(`Кадров: ${last - first + 1} из ${total}. ${e.message}`, true);
                }
            } catch (e) {
                report(e.message, true);
            }
        };
        for (const input of [from, to, mask]) {
            input.addEventListener('keydown', e => e.stopPropagation());
            input.addEventListener('keyup', e => e.stopPropagation());
            input.addEventListener('input', () => {
                if (input === to) ui.toEdited = to.value !== '';
                ui.refresh();
            });
        }
        document.body.appendChild(container);
        let layout = null;
        try { layout = JSON.parse(window.localStorage.getItem(positionKey)); } catch { /* storage unavailable */ }
        setCollapsed(layout?.collapsed !== false);
        if (Number.isFinite(layout?.left) && Number.isFinite(layout?.top)) clampPosition(layout.left, layout.top);
        else clampPosition(window.innerWidth - container.getBoundingClientRect().width - 20, 20);
        ui.refresh();
        return ui;
    };

    const waitForData = () => new Promise(resolve => {
        if (capturedImages?.length) { resolve(true); return; }
        let attempts = 0;
        const id = setInterval(() => {
            attempts++;
            if (capturedImages?.length || attempts >= 40) {
                clearInterval(id);
                resolve(!!capturedImages?.length);
            }
        }, 250);
    });

    // ========================
    // Actions
    // ========================
    const onCopyClick = async () => {
        const { copyBtn, report } = panel;
        copyBtn.disabled = true;
        try {
            if (!await waitForData()) throw new Error('Данные плёнки не загрузились');
            const entries = getSelection();
            await copyToClipboard(entries.map(entry => entry.link).join('\n'));
            report(`Скопировано ссылок: ${entries.length}`);
        } catch (e) {
            report(e.message || 'Не удалось скопировать ссылки', true);
        } finally {
            copyBtn.disabled = false;
        }
    };

    const onOpenHtmlClick = async () => {
        const { htmlBtn, report } = panel;
        htmlBtn.disabled = true;
        // Open during the click, not after waiting for the film data.
        const win = window.open('about:blank', '_blank');
        try {
            if (!await waitForData()) throw new Error('Данные плёнки не загрузились');
            const entries = getSelection(true);
            const html = buildHTML(entries, getFilmNumber());
            try {
                if (!win || win.closed) throw new Error('tab unavailable');
                writeToTab(win, html);
                report(`Открыто ссылок: ${entries.length}`);
            } catch {
                if (win && !win.closed) win.close();
                saveFile(`${getFilmNumber()}.html`, html);
                report(`HTML сохранён: ${entries.length} ссылок`);
            }
        } catch (e) {
            if (win && !win.closed) win.close();
            report(e.message || 'Не удалось сформировать список', true);
        } finally {
            htmlBtn.disabled = false;
        }
    };

    // ========================
    // Init
    // ========================
    const init = () => {
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', init);
            return;
        }
        if (panel || document.getElementById('fs-film-extractor-panel')) return;
        panel = createPanel();
        panel.copyBtn.addEventListener('click', onCopyClick);
        panel.htmlBtn.addEventListener('click', onOpenHtmlClick);
    };

    init();
})();
