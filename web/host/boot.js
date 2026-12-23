import {begin} from './net.js';

// For some seconds after a release, the new page may be there before its program is. Without the program
// nothing works, so load the page again.
addEventListener('error', ({target}) => {
    if (!target || target.tagName !== 'SCRIPT' || !target.src.startsWith(`${location.origin}/app/`)) return;
    let tries = 5;
    try {
        tries = +sessionStorage.getItem('reloads');
        sessionStorage.setItem('reloads', tries + 1);
    } catch (_) { /* Without storage, one cannot tell how often this has happened. */ }
    if (tries < 5) setTimeout(() => location.reload(), 500 * (tries + 1));
    else document.body.textContent = '読み込めませんでした。少し待ってから、ページを開き直してください。';
}, true);
begin();
