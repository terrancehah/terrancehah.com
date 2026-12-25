/* Site language: English or Simplified Chinese.
 *
 * Load it in the <head>, not deferred, after the hreflang links.
 *
 * Two kinds of page use it:
 *   - Written pages have a Chinese twin under /zh/ (built by
 *     scripts/build-zh-pages.py). The address decides the language. Opening a
 *     /zh/ page remembers Chinese; a reader who chose Chinese and lands on the
 *     English address is moved to its twin.
 *   - App pages (data-app on the script tag) keep one address. The remembered
 *     choice decides, and scripts look their text up with tr().
 *
 * Only Pacey is in Chinese for now: PAGES_ON is false, and the other pages keep
 * their switch and hreflang links in zh-off comments. How to turn them on:
 * docs/chinese-style-guide.md.
 *
 * The choice is the browser's, kept in localStorage so the footer's "no cookies"
 * stays true. An app page with a language choice of its own names its key in
 * data-key.
 */
(function () {
	'use strict';
	var PAGES_ON = false; // same as PAGES_ON in scripts/build-zh-pages.py
	var root = document.documentElement;
	var script = document.currentScript;
	var KEY = (script && script.getAttribute('data-key')) || 'site-lang';
	var isApp = !!script && script.hasAttribute('data-app');
	var words = {};

	function saved() {
		try {
			var value = localStorage.getItem(KEY);
			return value === 'zh' || value === 'en' ? value : '';
		} catch (e) { return ''; }
	}
	function save(value) {
		try { localStorage.setItem(KEY, value); } catch (e) { /* private mode: just not remembered */ }
	}

	var lang = isApp ? (saved() || 'en') : (/^zh/i.test(root.lang) ? 'zh' : 'en');

	/* The same page in the other language. Built from the address in use, so it
	   also works on a local server without clean URLs. */
	function twin(target) {
		var path = location.pathname.replace(/^\/zh(?=\/|$)/, '') || '/';
		return (target === 'zh' ? '/zh' + path : path) + location.search + location.hash;
	}

	if (!isApp) {
		if (lang === 'zh') save('zh');
		else if (saved() === 'zh' && document.querySelector('link[hreflang="zh-Hans"]')) location.replace(twin('zh'));
	} else if (lang === 'zh') {
		root.lang = 'zh-Hans';
	}

	/* tr('Linked to {race}', { race: name }): the English is the key. A string
	   with no Chinese yet falls back to the English. */
	var misses = {};
	function tr(text, values) {
		if (lang === 'zh' && !Object.prototype.hasOwnProperty.call(words, text)) misses[text] = true;
		var out = lang === 'zh' && Object.prototype.hasOwnProperty.call(words, text) ? words[text] : text;
		return values ? out.replace(/\{(\w+)\}/g, function (all, name) {
			return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : all;
		}) : out;
	}

	/* On app pages: swap the text already in the HTML. An element whose content
	   is a dictionary key is replaced whole, so sentences with links inside keep
	   natural Chinese order; otherwise its parts are tried. */
	var ATTRS = ['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'data-label'];
	function has(text) { return Object.prototype.hasOwnProperty.call(words, text); }
	function squash(text) { return text.replace(/\s+/g, ' ').trim(); }
	function translate(node) {
		if (lang !== 'zh' || !node) return;
		if (node.nodeType === 3) {
			var key = squash(node.data);
			if (key && has(key)) node.data = node.data.replace(/\S[\s\S]*\S|\S/, function () { return words[key]; });
			return;
		}
		if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
		if (node.nodeType === 1) {
			if (/^(script|style)$/i.test(node.tagName) || node.getAttribute('translate') === 'no') return;
			// A word with two meanings names its own dictionary entry: data-tr.
			var own = node.getAttribute('data-tr');
			if (own && has(own)) { node.textContent = words[own]; return; }
			ATTRS.forEach(function (name) {
				var value = node.getAttribute(name);
				if (value && has(squash(value))) node.setAttribute(name, words[squash(value)]);
			});
			if (node.children.length && node.children.length < 8 && has(squash(node.innerHTML))) {
				node.innerHTML = words[squash(node.innerHTML)];
				return;
			}
		}
		Array.prototype.slice.call(node.childNodes).forEach(translate);
	}

	window.siteLang = {
		lang: lang,
		isZh: lang === 'zh',
		pagesOn: PAGES_ON,
		locale: lang === 'zh' ? 'zh-CN' : 'en-US',
		add: function (more) { for (var key in more) words[key] = more[key]; },
		has: has,
		/* English shown for want of a translation: read it when checking a page. */
		misses: misses,
		tr: tr,
		translate: translate,
		save: save,
		/* Remember the choice and show this page in it. */
		choose: function (target) {
			save(target);
			if (target === lang) return;
			if (isApp) location.reload();
			else location.assign(twin(target));
		}
	};
	window.tr = tr;

	document.addEventListener('click', function (event) {
		var link = event.target.closest && event.target.closest('[data-site-lang]');
		if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		window.siteLang.choose(link.getAttribute('data-site-lang'));
	});

	/* App pages: put the page's own text into Chinese before its scripts start. */
	if (isApp && lang === 'zh') {
		document.addEventListener('DOMContentLoaded', function () { translate(root); });
	}

	/* Pacey's Language setting is a <select>: it shows the language in use, and
	   picking the other one changes to it. */
	document.addEventListener('DOMContentLoaded', function () {
		document.querySelectorAll('select[data-site-lang-select]').forEach(function (select) {
			select.value = lang;
			select.addEventListener('change', function () { window.siteLang.choose(select.value); });
		});
	});

	/* App pages that sit under the shared site header: the menu is Chinese and
	   leads to the Chinese pages. */
	if (PAGES_ON && isApp && lang === 'zh') {
		document.addEventListener('DOMContentLoaded', function () {
			var menu = { Home: '首页', Articles: '文章', Projects: '项目', Playground: '游乐场' };
			var title = document.querySelector('.site-header-title');
			if (title) title.textContent = 'Terrance 的游乐场';
			document.querySelectorAll('.site-nav > a').forEach(function (link) {
				var path = new URL(link.getAttribute('href'), location.href).pathname;
				link.textContent = menu[link.textContent.trim()] || link.textContent;
				link.setAttribute('href', '/zh' + path);
			});
		});
	}
})();
