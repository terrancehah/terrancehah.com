/* Shared behaviour for every Pacey overlay: scroll lock, focus, Escape,
   drag-to-dismiss sheets and toasts. It watches the dialogs' own open state,
   so pacey.js keeps opening and closing them as it always has. */
(function () {
    'use strict';

    const tr = window.tr || ((text) => text);
    const PHONE = window.matchMedia('(max-width: 48rem)');
    const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)');
    // These stay un-hidden while closing (or always), so their class is the truth
    const OPEN_CLASSES = {
        'pacey-settings-popup': 'pacey-settings-popup--open',
        'pacey-workout-sheet': 'pacey-sheet-overlay--open',
        'pacey-chat-popup': 'pacey-chat-popup--open',
    };
    const CLOSE_SELECTOR = '.pacey-modal-close, .pacey-settings-popup-close';
    const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
    const HANDLES = '.pacey-sheet-grabber, .pacey-settings-popup-header, .pacey-edit-goal-header, .pacey-goal-reminder-header, '
        + '.pacey-link-race-header, .pacey-readiness-review-header, .pacey-past-races-header, .pacey-a2hs-header, '
        + '.pacey-metric-popup-header, .pacey-sheet-header';
    const NO_DRAG = 'input, select, textarea, .maplibregl-map';
    const SHEET_EASING = 'transform 0.3s cubic-bezier(0.32, 0.72, 0, 1)';

    const dialogs = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]'));
    const stack = []; // open overlays, oldest first: { el, returnTo }
    const recent = []; // recently focused or pressed controls, newest first

    const isOpen = (el) => (OPEN_CLASSES[el.id]
        ? el.classList.contains(OPEN_CLASSES[el.id])
        : !el.hidden);
    // The chat popup and the desktop settings popover leave the page usable
    const isModal = (el) => el.id !== 'pacey-chat-popup'
        && (el.id !== 'pacey-settings-popup' || PHONE.matches);
    const topModal = () => {
        for (let i = stack.length - 1; i >= 0; i--) {
            if (isModal(stack[i].el)) return stack[i].el;
        }
        return null;
    };
    const inStack = (el) => stack.some((entry) => entry.el === el);
    const isVisible = (el) => el.isConnected && el.getClientRects().length > 0;

    // ---- Scroll lock ----------------------------------------------------

    let locked = false;
    let paddedBody = false;

    function updateLock() {
        const wanted = !!topModal();
        if (wanted === locked) return;
        locked = wanted;
        const root = document.documentElement;
        if (wanted) {
            const gap = window.innerWidth - root.clientWidth;
            // A reserved gutter keeps fixed dialogs from shifting; padding the
            // body is the fallback where scrollbar-gutter is unsupported
            if (gap > 0) {
                if (window.CSS && CSS.supports('scrollbar-gutter', 'stable')) {
                    root.classList.add('pacey-scroll-lock--gutter');
                } else {
                    const own = parseFloat(getComputedStyle(document.body).paddingRight) || 0;
                    document.body.style.paddingRight = `${own + gap}px`;
                    paddedBody = true;
                }
            }
            root.classList.add('pacey-scroll-lock');
        } else {
            root.classList.remove('pacey-scroll-lock', 'pacey-scroll-lock--gutter');
            if (paddedBody) {
                document.body.style.paddingRight = '';
                paddedBody = false;
            }
        }
    }

    // ---- Stack and focus ------------------------------------------------

    function remember(el) {
        if (!el || el === document.body) return;
        const at = recent.indexOf(el);
        if (at >= 0) recent.splice(at, 1);
        recent.unshift(el);
        if (recent.length > 12) recent.pop();
    }

    document.addEventListener('focusin', (e) => remember(e.target), true);
    // Safari does not focus a button on click, so presses are recorded too
    document.addEventListener('pointerdown', (e) => {
        remember(e.target.closest && e.target.closest(FOCUSABLE));
    }, true);

    const closeButton = (el) => el.querySelector(CLOSE_SELECTOR);

    function focusClose(el) {
        const button = closeButton(el);
        if (button) button.focus({ preventScroll: true });
    }

    function restoreFocus(entry) {
        const active = document.activeElement;
        // Leave focus alone when the closing code already moved it somewhere
        if (active && active !== document.body && !entry.el.contains(active)) return;
        const target = entry.returnTo.find((el) => {
            const dialog = el.closest('[role="dialog"]');
            return !el.disabled && isVisible(el) && !entry.el.contains(el) && (!dialog || inStack(dialog));
        });
        if (target) target.focus({ preventScroll: true });
        else if (stack.length) focusClose(stack[stack.length - 1].el);
    }

    function sync(changed) {
        const closed = [];
        const opened = [];
        changed.forEach((el) => {
            const at = stack.findIndex((entry) => entry.el === el);
            if (at >= 0 && !isOpen(el)) closed.push(...stack.splice(at, 1));
            else if (at < 0 && isOpen(el)) opened.push(el);
        });
        opened.forEach((el) => {
            const entry = { el, returnTo: recent.filter((item) => !el.contains(item)) };
            stack.push(entry);
            requestAnimationFrame(() => {
                if (stack[stack.length - 1] === entry && !el.contains(document.activeElement)) focusClose(el);
            });
        });
        updateLock();
        closed.forEach((entry) => {
            if (drag && drag.overlay === entry.el) {
                clearDragStyles(drag.card);
                drag = null;
            }
            restoreFocus(entry);
        });
    }

    const observer = new MutationObserver((records) => {
        sync(new Set(records.map((record) => record.target)));
    });
    dialogs.forEach((el) => observer.observe(el, { attributes: true, attributeFilter: ['hidden', 'class'] }));
    sync(dialogs);
    PHONE.addEventListener('change', updateLock);

    // ---- Keyboard -------------------------------------------------------

    // Capture on window so the older per-dialog Escape listeners never see it
    window.addEventListener('keydown', (e) => {
        if (!stack.length) return;
        if (e.key === 'Escape' && !e.isComposing) {
            e.preventDefault();
            e.stopImmediatePropagation();
            // A pending save disables its close button, which makes this a no-op
            const button = closeButton(stack[stack.length - 1].el);
            if (button) button.click();
            return;
        }
        const el = topModal();
        if (e.key !== 'Tab' || !el || el !== stack[stack.length - 1].el) return;
        const items = Array.from(el.querySelectorAll(FOCUSABLE)).filter((item) => !item.disabled
            && item.type !== 'hidden' && !item.closest('[inert]') && isVisible(item));
        const at = items.indexOf(document.activeElement);
        // Only the edges need help; the browser handles the steps in between
        const wrap = at < 0 || (e.shiftKey ? at === 0 : at === items.length - 1);
        if (!wrap) return;
        e.preventDefault();
        if (items.length) items[e.shiftKey ? items.length - 1 : 0].focus();
    }, true);

    // ---- Drag to dismiss, and the touch scroll guard ---------------------

    // Far enough down or flicked fast, and not flicked back up
    function shouldDismiss({ offset, height, velocity }) {
        if (offset <= 0 || velocity < -0.5) return false;
        return offset > height * 0.3 || velocity > 0.5;
    }

    function sheetCard(overlay) {
        if (overlay.id === 'pacey-workout-sheet') return overlay.querySelector('.pacey-workout-sheet');
        if (overlay.id === 'pacey-settings-popup') return overlay.querySelector('.pacey-settings-popup-card');
        return overlay.classList.contains('pacey-modal-overlay--sheet') ? overlay.firstElementChild : null;
    }

    dialogs.forEach((overlay) => {
        const card = sheetCard(overlay);
        if (!card) return;
        const grabber = document.createElement('span');
        grabber.className = 'pacey-sheet-grabber';
        grabber.setAttribute('aria-hidden', 'true');
        card.prepend(grabber);
    });

    // Every ancestor from the touched element up to the overlay
    function path(target, root) {
        const nodes = [];
        for (let node = target; node && node.nodeType === 1; node = node.parentElement) {
            nodes.push(node);
            if (node === root) break;
        }
        return nodes;
    }

    let touch = null; // where the current touch began
    let drag = null; // a sheet following the finger
    let settleTimer = null;

    function clearDragStyles(card) {
        card.style.transition = '';
        card.style.transform = '';
    }

    function startTouch(e) {
        const point = e.touches[0];
        touch = { x: point.clientX, y: point.clientY, target: e.target };
        if (drag) release(true);
        const overlay = topModal();
        if (!overlay || e.touches.length !== 1 || !PHONE.matches) return;
        const card = sheetCard(overlay);
        if (!card || !card.contains(e.target) || e.target.closest(NO_DRAG)) return;
        const fromHandle = !!e.target.closest(HANDLES);
        const atTop = path(e.target, overlay).every((node) => node.scrollTop <= 0);
        if (!fromHandle && !atTop) return;
        drag = { overlay, card, fromHandle, x: point.clientX, y: point.clientY, offset: 0, active: false, samples: [] };
    }

    // Returns true while the drag owns the touch
    function moveDrag(e) {
        if (!drag || e.touches.length !== 1) return false;
        const dx = e.touches[0].clientX - drag.x;
        const dy = e.touches[0].clientY - drag.y;
        if (!drag.active) {
            const vertical = Math.abs(dy) > Math.abs(dx);
            const wanted = vertical && (dy > 0 || drag.fromHandle);
            if (Math.hypot(dx, dy) < 6) {
                // Hold back native scrolling until the direction is clear
                if (wanted && e.cancelable) e.preventDefault();
                return wanted;
            }
            if (!wanted || !e.cancelable) {
                drag = null;
                return false;
            }
            drag.active = true;
            clearTimeout(settleTimer);
            drag.card.style.transition = 'none';
        }
        e.preventDefault();
        drag.offset = dy > 0 ? dy : dy * 0.15; // upward pull is resisted
        drag.card.style.transform = `translateY(${drag.offset}px)`;
        drag.samples.push({ t: e.timeStamp, y: e.touches[0].clientY });
        while (drag.samples.length > 2 && e.timeStamp - drag.samples[0].t > 100) drag.samples.shift();
        return true;
    }

    function release(cancelled, time) {
        const current = drag;
        if (!current || !current.active) {
            drag = null;
            return;
        }
        const first = current.samples[0];
        const last = current.samples[current.samples.length - 1];
        // A finger that rested before lifting is not a flick
        const moving = first && last && last.t > first.t && !(time - last.t > 100);
        const velocity = moving ? (last.y - first.y) / (last.t - first.t) : 0;
        const { card, overlay } = current;
        if (!cancelled && shouldDismiss({ offset: current.offset, height: card.offsetHeight, velocity })) {
            const button = closeButton(overlay);
            if (button) button.click(); // runs the dialog's own guards
            if (!isOpen(overlay)) {
                // Cleared in the same frame as the close, so the exit
                // transition carries on from where the finger left it
                clearDragStyles(card);
                drag = null;
                return;
            }
        }
        drag = null;
        if (REDUCED.matches) {
            clearDragStyles(card);
            return;
        }
        card.style.transition = SHEET_EASING;
        card.style.transform = 'translateY(0)';
        settleTimer = setTimeout(() => clearDragStyles(card), 320);
    }

    // Whether the touch can scroll something inside the open dialog
    function canScroll(target, overlay, dx, dy) {
        if (!overlay.contains(target)) return false;
        if (target.closest('input[type="range"], .maplibregl-map')) return true;
        return path(target, overlay).some((node) => {
            const style = getComputedStyle(node);
            if (/auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return true;
            return Math.abs(dx) > Math.abs(dy)
                && /auto|scroll/.test(style.overflowX) && node.scrollWidth > node.clientWidth;
        });
    }

    document.addEventListener('touchstart', startTouch, { passive: true });
    document.addEventListener('touchmove', (e) => {
        const overlay = topModal();
        if (!overlay || !touch) return;
        // Keeps the window's pull-to-refresh from moving the page underneath
        e.stopPropagation();
        if (moveDrag(e) || !e.cancelable) return;
        if (e.touches.length > 1) {
            if (!e.target.closest('.maplibregl-map')) e.preventDefault();
            return;
        }
        const dx = e.touches[0].clientX - touch.x;
        const dy = e.touches[0].clientY - touch.y;
        if (!canScroll(touch.target, overlay, dx, dy)) e.preventDefault();
    }, { passive: false });
    document.addEventListener('touchend', (e) => release(false, e.timeStamp), { passive: true });
    document.addEventListener('touchcancel', (e) => release(true, e.timeStamp), { passive: true });

    // ---- Toast ----------------------------------------------------------

    const MARKS = {
        success: ['M8 26 C 13 29, 17 34, 20 39 C 25 27, 32 17, 42 9'],
        error: ['M30 6 C 14 3, 4 14, 5 26 C 6 40, 20 46, 31 43 C 43 39, 47 24, 42 14 C 38 8, 32 6, 25 7', 'M24 15 L 24 28', 'M24 35 L 24.2 35.5'],
    };

    function pencilMark(paths) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'pacey-pencil is-waiting');
        svg.setAttribute('viewBox', '0 0 48 48');
        svg.setAttribute('aria-hidden', 'true');
        paths.forEach((d) => {
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            line.setAttribute('d', d);
            line.setAttribute('pathLength', '100');
            svg.appendChild(line);
        });
        return svg;
    }

    let dismissToast = null;

    function toast(text, { tone = 'info', duration } = {}) {
        if (dismissToast) dismissToast(true);
        const node = document.createElement('div');
        node.className = `pacey-toast pacey-toast--${tone}`;
        node.setAttribute('role', tone === 'error' ? 'alert' : 'status');
        node.tabIndex = 0;
        const mark = MARKS[tone] ? pencilMark(MARKS[tone]) : null;
        const label = document.createElement('span');
        if (mark) node.appendChild(mark);
        node.appendChild(label);
        document.body.appendChild(node);

        let remaining = duration || (tone === 'error' ? 6000 : 3500);
        let timer = null;
        let startedAt = 0;
        const run = () => {
            clearTimeout(timer);
            startedAt = Date.now();
            timer = setTimeout(() => dismiss(), remaining);
        };
        const pause = () => {
            if (timer === null) return;
            clearTimeout(timer);
            timer = null;
            remaining = Math.max(1000, remaining - (Date.now() - startedAt));
        };
        const dismiss = (now) => {
            clearTimeout(timer);
            if (dismissToast === dismiss) dismissToast = null;
            node.classList.remove('pacey-toast--visible');
            if (now || REDUCED.matches) node.remove();
            else setTimeout(() => node.remove(), 180);
        };
        dismissToast = dismiss;

        node.addEventListener('click', (e) => {
            // Not an "outside click" for the popovers that close on one
            e.stopPropagation();
            dismiss();
        });
        node.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') dismiss();
        });
        node.addEventListener('pointerenter', pause);
        node.addEventListener('focus', pause);
        node.addEventListener('pointerleave', run);
        node.addEventListener('blur', run);

        requestAnimationFrame(() => {
            // Text goes in after the live region exists, so it is announced
            label.textContent = text;
            node.classList.add('pacey-toast--visible');
            if (mark) mark.classList.remove('is-waiting');
        });
        run();
    }

    window.addEventListener('offline', () => toast(tr("You're offline. Some things won't load."), { tone: 'error' }));
    window.addEventListener('online', () => toast(tr('Back online.'), { tone: 'success' }));

    window.PaceyOverlays = { toast };
})();
