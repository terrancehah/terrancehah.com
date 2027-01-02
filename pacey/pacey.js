// Pacey — full rewrite.
// Single-page dashboard: metric tiles, column chart, calendar,
// activity history, AI radar, AI summary. Collapsible sidebar.

document.addEventListener('DOMContentLoaded', function () {

    // =========================================================================
    // Config
    // =========================================================================
    const API_BASE = '/pacey/api';

    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => document.querySelectorAll(sel);

    // Screens — login is now a modal, not a full screen
    const loginModal = $('#pacey-login-modal');
    const loginModalClose = $('#pacey-login-modal-close');
    const onboardScreen = $('#pacey-onboarding-screen');
    const onboardFitnessScreen = $('#pacey-onboarding-fitness-screen');
    const onboardPlanScreen = $('#pacey-onboarding-plan-screen');
    const dashboardScreen = $('#pacey-dashboard-screen');
    const overlay = $('#pacey-overlay');
    const overlayStroke = $('#pacey-overlay-stroke');

    // Login
    const loginForm = $('#pacey-login-form');
    const loginBtn = $('#pacey-login-btn');
    const authError = $('#pacey-auth-error');

    // Onboarding
    const onboardForm = $('#pacey-onboard-form');
    const onboardBtn = $('#pacey-onboard-btn');
    const onboardFitnessForm = $('#pacey-onboard-fitness-form');
    const onboardFitnessBtn = $('#pacey-onboard-fitness-btn');
    const onboardPlanForm = $('#pacey-onboard-plan-form');
    const onboardPlanBtn = $('#pacey-onboard-plan-btn');

    // Dashboard
    const greetingEl = $('#pacey-greeting');
    const avatarEl = $('#pacey-sidebar-avatar');
    let profileImageUrl = ''; // Garmin profile image URL (empty in demo mode)
    const sidebarGoalEl = $('#pacey-sidebar-goal');
    const sidebarToggle = $('#pacey-sidebar-toggle');
    const sidebar = $('#pacey-sidebar');
    const dashboardLayout = document.querySelector('.pacey-dashboard-layout');
    const settingsBtn = $('#pacey-settings-btn');
    const themeToggle = $('#pacey-theme-toggle');
    const demoBanner = $('#pacey-demo-banner');
    const metricsGrid = $('#pacey-metrics-grid');
    const activitiesList = $('#pacey-activities-list');
    const activitiesFull = $('#pacey-activities-full');
    const calendarEl = $('#pacey-calendar');
    // Remove old legend references — radar now uses clickable labels with tooltips
    // const dimensionLegends removed; labels are interactive on the chart itself

    // Store radar values for click-to-tooltip interaction (populated in renderRadarChart)
    let radarValues10 = []; // scores on 1-10 scale
    let radarLabels = [];   // dimension names, set when chart renders
    // Pillars content appears on both overview and readiness pages — use class
    // selectors so both instances stay in sync (no skeleton placeholders anymore)
    const pillarsContents = $$('.pacey-pillars-content');
    const summaryErrors = $$('.pacey-summary-error');
    const refreshAnalysisBtn = $('#pacey-refresh-analysis');
    // Readiness page "last updated" label (readiness page only)
    const readinessUpdatedEl = $('#pacey-readiness-updated');

    // Store all activities for show-all toggle
    let allActivities = [];

    // Pagination state for the activities page — the overview always
    // shows the 5 latest, while the full page loads in batches.
    // Charts (calendar, pace distribution, HR scatter) use the initial
    // batch only and are never updated by pagination.
    const ACTIVITIES_PAGE_SIZE = 20;
    let activitiesOffset = 0;      // Garmin API offset for next fetch
    let fullActivitiesLoaded = []; // accumulated activities on the full page
    // Whether the first activity batch has arrived. Post-race detection needs it:
    // before the fetch, "no run matched the goal" and "no data yet" are
    // indistinguishable, and the recap should not ask a question the data may
    // already answer.
    let activitiesLoaded = false;
    let isLoadingMore = false;     // prevents duplicate concurrent fetches

    // State
    let sessionToken = '';
    // True while a demo started with ?entry=demo over a saved account runs —
    // that demo is visit-only, so none of the account-owned localStorage keys
    // (token, goal, mode, reference, course, prefs) may be written or cleared.
    let demoEphemeral = false;
    // The landing's entry links (?entry=login / ?entry=demo) and the
    // dedicated /pacey/demo route are read once, up front: a forced demo
    // must be known before initCourseCard's local restore further down can
    // surface the account's cached course. The startup seam near the bottom
    // of this file reuses these same values.
    // The app shell's head script stashes the original query's entry intent
    // on window.paceyEntryIntent before its canonicalisation rewrite drops
    // the query — prefer it whenever it ran (a null there still means "no
    // entry flag"); reading location.search alone would lose ?entry=login on
    // a saved-session visit and bounce an expired session past sign-in.
    const entryParam = 'paceyEntryIntent' in window
        ? window.paceyEntryIntent
        : new URLSearchParams(window.location.search).get('entry');
    // /pacey/demo is the shareable demo URL — Vercel rewrites it to this
    // shell, so the path itself is the explicit demo request even when no
    // query survives. Counts the same as ?entry=demo.
    const isDemoEntry = entryParam === 'demo'
        || /^\/pacey\/demo\/?$/.test(window.location.pathname);
    const savedSessionToken = localStorage.getItem('pacey_session_token');
    if (isDemoEntry && savedSessionToken && savedSessionToken !== 'demo') {
        demoEphemeral = true;
    }
    let displayName = '';
    let raceGoal = null;
    // 'race' while a goal drives the dashboard, 'no_goal' once the runner has
    // explicitly opted out — an account-wide choice stored server-side as a
    // tombstone. Persisted separately from the goal because the goal is null
    // in BOTH the no-goal and never-set states: only the mode distinguishes
    // "chose to run without one" from "has not chosen yet", and the latter
    // must still land on onboarding.
    let goalMode = localStorage.getItem('pacey_goal_mode') || '';
    let raceGoalPaceMs = 0; // race goal pace in m/s — used for run classification
    // The archived races, or null before the first fetch. Declared up here —
    // before the initial navigateTo() below — because routing reads it (a
    // no-goal #readiness hash stays reachable once history exists). Held in
    // memory rather than localStorage: the server is the source of truth, so
    // a local copy could only go stale across devices.
    let pastRaces = null;
    // The archived race the readiness page is pointed at, held by identity
    // rather than index — a refreshed list can move an entry's slot, and the
    // same race should still be found. Cleared whenever the live goal changes
    // so the page resumes the current race's own view. The index is the
    // ephemeral pin for the rare entry with no identity to reconcile (no
    // stored result and no recap fingerprint).
    let selectedPastRaceKey = null;
    let selectedPastRaceIndex = null;
    // The latest completed race's ACTUAL finish, reported by the account and
    // mirrored here. It is the pace-chart and run-tag baseline once there is
    // no active goal — never the goal's original target — and it belongs to
    // the account, so it is cleared on logout and on account swap.
    let paceReference = null;
    try {
        const rawRef = localStorage.getItem('pacey_pace_reference');
        const parsedRef = rawRef ? JSON.parse(rawRef) : null;
        if (parsedRef && typeof parsedRef === 'object'
                && Number.isFinite(parsedRef.pace_ms) && parsedRef.pace_ms > 0) {
            paceReference = parsedRef;
        }
    } catch (e) { paceReference = null; }
    // Two-factor login state, declared with the rest of the module state rather
    // than down in the login section: closeLoginModal() resets it, and that
    // function is defined earlier, so a `let` down there could be read before
    // its declaration runs.
    let mfaToken = '';
    let mfaEmail = '';
    let mileageChart = null;
    let lastMileageWeeks = null; // stored for theme-change re-render
    let radarCharts = []; // multiple instances — overview + readiness pages
    let lastRadarData = null; // stored for theme-change re-render
    let paceDistChart = null; // pace distribution histogram
    let lastPaceDistActivities = null; // stored for theme-change re-render
    let hrPaceScatter = null; // HR vs Pace scatter plot
    let lastHrPaceActivities = null; // stored for theme-change re-render
    let recoveryChart = null; // Body & Recovery: HRV / resting HR / sleep vs normal
    let fitnessCharts = []; // Body & Recovery: VO2 max + endurance mini charts
    let lastBodyTrends = null; // stored for theme-change re-render

    // Wooden clothes peg, drawn upright: two jaws and a steel spring.
    // Colours come from the --pinboard-peg-* tokens via the classes.
    const METRIC_PEG_SVG = `<svg class="pacey-metric-peg" viewBox="0 0 16 42" aria-hidden="true" focusable="false">
                    <rect class="pacey-metric-peg-jaw" x="1" y="0" width="6.6" height="42" rx="2.6"/>
                    <rect class="pacey-metric-peg-jaw" x="8.4" y="0" width="6.6" height="42" rx="2.6"/>
                    <path class="pacey-metric-peg-grain" d="M2.2 4 H6.6 M9.4 4 H13.8"/>
                    <rect class="pacey-metric-peg-spring" x="0" y="14" width="16" height="5.5" rx="1.5"/>
                    <path class="pacey-metric-peg-coil" d="M2 14.5 v4.5 M5 14.5 v4.5 M8 14.5 v4.5 M11 14.5 v4.5 M14 14.5 v4.5"/>
                </svg>`;
    let lastHrvStatus = null; // Garmin HRV status string — used for color-coding

    // Track when training vitals were last fetched from the API, so the
    // auto-refresh mechanism (visibilitychange + setInterval) can decide
    // whether enough time has passed to warrant a background re-fetch.
    let lastDataFetchTime = 0;

    // =========================================================================
    // API helpers
    // =========================================================================

    async function apiCall(method, path, body = null, isForm = false) {
        const url = `${API_BASE}/${path}`;
        const options = { method };
        // GET and DELETE carry the session in a header, never in the URL —
        // URLs end up in server logs and history.
        if ((method === 'GET' || method === 'DELETE') && sessionToken) {
            options.headers = { Authorization: `Bearer ${sessionToken}` };
        }
        if (body && isForm) {
            const formData = new FormData();
            for (const [k, v] of Object.entries(body)) formData.append(k, v);
            if (sessionToken) formData.append('token', sessionToken);
            options.body = formData;
        } else if (body) {
            options.headers = { 'Content-Type': 'application/json' };
            const payload = sessionToken ? { ...body, token: sessionToken } : body;
            options.body = JSON.stringify(payload);
        }
        return fetch(url, options);
    }

    // The server's own sentence for too many requests (429, rate_limited) or
    // a request too large (413); '' for every other answer, so each feature
    // keeps its usual copy.
    function limitMessage(resp, data) {
        const limited = resp.status === 413 || (resp.status === 429 && !!(data && data.rate_limited));
        return limited && data && typeof data.error === 'string' ? data.error : '';
    }

    // Retry a data request once on 401. The backend silently refreshes the
    // Garmin tokens, so a lone 401 is usually a transient rotation/rate-limit
    // blip — one retry resolves it without interrupting the runner. Only a
    // second consecutive 401 is treated as a genuine re-login case, keeping
    // prompts to a minimum.
    async function apiCallWithAuthRetry(method, path, body = null) {
        let resp = await apiCall(method, path, body);
        if (resp.status === 401) {
            // Brief pause lets a concurrent token rotation settle before retry
            await new Promise(resolve => setTimeout(resolve, 800));
            resp = await apiCall(method, path, body);
        }
        return resp;
    }

    // Rotating loading messages — the overlay strokes on a hand-drawn SVG for
    // each phrase (generated with Tegaki from the app's Caveat face). Each SVG
    // bakes its OWN draw duration into its CSS, so we read that duration and
    // start the next phrase the moment the current one finishes writing.
    const LOADING_MESSAGES = [
        'Loading your training data…',
        'Crunching the numbers…',
        'Reviewing your progress…',
        'Almost there…',
        'Preparing your dashboard…',
        'Syncing with Garmin…',
    ];
    const LOADING_STROKES = LOADING_MESSAGES.map((_, i) => `/pacey/assets/loading/loading-${i + 1}.svg`);
    // Warm the cache for the first phrase so the overlay paints immediately;
    // the rest load as the phrases rotate.
    if (!siteLang.isZh) fetch(LOADING_STROKES[0]).catch(() => { /* offline — the fallback covers it */ });

    let loadingMsgTimer = null;   // timeout chain, not an interval
    let loadingRunToken = 0;      // bumped to stop a running chain

    // Fetch a phrase's SVG and read its draw duration (seconds) out of its own
    // stylesheet, so the next phrase starts exactly when this one finishes.
    // Cached per src — the markup is cached too, since it gets injected inline.
    const strokeSources = new Map();
    async function strokeSource(src) {
        if (siteLang.isZh) return { markup: '', secs: 4 }; // the drawings are English
        if (strokeSources.has(src)) return strokeSources.get(src);
        let entry = { markup: '', secs: 4 };
        try {
            const response = await fetch(src);
            if (!response.ok) throw new Error('Loading stroke unavailable');
            const text = await response.text();
            const m = text.match(/tk-d0\s+([\d.]+)s/);
            entry = { markup: text, secs: m ? parseFloat(m[1]) : 4 };
        } catch (e) { /* keep the fallback entry */ }
        strokeSources.set(src, entry);
        return entry;
    }

    // Swap in a phrase by replacing the injected SVG. Re-creating the elements
    // restarts the stroke animation from the start, even for the same file.
    function setOverlayStroke(entry, msgIndex) {
        if (!overlayStroke) return;
        const label = tr(LOADING_MESSAGES[msgIndex]).replace('…', '');
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (entry.markup && !reducedMotion) {
            overlayStroke.innerHTML = entry.markup;
            const svg = overlayStroke.querySelector('svg');
            svg.style.width = `calc(var(--pacey-stroke-scale) * ${svg.viewBox.baseVal.width})`;
            svg.querySelectorAll('path').forEach((path, index, paths) => {
                const dotIndex = index - paths.length + 3;
                if (dotIndex < 0) return;
                path.removeAttribute('class');
                path.removeAttribute('stroke-dasharray');
                path.removeAttribute('stroke-dashoffset');
                path.classList.add('pacey-loading-dot');
            });
        } else {
            // Fetch failed — fall back to the phrase as plain handwriting.
            overlayStroke.textContent = '';
            const span = document.createElement('span');
            span.className = 'pacey-overlay-stroke-fallback';
            span.textContent = label;
            overlayStroke.appendChild(span);
            for (let i = 0; i < 3; i++) {
                const dot = document.createElement('span');
                dot.className = 'pacey-loading-dot';
                dot.textContent = '.';
                span.appendChild(dot);
            }
        }
        overlayStroke.setAttribute('aria-label', label);
    }

    // Chain the phrases: when a stroke finishes writing, hold briefly so the
    // finished sentence reads, then start the next one.
    const STROKE_HOLD_MS = 600;
    async function runLoadingStrokes() {
        const token = ++loadingRunToken;
        let i = 0;
        const step = async () => {
            if (token !== loadingRunToken) return;
            const idx = i % LOADING_STROKES.length;
            const entry = await strokeSource(LOADING_STROKES[idx]);
            if (token !== loadingRunToken) return;
            const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            setOverlayStroke(entry, idx);
            const dots = [...overlayStroke.querySelectorAll('.pacey-loading-dot')];
            if (reducedMotion) dots.forEach(dot => dot.classList.add('is-visible'));
            const revealDot = () => {
                if (token !== loadingRunToken) return;
                const dot = dots.shift();
                if (dot && !reducedMotion) {
                    dot.classList.add('is-visible');
                    loadingMsgTimer = setTimeout(revealDot, dots.length ? 140 : STROKE_HOLD_MS);
                } else {
                    i++;
                    step();
                }
            };
            loadingMsgTimer = setTimeout(revealDot, reducedMotion ? 1600 : entry.markup ? entry.secs * 1000 : 1000);
        };
        step();
    }

    function showOverlay() {
        overlay.hidden = false;
        runLoadingStrokes();
    }

    function hideOverlay() {
        overlay.hidden = true;
        loadingRunToken++;   // stop the chain
        if (loadingMsgTimer) { clearTimeout(loadingMsgTimer); loadingMsgTimer = null; }
    }

    function setButtonLoading(btn, loading) {
        const t = btn.querySelector('.pacey-btn-text');
        const s = btn.querySelector('.pacey-btn-spinner');
        if (t) t.hidden = loading;
        if (s) s.hidden = !loading;
        btn.disabled = loading;
    }

    // Lock every control in an async modal as one unit. This prevents edits,
    // duplicate actions, and dismissal while the request is still using the
    // values currently shown in the dialog.
    function setModalControlsDisabled(modal, disabled) {
        if (!modal) return;
        modal.querySelectorAll('input, select, textarea, button').forEach((control) => {
            control.disabled = disabled;
        });
        modal.setAttribute('aria-busy', disabled ? 'true' : 'false');
    }

    function showScreen(screen) {
        [onboardScreen, onboardPlanScreen, dashboardScreen].forEach(s => s.hidden = true);
        screen.hidden = false;
        // The coach sits on the dashboard only, not over setup
        chatFab.hidden = screen !== dashboardScreen;
        if (chatFab.hidden && chatPopupOpen) closeChatPopup();
        // Always close the login modal when switching to a full screen
        closeLoginModal();
    }

    // Persist the goal mode on its own key — see the declaration above for why
    // it cannot ride on the goal record.
    function setGoalMode(mode) {
        const next = mode || '';
        // A real mode change retires any suggestions fetch still in flight —
        // its response was loaded under the previous mode's dashboard.
        if (next !== goalMode) invalidateGoalSuggestions();
        goalMode = next;
        // An ephemeral demo keeps the mode in memory only.
        if (demoEphemeral) return;
        if (goalMode) localStorage.setItem('pacey_goal_mode', goalMode);
        else localStorage.removeItem('pacey_goal_mode');
    }

    // The runner has explicitly opted out of a race goal. Not the same as a
    // missing goal: only the tombstone mode gets the no-goal dashboard.
    function isNoGoalMode() {
        return goalMode === 'no_goal' && !raceGoal;
    }

    // The account's latest finished race as a pacing baseline. Only a real
    // reference (an actual result with a positive pace) is kept — anything
    // else clears the mirror. Returns whether the stored value changed so
    // callers can repaint the chart.
    function setPaceReference(next) {
        const ref = (next && typeof next === 'object'
            && Number.isFinite(next.pace_ms) && next.pace_ms > 0) ? next : null;
        const changed = JSON.stringify(ref) !== JSON.stringify(paceReference);
        paceReference = ref;
        // An ephemeral demo must not move the account's stored baseline.
        if (!demoEphemeral) {
            if (ref) localStorage.setItem('pacey_pace_reference', JSON.stringify(ref));
            else localStorage.removeItem('pacey_pace_reference');
        }
        return changed;
    }

    // Demo sessions have no server to report the reference, so the goal's own
    // saved result stands in — same "actual finish, not target" rule the
    // backend applies. Null when there is no completed race to point at.
    function derivePaceReferenceFromGoal(goal) {
        const result = goal && goal.race_result;
        if (!result || !(Number.isFinite(result.distance_km) && result.distance_km > 0)
                || !(Number.isFinite(result.duration_min) && result.duration_min > 0)) return null;
        return {
            date: result.date || goal.race_date || '',
            distance_km: result.distance_km,
            duration_min: result.duration_min,
            pace_ms: (result.distance_km * 1000) / (result.duration_min * 60),
            race_name: goal.race_name || goal.purpose || 'Saved race',
            source: 'completed_race',
        };
    }

    // Mirror the server-reported reference into local state and repaint the
    // pace chart when it moved — a corrected result on another device shows
    // up without waiting for the next activities fetch.
    function syncPaceReference(next) {
        if (setPaceReference(next) && lastPaceDistActivities) {
            renderPaceDistribution(lastPaceDistActivities);
        }
    }

    // Login modal open/close — replaces the old full-screen login.
    // Focus management: move focus to the email input when the modal opens
    // so keyboard users can start typing immediately. Return focus to the
    // triggering element (settings button or demo CTA) when it closes.
    let loginModalTrigger = null;
    let loginRequestPending = false; // a Garmin auth request is in flight
    function openLoginModal() {
        loginModalTrigger = document.activeElement;
        loginModal.hidden = false;
        // Focus the email input after the modal is visible
        const emailInput = $('#pacey-email');
        if (emailInput) emailInput.focus();
    }
    function closeLoginModal() {
        loginModal.hidden = true;
        authError.hidden = true;
        // Drop any half-finished two-factor step, so reopening the modal starts
        // from the password rather than showing a stale code field.
        resetMfaStep();
        // Return focus to the element that opened the modal
        if (loginModalTrigger) loginModalTrigger.focus({ preventScroll: true });
    }

    loginModalClose.addEventListener('click', closeLoginModal);
    // Close modal when clicking the overlay background
    loginModal.addEventListener('click', (e) => {
        if (e.target === loginModal && !loginRequestPending) closeLoginModal();
    });
    // Close modal on Escape key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !loginModal.hidden && !loginRequestPending) closeLoginModal();
    });

    // =========================================================================
    // Sidebar toggle + hash routing
    // =========================================================================

    // Sidebar toggle — collapse/expand the sidebar (slim version keeps toggle visible)
    const headerEl = document.querySelector('header.pacey-header-offset');
    sidebarToggle.addEventListener('click', () => {
        const isCollapsed = sidebar.classList.toggle('collapsed');
        // Update the dashboard layout offset to match sidebar state
        if (dashboardLayout) {
            dashboardLayout.classList.toggle('sidebar-collapsed', isCollapsed);
        }
        // Update header offset to match sidebar state
        if (headerEl) {
            headerEl.classList.toggle('pacey-header-collapsed', isCollapsed);
        }
        // Update title
        sidebarToggle.title = isCollapsed ? tr('Expand sidebar') : tr('Collapse sidebar');
        // Reposition the sidebar nav indicator after the collapse/expand
        // transition completes — the nav items change width so the indicator
        // needs to follow. Disable the ready class during the layout change
        // so the indicator tracks smoothly with the collapsing items rather
        // than lagging behind, then re-enable after.
        if (navIndicator) {
            navIndicator.classList.remove('pacey-indicator-ready');
            // Track the nav width during the CSS transition (0.2s)
            const trackInterval = setInterval(() => positionIndicators(), 16);
            setTimeout(() => {
                clearInterval(trackInterval);
                positionIndicators();
                navIndicator.classList.add('pacey-indicator-ready');
            }, 250);
        }
    });

    // =========================================================================
    // Theme toggle (light/dark) — persisted in localStorage
    // =========================================================================

    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        // Browser and installed-app chrome follows the page: --pacey-plain-bg.
        const themeMeta = document.querySelector('meta[name="theme-color"]');
        if (themeMeta) themeMeta.content = theme === 'dark' ? '#0f1317' : '#f2f3f5';
        themeToggle.title = theme === 'dark' ? tr('Switch to light mode') : tr('Switch to dark mode');
        // Update the label to show the current mode name
        const labelEl = $('#pacey-theme-label');
        if (labelEl) labelEl.textContent = theme === 'dark' ? tr('Dark') : tr('Light');
    }

    // Shared toggle handler — flips theme and re-renders charts
    function toggleTheme() {
        const current = document.documentElement.getAttribute('data-theme') || 'light';
        const theme = current === 'light' ? 'dark' : 'light';
        applyTheme(theme);
        if (!demoEphemeral) localStorage.setItem('pacey_theme', theme);
        // Re-resolve metric zone colours from the new theme's tokens so
        // popups opened after the toggle use the correct palette.
        resolveMetricZoneColors();
        // Re-render charts so label/grid colors adapt to the new theme
        if (!dashboardScreen.hidden) {
            if (lastRadarData) {
                radarCharts.forEach(c => c.destroy());
                radarCharts = [];
                renderRadarChart(lastRadarData);
            }
            if (lastMileageWeeks) {
                renderMileageChart(lastMileageWeeks);
            }
            if (lastPaceDistActivities) {
                renderPaceDistribution(lastPaceDistActivities);
            }
            if (lastHrPaceActivities) {
                renderHrPaceScatter(lastHrPaceActivities);
            }
            if (lastBodyTrends) {
                renderBodyTrends(lastBodyTrends);
            }
            // Course elevation profile — re-render so its grid/label colours
            // follow the new theme like the other charts.
            if (courseRecord) {
                renderCourseChart(courseRecord);
            }
        }
    }

    themeToggle.addEventListener('click', toggleTheme);

    // Mobile theme toggle — same behaviour, floating button on small screens
    const mobileThemeToggle = $('#pacey-theme-toggle-mobile');
    if (mobileThemeToggle) {
        mobileThemeToggle.addEventListener('click', toggleTheme);
    }

    const savedTheme = localStorage.getItem('pacey_theme');
    applyTheme(savedTheme === 'dark' ? 'dark' : 'light');

    // Hash-based page routing
    function getPageFromHash() {
        const hash = window.location.hash.replace('#', '');
        return hash.startsWith('activities/') ? 'activities' : hash || 'overview';
    }

    let recentRunReturn = null;

    function revealLinkedActivity() {
        const match = /^#activities\/(\d+)$/.exec(location.hash);
        if (!match) return;
        const header = activitiesFull?.querySelector(`[data-activity-id="${match[1]}"] .pacey-activity-header`);
        if (!header) return;
        if (header.getAttribute('aria-expanded') === 'false') header.click();
        header.focus({ preventScroll: true });
        header.scrollIntoView({ block: 'center' });
    }

    // Mark the sidebar item and the bottom tab for a page as active.
    function markActiveNav(page) {
        $$('.pacey-nav-item').forEach(item => {
            item.classList.toggle('active', item.getAttribute('href') === `#${page}`);
        });
        $$('.pacey-tab-item').forEach(item => {
            item.classList.toggle('active', item.getAttribute('href') === `#${page}`);
        });
    }

    function navigateTo(page) {
        // Readiness measures fitness against a race — with no goal there is
        // nothing to measure, so a direct #readiness hash lands on the
        // overview instead (its nav entries are hidden by applyGoalModeChrome).
        // Once the archive has races the page has something to show even
        // without a goal — the latest race's recap — so it stays reachable.
        if (page === 'readiness' && isNoGoalMode() && !(pastRaces && pastRaces.length)) page = 'overview';
        // Update active nav (sidebar items + bottom tab bar items)
        markActiveNav(page);
        // Show/hide pages
        $$('.pacey-page').forEach(p => p.hidden = true);
        const target = document.getElementById(`pacey-page-${page}`);
        if (target) target.hidden = false;
        // A radar canvas that was hidden when the chart was last built (the
        // readiness page during the overview load) has no chart yet — it gets
        // one now that the page is visible and the canvas has a size.
        if (lastRadarData && radarCanvasesToRender().some(c => !Chart.getChart(c))) {
            renderRadarChart(lastRadarData);
        }
        // Post-race the course preview lives in the recap, and there is a recap
        // on each of the two pages — so it follows the runner across. Guarded on
        // the mode because pre-race it stays put in the goal card.
        if (postRaceState(raceGoal, fullActivitiesLoaded).isPostRace) {
            placeGoalMapNote(true);
        }
        // Scroll to the top of the new page. The window is the actual scroll
        // container (.pacey-content has overflow:clip — the page scrolls
        // naturally), so setting content.scrollTop alone does nothing and the
        // previous page's scroll position would carry over. Reset both so
        // every page opens at the top.
        const content = $('#pacey-content');
        if (content) content.scrollTop = 0;
        window.scrollTo(0, 0);
        if (page === 'activities') revealLinkedActivity();
        if (page === 'overview' && recentRunReturn) {
            recentRunReturn.link.focus({ preventScroll: true });
            window.scrollTo(0, recentRunReturn.y);
        }
        // Retain the return position only while visiting the selected run.
        if (page !== 'activities' || !location.hash.startsWith('#activities/')) recentRunReturn = null;
        // Position the sliding indicators behind the now-active items
        positionIndicators();
        // A page switch always shows the tab bar. The scrolling above is ours,
        // not the runner's: opening a run, or returning to where they were on
        // the overview, read as one long scroll down and slid the bar away.
        scrollDir = 'up';
        scrollAccum = 0;
        lastScrollY = window.scrollY;
        applyScrollDirection(false);
    }

    // Sliding indicators — frosted/tinted backgrounds that animate their
    // position to sit behind whichever nav item or tab is active.
    // On first render the indicators jump without transition; after that
    // the .pacey-indicator-ready class enables smooth sliding.
    const tabIndicator = $('#pacey-tab-indicator');
    const navIndicator = $('#pacey-nav-indicator');
    let indicatorsReady = false;

    function positionIndicators() {
        // Mobile tab bar indicator — match the active tab item's rect
        if (tabIndicator) {
            const activeTab = document.querySelector('.pacey-tab-item.active');
            if (activeTab) {
                const tabRect = activeTab.getBoundingClientRect();
                const barRect = activeTab.parentElement.getBoundingClientRect();
                tabIndicator.style.left = `${tabRect.left - barRect.left}px`;
                tabIndicator.style.top = `${tabRect.top - barRect.top}px`;
                tabIndicator.style.width = `${tabRect.width}px`;
                tabIndicator.style.height = `${tabRect.height}px`;
            }
        }
        // Sidebar nav indicator — match the active nav item's rect
        if (navIndicator) {
            const activeNav = document.querySelector('.pacey-nav-item.active');
            if (activeNav) {
                const navRect = activeNav.getBoundingClientRect();
                const parentRect = activeNav.parentElement.getBoundingClientRect();
                navIndicator.style.left = `${navRect.left - parentRect.left}px`;
                navIndicator.style.top = `${navRect.top - parentRect.top}px`;
                navIndicator.style.width = `${navRect.width}px`;
                navIndicator.style.height = `${navRect.height}px`;
            }
        }
        // Enable transitions after the first positioning so the indicator
        // doesn't slide in from the top-left on initial load
        if (!indicatorsReady) {
            requestAnimationFrame(() => {
                tabIndicator?.classList.add('pacey-indicator-ready');
                navIndicator?.classList.add('pacey-indicator-ready');
                indicatorsReady = true;
            });
        }
    }

    // Switching tabs swaps one sheet on the board for another: the old sheet
    // fades out with a slight rise and the new one settles in from just below.
    // Only the sheets themselves are animated — never a view transition, which
    // snapshots the whole screen: Safari drops the floating tab bar from that
    // picture, so the bar seemed to vanish on every tab change. Runners who
    // prefer reduced motion keep the instant swap.
    const PAGE_OUT_MS = 140;
    const PAGE_IN_MS = 240;
    let pageAnimations = [];
    let pendingTab = null;         // { page, hash, timer } while the old sheet fades out

    function visiblePageName() {
        const visible = document.querySelector('.pacey-page:not([hidden])');
        return visible ? visible.id.replace('pacey-page-', '') : null;
    }
    function canAnimatePages() {
        return typeof Element.prototype.animate === 'function' && !document.hidden
            && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    function clearPageAnimations() {
        pageAnimations.forEach(animation => animation.cancel());
        pageAnimations = [];
    }
    // The sheet is the page plus the call-to-action and footer below it. The
    // demo banner is shared by every page, so it stays put.
    function animateSheet(keyframes, options) {
        clearPageAnimations();
        pageAnimations = [...($('#pacey-content')?.children || [])]
            .filter(el => !el.hidden && el.id !== 'pacey-demo-banner' && el !== runFlight)
            .map(el => el.animate(keyframes, options));
    }
    function cancelPendingTab() {
        if (!pendingTab) return;
        clearTimeout(pendingTab.timer);
        pendingTab = null;
        clearPageAnimations();
        endRunFlight();
    }

    // Every way to another page goes through here — tabs, links, cards and
    // buttons — so they all leave and arrive the same way. The hash is a page
    // name or 'activities/<run id>'. onArrive runs once the new page is on
    // screen, which is the moment to scroll to something on it.
    let pageArrival = null;
    function goToPage(hash, onArrive = null) {
        if (pendingTab && pendingTab.hash === hash) return;
        cancelPendingTab();
        const page = hash.split('/')[0];
        if (page === hash && page === visiblePageName() && page === getPageFromHash()) {
            if (onArrive) onArrive();
            return;
        }
        const go = () => {
            pendingTab = null;
            pageArrival = onArrive;
            // The hash can already be right while another page is showing (a
            // redirect in navigateTo), and then no hashchange would follow.
            if (window.location.hash === `#${hash}`) showPageFromHash();
            else window.location.hash = hash;
        };
        if (page === visiblePageName() || !canAnimatePages()) { go(); return; }
        endRunFlight();
        markActiveNav(page);
        positionIndicators();
        animateSheet([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-0.25rem)' }],
            { duration: PAGE_OUT_MS, easing: 'ease-in', fill: 'forwards' });
        pendingTab = { page, hash, timer: setTimeout(go, PAGE_OUT_MS) };
    }

    // A run tapped in the overview's log travels to its place in the full
    // list: a copy of the row stays put while the old sheet fades, then glides
    // onto the real row as the new sheet settles. The copy lives inside
    // #pacey-content, so it passes under the tab bar.
    const RUN_FLIGHT_MS = 360;
    let runFlight = null;
    function endRunFlight() {
        if (runFlight) runFlight.remove();
        runFlight = null;
    }
    function liftRun(row) {
        const rect = row.getBoundingClientRect();
        runFlight = row.cloneNode(true);
        runFlight.removeAttribute('data-activity-id');
        runFlight.classList.add('pacey-activity-item--flight');
        runFlight.setAttribute('aria-hidden', 'true');
        runFlight.inert = true;
        runFlight.style.left = `${rect.left}px`;
        runFlight.style.top = `${rect.top}px`;
        runFlight.style.width = `${rect.width}px`;
        $('#pacey-content').appendChild(runFlight);
    }
    function landRun() {
        const copy = runFlight;
        if (!copy) return;
        const match = /^#activities\/(\d+)$/.exec(window.location.hash);
        const row = match && activitiesFull?.querySelector(`[data-activity-id="${match[1]}"]`);
        if (!row) { endRunFlight(); return; }
        const from = copy.getBoundingClientRect();
        const to = row.getBoundingClientRect();
        copy.animate([
            { transform: 'none', width: `${from.width}px` },
            { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px)`, width: `${to.width}px` },
        ], { duration: RUN_FLIGHT_MS, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' });
        // The real row stays out of sight until the copy is nearly on it.
        row.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], { duration: RUN_FLIGHT_MS });
        copy.animate([{ opacity: 1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }],
            { duration: RUN_FLIGHT_MS, fill: 'forwards' }).onfinish = () => {
            if (runFlight === copy) runFlight = null;
            copy.remove();
        };
    }

    // The old sheet fades BEFORE the hash changes, so everything that listens
    // for the hash (the plan loader, jumps to a pillar or a run) still finds
    // the new page on screen right away. The tab is marked at once: the pencil
    // ring answers the tap, not the end of the fade.
    $$('.pacey-tab-item[href], .pacey-nav-item[href]').forEach(item => {
        item.addEventListener('click', (e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            const page = item.getAttribute('href').replace('#', '');
            const hadPending = Boolean(pendingTab);
            if (hadPending && (pendingTab.page === page || page === visiblePageName())) {
                // Tapped twice, or back to the page that has not left yet —
                // neither counts as a re-tap of the active tab (a refresh).
                e.preventDefault();
                e.stopImmediatePropagation();
                if (pendingTab.page === page) return;
                cancelPendingTab();
                markActiveNav(page);
                positionIndicators();
                return;
            }
            cancelPendingTab();
            if (page === visiblePageName() || !canAnimatePages()) return;
            e.preventDefault();
            goToPage(page);
        });
    });

    // Links inside the pages (a run in the log, "Race Readiness", the insight's
    // call to action). Tabs and sidebar items have their own handler above.
    document.addEventListener('click', (e) => {
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const link = e.target.closest('a[href^="#"]');
        if (!link || link.matches('.pacey-tab-item, .pacey-nav-item')) return;
        const hash = link.getAttribute('href').slice(1);
        if (!/^(overview|activities|readiness|plan)(\/\d+)?$/.test(hash)) return;
        e.preventDefault();
        if (pendingTab && pendingTab.hash === hash) return;
        goToPage(hash);
        const row = link.closest('.pacey-activity-item');
        if (row && pendingTab && hash.includes('/')) liftRun(row);
    });

    // Put the page named by the hash on screen and settle it in.
    function showPageFromHash() {
        cancelPendingTab();
        clearPageAnimations();
        const previousPage = visiblePageName();
        navigateTo(getPageFromHash());
        const onArrive = pageArrival;
        pageArrival = null;
        if (onArrive) onArrive();
        if (previousPage === visiblePageName() || !canAnimatePages()) { endRunFlight(); return; }
        landRun();
        animateSheet([{ opacity: 0, transform: 'translateY(0.5rem)' }, { opacity: 1, transform: 'none' }],
            { duration: PAGE_IN_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    }
    window.addEventListener('hashchange', showPageFromHash);

    // Re-tap active tab scrolls to top — when the user taps the tab that
    // is already active, the hash doesn't change so hashchange never fires.
    // This click listener detects that case and scrolls to the top of the
    // page so the user can quickly get back to the start of a long page.
    $$('.pacey-tab-item[href]').forEach(item => {
        item.addEventListener('click', (e) => {
            const targetPage = item.getAttribute('href').replace('#', '');
            const currentPage = getPageFromHash();
            // Only act when the tapped tab is already the active page. If it's
            // a different page, let the normal hashchange flow handle it.
            if (targetPage !== currentPage) return;
            e.preventDefault();
            // Same page: tap once to scroll to the top, and tap again once
            // you're already there to reload. Home-screen (standalone) PWAs
            // have no browser chrome and no pull-to-refresh, so this gives
            // them a refresh path that Safari users also get for free.
            if (window.scrollY > 4) {
                window.scrollTo({ top: 0, behavior: 'smooth' });
            } else {
                // Play the refresh animation before reloading so the refresh
                // reads as deliberate instead of a white blink.
                playRefreshAnimation(() => {
                    clearClientPlanCache();
                    window.location.reload();
                });
            }
        });
    });

    // =========================================================================
    // Refresh paths for home-screen (standalone) web apps
    // =========================================================================
    // iOS strips Safari's pull-to-refresh and the reload button when a site
    // is added to the Home Screen. Everything below fills that gap; Safari
    // keeps its own native mechanisms, so the pull gesture is standalone-only.
    const isStandalone = window.navigator.standalone === true
        || window.matchMedia('(display-mode: standalone)').matches;

    // --- Refresh animation ---
    // A quick "pull down and spring back" dip of the page CONTENT (not the
    // fixed chrome — the tab bar and FAB stay put, like Safari's pull), so a
    // refresh reads as deliberate. The callback (a reload) fires once the
    // spring-back settles.
    const refreshSurface = $('#pacey-content') || document.documentElement;

    // Spinner shown while a refresh is in flight (tab re-tap) or while the
    // page is pulled past the trigger point (standalone gesture).
    const refreshSpinner = document.createElement('div');
    refreshSpinner.className = 'pacey-refresh-spinner';
    refreshSpinner.setAttribute('aria-hidden', 'true');
    const tabRing = $('#pacey-tabbar .pacey-tab-sketch');
    if (tabRing) {
        const ring = tabRing.cloneNode(true);
        ring.removeAttribute('class');
        const path = ring.querySelector('path');
        path.removeAttribute('class');
        path.setAttribute('d', path.getAttribute('d') + ' Z');
        refreshSpinner.appendChild(ring);
    }
    document.body.appendChild(refreshSpinner);
    function showRefreshSpinner(on, progress = 1, distance = 56) {
        refreshSpinner.style.setProperty('--pacey-pull-offset', String(100 * (1 - progress)));
        // Slide in from above the viewport, keeping the entire ring in the pull gap.
        refreshSpinner.style.top = Math.min(10, distance - refreshSpinner.offsetHeight) + 'px';
        refreshSpinner.classList.toggle('pacey-refresh-spinner--visible', on);
        refreshSpinner.classList.toggle('pacey-refresh-spinner--loading', on && refreshAnimating);
    }

    let refreshAnimating = false;

    // A user-initiated refresh should actually re-pull the plan (the server
    // serves its own persistent cache cheaply), not hand back the 24h client
    // copy — otherwise a run finished today never shows up until tomorrow.
    function clearClientPlanCache() {
        // Ephemeral demo — a refresh must not evict the account's plan cache.
        if (demoEphemeral) return;
        try { localStorage.removeItem('pacey_coach_plan_cache_v5'); } catch (e) { /* ignore */ }
    }

    function playRefreshAnimation(done) {
        if (refreshAnimating) return;
        refreshAnimating = true;
        refreshSurface.style.transition = 'transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)';
        refreshSurface.style.transform = 'translateY(56px)';
        setTimeout(() => {
            showRefreshSpinner(true);
            // Keep the reveal open until reload so the ring stays above the content.
            setTimeout(done, 220);
        }, 300);
    }

    // --- Pull-to-refresh (standalone only) ---
    // A rubber-band pull at the top of the page, matching how Safari feels:
    // drag the page down with damping, and reload if released past a
    // threshold. The page itself is the indicator — no extra UI.
    if (isStandalone) {
        const PULL_TRIGGER_PX = 80;   // release past this to reload
        const PULL_MAX_PX = 140;      // clamp so the page can't be dragged away
        let pullStartY = null;
        let pullActive = false;
        let pullDistance = 0;

        const endPull = (event) => {
            if (!pullActive) { pullStartY = null; return; }
            const shouldReload = event?.type === 'touchend' && pullActive && pullDistance >= PULL_TRIGGER_PX;
            pullStartY = null;
            pullActive = false;
            pullDistance = 0;
            // Spring back, then reload so the animation isn't cut short.
            refreshSurface.style.transition = 'transform 0.25s ease-out';
            refreshSurface.style.transform = shouldReload ? 'translateY(56px)' : 'translateY(0)';
            if (shouldReload) {
                refreshAnimating = true;
                showRefreshSpinner(true);
                clearClientPlanCache();
                setTimeout(() => window.location.reload(), 260);
            } else {
                showRefreshSpinner(false);
            }
        };

        window.addEventListener('touchstart', (e) => {
            if (refreshAnimating || e.touches.length !== 1 || window.scrollY > 0) return;
            pullStartY = e.touches[0].clientY;
            pullActive = false;
            pullDistance = 0;
        }, { passive: true });

        window.addEventListener('touchmove', (e) => {
            if (pullStartY === null) return;
            const dy = e.touches[0].clientY - pullStartY;
            if (dy <= 0 || window.scrollY > 0) {
                if (pullActive) endPull();
                pullStartY = null;
                return;
            }
            pullActive = true;
            // Damped so the drag gets progressively harder, like Safari's.
            pullDistance = Math.min(PULL_MAX_PX, Math.pow(dy, 0.85));
            showRefreshSpinner(true, Math.min(1, pullDistance / PULL_TRIGGER_PX), pullDistance);
            refreshSurface.style.transition = 'none';
            refreshSurface.style.transform = `translateY(${pullDistance}px)`;
            if (e.cancelable) e.preventDefault();
        }, { passive: false });

        window.addEventListener('touchend', endPull, { passive: true });
        window.addEventListener('touchcancel', endPull, { passive: true });
    }

    // --- Refresh on resume (after a long gap) ---
    // Coming back to the app after it's been backgrounded for a while (e.g.
    // after finishing a run) should show fresh data without a manual reload.
    // Short app-switches are ignored so we don't refetch constantly, and the
    // reload is skipped while onboarding/login is on screen so it can't wipe
    // a half-finished form.
    const RESUME_REFRESH_MS = 10 * 60 * 1000;
    let backgroundedAt = null;
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            backgroundedAt = Date.now();
            return;
        }
        const gap = backgroundedAt ? Date.now() - backgroundedAt : 0;
        backgroundedAt = null;
        if (gap < RESUME_REFRESH_MS) return;
        const dashboard = $('#pacey-dashboard-screen');
        if (dashboard && !dashboard.hidden) window.location.reload();
    });

    // Reposition indicators on viewport resize — the tab bar and sidebar
    // nav item dimensions change across breakpoints, so the indicators
    // need to follow. Debounced via requestAnimationFrame to avoid
    // excessive calls during drag-resize.
    let resizeRaf = null;
    window.addEventListener('resize', () => {
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
            positionIndicators();
            resizeRaf = null;
        });
    });

    // Scroll-direction handler — drives two scroll-aware UI behaviours:
    //   1. The mobile tab bar slides down below the bottom edge when the
    //      user scrolls down and slides back up when they scroll up.
    //   2. The demo banner collapses into a slim "Demo Mode · Connect"
    //      pill when scrolling down and recovers to the full banner when
    //      scrolling up. Both are toggled by adding/removing a single
    //      modifier class so the CSS transitions handle the animation.
    //
    // Implementation follows the industry-standard pattern used by
    // Safari-style scroll-to-hide bars: deltas ACCUMULATE in the current
    // direction and only commit past a threshold. This reacts to intent,
    // not every pixel — a trackpad's jittery micro-scrolls and Safari's
    // momentum tail (where the delta sign wobbles frame to frame) can't
    // flip the state. The accumulator resets on direction change and at
    // the top of the page, and the first scroll event is ignored so
    // scroll restoration doesn't read as a jump.
    const SCROLL_COMMIT_PX = 24;   // accumulated px before committing a hide/show
    const SCROLL_TOP_PX = 24;      // always visible within this distance from top
    // Always visible within this distance from the bottom. Matches the
    // mobile content's padding-bottom (7rem ≈ 112px) so the tab bar
    // reappears just as the user enters the padded zone, keeping the
    // gap justified instead of leaving empty space below content.
    const SCROLL_BOTTOM_PX = 120;
    let lastScrollY = window.scrollY;
    let scrollDir = 'up';          // currently applied direction
    let scrollAccum = 0;           // accumulated px in the candidate direction
    let scrollTicking = false;
    let firstScroll = true;
    function updateScrollDirection() {
        const currentY = window.scrollY;
        const delta = currentY - lastScrollY;

        // Demo banner slim — shrink to the compact pill once the user has
        // scrolled away from the top, and expand back when they return.
        //
        // This used to key off #pacey-content's rect.top (i.e. the banner
        // reaching its sticky position). That worked while the site header
        // sat above the content, because the content only reached the top
        // after scrolling past the header. The header has since been removed
        // for the Pacey app, so the content now starts at the very top of the
        // page and that signal is permanently true — the banner shrank on
        // load and never expanded. The scroll offset is the right signal now.
        //
        // Reading the banner's own rect is still avoided: its height changes
        // when it shrinks, which shifts the content below it and can cause an
        // expand/shrink flicker loop.
        const banner = $('#pacey-demo-banner');
        if (banner && !banner.hidden) {
            const range = document.documentElement.scrollHeight - window.innerHeight;
            const away = range > 0 && currentY > 64 && currentY >= range * 0.4;
            banner.classList.toggle('pacey-demo-banner--away', away);
            banner.inert = away;
            const isSlim = banner.classList.contains('pacey-demo-banner--slim');
            if (!isSlim && currentY > 64) {
                banner.classList.add('pacey-demo-banner--slim');
            } else if (isSlim && currentY < 16) {
                banner.classList.remove('pacey-demo-banner--slim');
            }
        }

        // Ignore the very first scroll event so scroll restoration on
        // page load doesn't register as a downward jump.
        if (firstScroll) {
            firstScroll = false;
            lastScrollY = currentY;
            scrollTicking = false;
            return;
        }

        // Always visible near the top — reset to "up" (shown) state.
        if (currentY <= SCROLL_TOP_PX) {
            scrollAccum = 0;
            if (scrollDir !== 'up') {
                scrollDir = 'up';
                applyScrollDirection(false);
            }
            lastScrollY = currentY;
            scrollTicking = false;
            return;
        }

        // Always visible near the bottom — the content has a large
        // padding-bottom on mobile to clear the floating tab bar. If the
        // tab bar is hidden (from scrolling down) but the user reaches
        // the bottom, that padding becomes a huge empty gap. Forcing the
        // tab bar to show near the bottom keeps the padding justified and
        // gives the user navigation options after finishing the page.
        const scrollHeight = document.documentElement.scrollHeight;
        const viewportHeight = window.innerHeight;
        const distanceFromBottom = scrollHeight - currentY - viewportHeight;
        if (distanceFromBottom <= SCROLL_BOTTOM_PX) {
            scrollAccum = 0;
            if (scrollDir !== 'up') {
                scrollDir = 'up';
                applyScrollDirection(false);
            }
            lastScrollY = currentY;
            scrollTicking = false;
            return;
        }

        // Determine the candidate direction from this frame's delta.
        // If it matches the current direction, accumulate; if it flips,
        // reset the accumulator to this delta (starting fresh in the new
        // direction). Near-zero deltas (momentum tail) don't accumulate
        // or reset — they're just noise.
        if (Math.abs(delta) < 1) {
            // Noise — don't touch the accumulator
        } else if (delta > 0) {
            // Scrolling down
            if (scrollDir === 'down') {
                scrollAccum += delta;
            } else {
                // Direction change candidate — reset accumulator
                scrollAccum = delta;
            }
        } else {
            // Scrolling up
            if (scrollDir === 'up') {
                scrollAccum += delta; // delta is negative, so this accumulates upward
            } else {
                scrollAccum = delta;
            }
        }

        // Commit a direction change only when the accumulated movement
        // in the candidate direction clears the threshold. This is the
        // key to preventing flicker: one deliberate scroll flick hides,
        // but jitter around zero does nothing.
        if (scrollDir === 'up' && scrollAccum >= SCROLL_COMMIT_PX) {
            scrollDir = 'down';
            applyScrollDirection(true);
        } else if (scrollDir === 'down' && scrollAccum <= -SCROLL_COMMIT_PX) {
            scrollDir = 'up';
            applyScrollDirection(false);
        }

        lastScrollY = currentY;
        scrollTicking = false;
    }

    // Apply the scroll direction to the DOM — toggles the tab bar hide
    // class only. The demo banner slim state is handled separately in
    // updateScrollDirection based on whether the banner has reached its
    // sticky position at the top of the viewport, not on scroll direction.
    function applyScrollDirection(hide) {
        const tabbar = $('#pacey-tabbar');
        if (tabbar) tabbar.classList.toggle('pacey-tabbar--hidden', hide);
    }

    window.addEventListener('scroll', () => {
        if (!scrollTicking) {
            scrollTicking = true;
            requestAnimationFrame(updateScrollDirection);
        }
    }, { passive: true });

    // Initial route
    navigateTo(getPageFromHash());

    // =========================================================================
    // Demo mode — mock Garmin-format data
    // =========================================================================

    // Demo trail runs: weekend hill sessions, slower on the clock and heavy on
    // climbing. They show in the activity list with the Trail tag and as the
    // green caps on Weekly Mileage, and nowhere else — the same split the
    // live data gets.
    const MOCK_TRAIL_RUNS = [
        { daysAgo: 2, name: 'Hill Trail Loop', dist: 11.4, pace: 465, hr: 151, elev: 540 },
        { daysAgo: 9, name: 'Ridge Trail Run', dist: 14.2, pace: 480, hr: 149, elev: 690 },
        { daysAgo: 16, name: 'Forest Trail Hills', dist: 9.8, pace: 455, hr: 153, elev: 410 },
        { daysAgo: 23, name: 'Trail Long Run', dist: 12.6, pace: 495, hr: 150, elev: 760 },
        { daysAgo: 37, name: 'Forest Trail Easy', dist: 8.4, pace: 470, hr: 146, elev: 320 },
        { daysAgo: 51, name: 'Ridge Trail Run', dist: 6.2, pace: 460, hr: 148, elev: 280 },
    ];

    function mockTrailDate(t) {
        const d = demoClockNow();
        d.setDate(d.getDate() - t.daysAgo);
        d.setHours(7, 10, 0, 0);
        return d;
    }

    function generateMockActivities() {
        const now = demoClockNow();
        const activities = [];
        // Training types cycle through 5 patterns aligned with the names and
        // distances arrays below. Paces are in sec/km, calibrated for a 1:50:00
        // half marathon goal (~5:13/km race pace). Most runs are easy/long
        // pace with occasional tempo and interval sessions — a realistic
        // weekly mix rather than everything at speedwork pace.
        const types = [
            // run_tag is hardcoded per mock type — demo mode has no server to
            // run the classifier, so the tag is stamped at generation time
            { type: 'running', icon: 'RUN', basePace: 400, baseHR: 145, cadence: 168, maxPaceRatio: 1.08, anaerobic: 0.5, tag: 'Easy' },  // Easy 6:40/km
            { type: 'running', icon: 'RUN', basePace: 390, baseHR: 149, cadence: 166, maxPaceRatio: 1.1, anaerobic: 0.6, tag: 'LSD' },  // Long 6:30/km
            { type: 'running', icon: 'RUN', basePace: 350, baseHR: 158, cadence: 172, maxPaceRatio: 1.12, anaerobic: 1.6, tag: 'Speedwork' },  // Tempo 5:50/km
            { type: 'running', icon: 'RUN', basePace: 300, baseHR: 166, cadence: 176, maxPaceRatio: 1.3, anaerobic: 2.5, tag: 'Speedwork' },  // Interval 5:00/km
            { type: 'running', icon: 'RUN', basePace: 430, baseHR: 138, cadence: 164, maxPaceRatio: 1.1, anaerobic: 0.4, tag: 'Recovery' }, // Recovery 7:10/km
        ];

        // Distances aligned to the type cycle: easy 6-9km, long 16-21km,
        // tempo 9-11km, interval 5-7km, recovery 4-6km
        const distances = [7.0, 18.0, 10.0, 6.0, 5.0,
                          8.5, 21.1, 11.0, 7.0, 4.5,
                          6.5, 16.0, 9.5, 6.5, 5.5,
                          8.0, 20.0, 10.5, 5.5, 4.0];
        // Names aligned to the type cycle (easy, long, tempo, interval, recovery)
        const names = [
            'Easy Morning Run', 'Weekend Long Run', 'Tempo Session', 'Interval 400s', 'Recovery Jog',
            'Lunch Run', 'Long Run Sunday', 'Threshold 3x2km', 'Hill Repeats', 'Road Recovery',
            'Park Loop Easy', 'Long Slow Distance', 'Progressive Tempo', 'Fartlek Session', 'Shakeout Run',
            'Evening Easy', 'Long Run Steady', 'Mid-Distance Steady', 'Speed 800s', 'Pre-Race Easy'
        ];

        // Long runs stay at an easy effort. The demo goal pace is faster than
        // the current training, so these runs are not labeled race-pace work.

        // Realistic weekly run schedule — 4 runs per week with rest days
        // between each. Pattern repeats every 7 days going back from today.
        // Day offsets within each week: Tue(1), Thu(3), Sat(5), Sun(6)
        // — Mon, Wed, Fri are rest days; only the weekend long run +
        // recovery are back to back.
        const weeklyOffsets = [1, 3, 5, 6];

        for (let i = 0; i < 20; i++) {
            const weekBack = Math.floor(i / weeklyOffsets.length);
            const dayInWeek = i % weeklyOffsets.length;
            const daysAgo = weekBack * 7 + weeklyOffsets[dayInWeek];
            const d = new Date(now);
            d.setDate(d.getDate() - daysAgo);
            const t = types[i % types.length];
            const basePace = t.basePace;
            const baseHR = t.baseHR;
            const anaerobic = t.anaerobic;
            const dist = distances[i];
            const durMin = (dist * (basePace + (Math.random() - 0.5) * 40)) / 60;
            const paceMs = 1000 / (basePace + (Math.random() - 0.5) * 30);
            const hr = Math.round(baseHR + (Math.random() - 0.5) * 20);
            const maxHr = Math.round(hr + 15 + Math.random() * 15);
            const elev = Math.round(dist * (Math.random() * 12 + 2));

            const cad = Math.round(t.cadence + (Math.random() - 0.5) * 10);
            const elapsedMin = durMin + Math.random() * 8;

            // Build in API response format (matching /race-goal/activities endpoint)
            activities.push({
                id: 20000000 + i,
                name: tr(names[i]),
                type: t.type,
                start_time: d.toISOString().replace('T', ' ').slice(0, 19),
                distance: parseFloat(dist.toFixed(2)),        // km
                duration: parseFloat(durMin.toFixed(1)),       // minutes
                avg_pace: parseFloat(paceMs.toFixed(2)),       // m/s
                max_pace: parseFloat((paceMs * t.maxPaceRatio).toFixed(2)), // m/s — for speed ratio signal
                avg_hr: hr,
                max_hr: maxHr,
                calories: Math.round(durMin * (7 + Math.random() * 3)),
                elevation_gain: parseFloat(elev.toFixed(1)),
                training_effect: parseFloat((2 + Math.random() * 2.5).toFixed(1)),
                anaerobic_training_effect: anaerobic, // feeds the anaerobic signal
                avg_cadence: cad,
                run_tag: t.tag, // hardcoded tag for demo mode (no server classifier)
                elapsed_duration: parseFloat(elapsedMin.toFixed(1)), // minutes
                duration_sec: Math.round(durMin * 60),
                elapsed_sec: Math.round(elapsedMin * 60),
            });
        }

        // Trail runs join the list in date order (see MOCK_TRAIL_RUNS)
        MOCK_TRAIL_RUNS.forEach((t, k) => {
            const durMin = t.dist * t.pace / 60;
            const paceMs = 1000 / t.pace;
            activities.push({
                id: 21000000 + k,
                name: tr(t.name),
                type: 'trail_running',
                start_time: mockTrailDate(t).toISOString().replace('T', ' ').slice(0, 19),
                distance: t.dist,
                duration: parseFloat(durMin.toFixed(1)),
                avg_pace: parseFloat(paceMs.toFixed(2)),
                max_pace: parseFloat((paceMs * 1.4).toFixed(2)),
                avg_hr: t.hr,
                max_hr: t.hr + 22,
                calories: Math.round(durMin * 9.5),
                elevation_gain: t.elev,
                training_effect: 3.4,
                anaerobic_training_effect: 0.8,
                avg_cadence: 158,
                run_tag: 'Trail',
                elapsed_duration: parseFloat((durMin + 9).toFixed(1)),
                duration_sec: Math.round(durMin * 60),
                elapsed_sec: Math.round((durMin + 9) * 60),
            });
        });
        activities.sort((a, b) => (b.start_time || '').localeCompare(a.start_time || ''));

        // No race activity: the demo's goal race is still ahead, so there is no
        // finished race for the activity list or recap to describe. The course preview is from the previous edition.
        return activities;
    }

    function getMockMetrics() {
        return {
            vo2max: 52, vo2max_date: '2026-12-08',
            fitness_age: 25,
            training_readiness_score: 72, training_readiness_level: 'MODERATE',
            recovery_time_hrs: 18,
            hrv_status: 'BALANCED', hrv_last_night_avg: 34, hrv_weekly_avg: 31,
            resting_hr: 48,
            body_battery: 72,
            sleep_score: 81,
            stress_level: 28,
            weekly_distance: 38, weekly_duration: 3.2, weekly_runs: 5,
            total_activities: 187,
            device_name: 'Forerunner 165',
            // Today's date in ISO format — the label's fallback when no sync time
            metrics_date: localDateIso(),
            // When the watch last uploaded to Garmin — what the vitals label
            // actually shows. An hour ago reads like a freshly synced watch.
            synced_at: new Date(DEMO_SNAPSHOT_DATE.getTime() - 60 * 60 * 1000).toISOString(),
            // Pacey's own fetch time — diagnostics only, never shown
            fetched_at: DEMO_SNAPSHOT_DATE.toISOString(),
        };
    }

    // 60 days of mock body trends in the same shape metrics.trends uses:
    // date-sorted [YYYY-MM-DD, value] pairs. Deterministic (sine "noise", no
    // Math.random) so the demo reads the same on every visit. The story: a
    // hard block three weeks ago dents recovery, then it rebounds past normal
    // while VO2 max and endurance creep up. Last values match the demo vitals
    // tiles (HRV 34, resting HR 48, sleep 81, VO2 max 52).
    function getMockBodyTrends() {
        const DAYS = 60;
        const end = demoClockNow();
        const days = Array.from({ length: DAYS }, (_, i) => {
            const d = new Date(end);
            d.setDate(d.getDate() - (DAYS - 1 - i));
            return localDateIso(d);
        });
        const wobble = (i, a, b) => Math.sin(i * a) * 0.6 + Math.sin(i * b + 1.3) * 0.4;
        // 0 → 1 → 0 bump centred on the hard block (days ~36–44 of 60)
        const strain = (i) => Math.max(0, 1 - Math.abs(i - 40) / 6);
        const last = DAYS - 1;
        const hrv = [], rhr = [], sleep = [], vo2 = [], endurance = [];
        days.forEach((day, i) => {
            const t = i / last;
            const tail = i === last;
            hrv.push([day, tail ? 34 : Math.round(30 + t * 3 + wobble(i, 0.9, 2.3) * 2.2 - strain(i) * 6)]);
            rhr.push([day, tail ? 48 : Math.round(50 - t * 1.5 + wobble(i, 1.1, 1.7) * 1.2 + strain(i) * 4)]);
            // Garmin skips sleep on nights the watch is off — leave two gaps
            if (i !== 12 && i !== 27) {
                sleep.push([day, tail ? 81 : Math.round(76 + t * 3 + wobble(i, 1.3, 2.9) * 6 - strain(i) * 12)]);
            }
            // VO2 max updates in steps after qualifying runs, not daily
            if (i % 4 === 0 || tail) {
                vo2.push([day, tail ? 52 : Math.round((49.4 + t * 2.6 + Math.sin(i) * 0.2) * 10) / 10]);
            }
            endurance.push([day, Math.round(5620 + t * 540 + wobble(i, 0.7, 1.9) * 25 - strain(i) * 40)]);
        });
        return { hrv, resting_hr: rhr, sleep_score: sleep, vo2max: vo2, endurance_score: endurance };
    }

    // Generate 12 weeks of mock weekly mileage data matching the
    // /weekly-mileage endpoint format: {week_start, mileage_km, run_count}
    // Shows a progressive training build toward a half marathon peak
    function getMockWeeklyMileage() {
        const today = demoClockNow();
        // Start from the Monday of 11 weeks ago (12 weeks total including current week)
        // getDay() returns 0=Sunday..6=Saturday; convert to 0=Monday..6=Sunday
        const daysSinceMonday = (today.getDay() + 6) % 7;
        const startMonday = new Date(today);
        startMonday.setDate(today.getDate() - daysSinceMonday - 11 * 7);
        const weekDistances = [18.5, 22.0, 25.3, 28.0, 24.5, 31.2, 33.0, 29.8, 35.5, 38.0, 36.2, 22.0];
        const weekRuns =      [3,    4,    4,    4,    3,    5,    5,    4,    5,    5,    4,    3];
        const weeks = [];
        for (let i = 0; i < 12; i++) {
            const monday = new Date(startMonday);
            monday.setDate(startMonday.getDate() + i * 7);
            // Trail km for the week, from the same demo trail runs the list shows
            // (compared from midnight: startMonday carries today's clock time)
            const weekStart = new Date(monday);
            weekStart.setHours(0, 0, 0, 0);
            const nextMonday = new Date(weekStart);
            nextMonday.setDate(weekStart.getDate() + 7);
            const trailKm = MOCK_TRAIL_RUNS
                .filter(t => { const d = mockTrailDate(t); return d >= weekStart && d < nextMonday; })
                .reduce((sum, t) => sum + t.dist, 0);
            weeks.push({
                week_start: monday.toISOString().slice(0, 10),
                mileage_km: weekDistances[i],
                run_count: weekRuns[i],
                trail_km: Math.round(trailKm * 10) / 10,
            });
        }
        return weeks;
    }

    // Mock radar: flat format matching /race-goal/radar endpoint
    // Mock radar data in AI radar format — dimensions array with 0-10 scores
    // Uses strengths/gaps format matching the updated AI prompt
    function getMockRadarData() {
        return getMockPillars();
    }

    // Mock pillars: dimensions format matching /race-goal/ai-radar endpoint
    // Scores on 0-10 scale, integers only per the AI prompt's scoring rules.
    // Mock data is calibrated to the demo race goal (Twincity Marathon 2027
    // Half Marathon, 1:50:00, ~5:13/km goal pace, 35km/week, VO2max 52) and references paces, HR,
    // cadence, and distances from generateMockActivities(). Writing style
    // matches the renewed AI prompt: coach-like, no jargon, one HR form per
    // sentence, strengths/gaps follow the plain-words-then-proof structure.
    function getMockPillars() {
        // Shared with the landing's sample previews via pacey-sample.js —
        // returned as a copy so callers can annotate without mutating the
        // module's canonical fixture.
        return JSON.parse(JSON.stringify(window.PACEY_SAMPLE.pillars));
    }

    // Mock overall insight — the coach's top-level assessment that synthesizes
    // across all six dimensions into a single narrative. Unlike the per-pillar
    // insights, this does not focus on one dimension but tells the runner where
    // they stand overall, what their biggest strength is, what their biggest
    // gap is, and what to focus on next. Calibrated to the demo race goal
    // (Twincity Marathon 2027 Half Marathon, 1:50:00, 35km/week, VO2max 52).
    function getMockOverallInsight() {
        return {
            // Overall verdict — a short label that summarises readiness
            verdict: 'On track, with work to do',
            // Overall readiness score — average of the six dimension scores
            score: 6,
            // Summary paragraph — the coach's opening assessment. Kept to two
            // or three sentences: the verdict, why the gap is closeable, and the
            // list of what has to change. The pillar cards carry the detail.
            summary: 'You have the distance for a 1:50 half marathon. Holding goal pace late in the race is the next test.',
            // Key takeaways — the single biggest strength and biggest gap
            topStrength: {
                label: 'Aerobic Endurance',
                note: 'A 38 km week and a 21 km long run give you the endurance for race day.',
            },
            topGap: {
                label: 'Lactate Threshold',
                note: 'Your threshold blocks are still too short to show how well you hold pace as you tire.',
            },
            // What to focus on next — the single most impactful action
            focus: 'Gradually extend the time you spend at threshold in your next few tempo sessions.',
        };
    }

    // Mock race recap — the coach's read on a finished race, for demo mode. The
    // real one is written by the race-recap action on the backend from the target,
    // the result, the uploaded course and the runner's own recent sessions; this
    // stands in for it because demo mode makes no API calls. The current demo
    // race is ahead, so this historical recap is not part of its scenario.
    //
    // Kept deliberately plain, matching what the real prompt now asks for: it
    // credits the training by kind rather than reciting sessions and figures, and
    // closes on the race without prescribing anything — the race is the end of the
    // plan, so advice about "the next block" would be advice about a block that
    // does not exist.
    function getMockRaceRecap() {
        return 'This demo race is still ahead, so there is no result to recap yet.';
    }

    // No mock race history: the demo's race is still ahead, so nothing has been
    // archived and the past-races entrance stays hidden. Archiving only happens
    // when a goal is replaced, which has not happened for this runner yet.

    // Start demo mode — used as the default landing and after logout
    // persist:false runs the showcase in memory only — used by the landing's
    // "Try the demo" when a saved account sits in this browser. Everything
    // still works, but nothing the demo does may touch that account's stored
    // session, goal, mode, reference, course or prefs.
    function startDemoMode({ persist = true } = {}) {
        sessionToken = 'demo';
        demoEphemeral = !persist;
        displayName = tr('Demo Runner');
        raceGoal = {
            race_name: 'Twincity Marathon 2027',
            purpose: 'Half Marathon',
            distance: 21.1,
            distance_unit: 'km',
            time_target: '01:50:00',
            // Still ahead, so the demo lands on Race Readiness rather than the
            // recap — the countdown, the radar and the plan are what there is to
            // show. Hardcoded rather than "today" for exactly that reason: a
            // pre-race demo needs a date that is genuinely in the future.
            race_date: '2027-01-24',
            training_started_at: '2026-11-02T12:00:00Z',
            weekly_mileage: '35',
            mileage_unit: 'km',
            gender: 'male',
            age: '30',
        };
        if (persist) {
            localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
            localStorage.setItem('pacey_session_token', 'demo');
        }
        window.__demoMode = true;
        // Show demo CTAs across all pages
        const demoCta = $('#pacey-demo-cta');
        if (demoCta) demoCta.hidden = false;
        // Use the previous Putrajaya edition as a historical course preview.
        loadDemoCourse();
        showDashboard();
    }

    // =========================================================================
    // Login (modal form submission)
    // =========================================================================

    function setLoginButtonLabel(label) {
        const text = loginBtn && loginBtn.querySelector('.pacey-btn-text');
        if (text) text.textContent = label;
    }

    /**
     * Lock the credential fields while a two-factor code is pending.
     *
     * Disabled rather than merely hidden: a `required` input that is not
     * rendered still blocks submission in browsers ("An invalid form control is
     * not focusable"), and `disabled` bars it from validation while keeping the
     * value the second step needs.
     */
    function setLoginFieldsLocked(locked) {
        ['#pacey-email', '#pacey-password'].forEach((sel) => {
            const field = $(sel);
            if (field) field.disabled = locked;
        });
    }

    function setLoginRequestPending(pending) {
        loginRequestPending = pending;
        setModalControlsDisabled(loginModal, pending);
        // The credential fields remain locked after a successful first pass
        // while the runner enters the Garmin two-factor code.
        if (!pending && mfaToken) setLoginFieldsLocked(true);
    }

    function showMfaStep(token, email) {
        mfaToken = token;
        mfaEmail = email;
        const step = $('#pacey-mfa-step');
        if (step) step.hidden = false;
        setLoginFieldsLocked(true);
        setLoginButtonLabel(tr('Verify code'));
        const code = $('#pacey-mfa-code');
        if (code) code.focus();
    }

    function resetMfaStep() {
        mfaToken = '';
        mfaEmail = '';
        const step = $('#pacey-mfa-step');
        if (step) step.hidden = true;
        const code = $('#pacey-mfa-code');
        if (code) code.value = '';
        setLoginFieldsLocked(false);
        setLoginButtonLabel(tr('Connect Garmin'));
    }

    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        // A request already in flight owns the modal's values — ignore repeat
        // submissions rather than racing a second one.
        if (loginRequestPending) return;
        authError.hidden = true;
        setLoginRequestPending(true);
        setButtonLoading(loginBtn, true);
        const email = $('#pacey-email').value.trim();
        const password = $('#pacey-password').value;
        const mfaCode = $('#pacey-mfa-code') ? $('#pacey-mfa-code').value.trim() : '';
        // Second pass: send the code against the token Garmin handed back,
        // rather than the password again.
        const payload = mfaToken
            ? { email: mfaEmail, mfa_token: mfaToken, mfa_code: mfaCode }
            : { email, password };
        try {
            const resp = await fetch(`${API_BASE}/garmin-auth`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await resp.json();
            if (!resp.ok) {
                // Garmin wants a two-factor code — or the one just entered was
                // wrong. Either way this is not a failure to report, it is the
                // next step to show.
                if (data.mfa_required) {
                    const wasInMfa = !!mfaToken;
                    showMfaStep(data.mfa_token, email);
                    if (wasInMfa) {
                        authError.textContent = coach(data.error) || tr('That code did not work.');
                        authError.hidden = false;
                    }
                    return;
                }
                if (data.mfa_expired) resetMfaStep();
                // The server distinguishes the cases — bad credentials, a
                // locked account, Garmin's rate limit, its bot protection — so
                // its copy is used as-is.
                const msg = [data.error, data.detail]
                    .filter(s => typeof s === 'string' && s.trim())
                    .map(s => coach(s)).join(siteLang.isZh ? '' : ' ');
                authError.textContent = msg || tr('Could not sign in. Please try again.');
                authError.hidden = false;
                return;
            }
            resetMfaStep();
            sessionToken = data.session_token;
            // Signed in as a real account — an ephemeral demo ends here so the
            // account writes below (mode, reference, seeded caches) all land.
            demoEphemeral = false;
            displayName = data.display_name;
            profileImageUrl = data.profile_image_url || '';
            // Whoever used this browser before, start clean.
            clearAccountStorage();
            forgetAccountState();
            localStorage.setItem('pacey_session_token', sessionToken);
            // Cache profile data so the dashboard can render instantly on refresh
            localStorage.setItem('pacey_display_name', displayName || '');
            localStorage.setItem('pacey_profile_image_url', profileImageUrl);
            // Restore the persisted race goal BEFORE seeding caches — the
            // cache keys embed the goal fingerprint, so writing with a null
            // raceGoal produces a key that never matches a later read and the
            // cross-device seed is dead on arrival (every device falls back
            // to the network).
            if (data.has_race_goal && data.race_goal) {
                raceGoal = data.race_goal;
                localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
            } else {
                // No canonical goal — clear the demo goal demo mode seeded, or
                // the dashboard would render a race this account never set.
                raceGoal = null;
                localStorage.removeItem('pacey_race_goal');
            }
            // A persisted tombstone is a real login state, not a missing goal:
            // record it so the runner lands on the no-goal dashboard directly,
            // never on the reminder or onboarding.
            setGoalMode(data.goal_mode === 'no_goal' ? 'no_goal'
                : (data.has_race_goal && data.race_goal ? 'race' : ''));
            // The account swap also swaps the pacing baseline — the login
            // response's reference replaces whatever the previous account
            // (or the demo) left in the mirror, and an older backend that
            // omits the field still clears it: nothing may survive an
            // account change.
            setPaceReference(data.pace_reference || null);
            // A new account owns this session now — anything a suggestions
            // fetch could still deliver belonged to the previous one.
            invalidateGoalSuggestions();
            // Pre-seed the AI insights and coach plan caches from the server's
            // persistent store so a new device renders instantly without
            // waiting for expensive AI calls. The background refresh will
            // validate and update these if new activities exist.
            if (data.cached_ai_insights) {
                writeAICache(data.cached_ai_insights);
            }
            if (data.cached_coach_plan) {
                writeCoachCache(data.cached_coach_plan);
            }
            // Sync receipts when the login response carries them — older
            // responses may omit the field, which applyCoachSyncHistory
            // ignores safely.
            applyCoachSyncHistory(data);
            // Close modal and proceed — if the user has a persisted race goal
            // from a previous session, show a reminder popup so they can keep,
            // edit, or replace it. Otherwise go to onboarding as before.
            closeLoginModal();
            window.__demoMode = false;
            // A real session is set — settle the address on the everyday
            // /pacey URL. This canonicalises even a login completed inside
            // the demo: once authenticated, the runner is in the app.
            // (Helper is defined by the app shell's head script.)
            if (window.paceyCanonicalizeAppUrl) window.paceyCanonicalizeAppUrl();
            // Drop the demo course from memory (never from the server) so the
            // runner's own course can load in its place.
            resetCourseLocal(true);
            // A completed login is confirmed auth — release any course insight
            // that deferred while the session was unproven. After the reset so
            // no read is issued for a course this account doesn't own.
            courseAuthReady();
            if (data.has_race_goal && data.race_goal) {
                // Show the reminder popup instead of going straight to the
                // dashboard or onboarding — the user should consciously
                // decide whether to keep their old goal.
                showGoalReminderPopup(data.race_goal);
            } else if (data.goal_mode === 'no_goal') {
                // Explicit no-goal account — the dashboard's own note carries
                // the state, so no reminder or onboarding.
                showDashboard();
            } else {
                // New user or no persisted goal — genuine first-run
                // onboarding, the only flow that still uses the steps.
                openOnboardingScreen();
            }
        } catch (err) {
            // User-facing copy stays plain — the dev hint (which local server
            // to start) is logged to the console instead of shown to visitors.
            authError.textContent = tr('Could not reach Garmin. Please try again in a moment.');
            console.warn('Login request failed. Is the local server running? (bash start-dev.sh)', err);
            authError.hidden = false;
        } finally {
            setLoginRequestPending(false);
            setButtonLoading(loginBtn, false);
        }
    });

    // =========================================================================
    // Onboarding
    // =========================================================================

    // Build the onboarding POST body from the race-goal form fields.
    function buildOnboardingBody() {
        const h = $('#pacey-time-h').value || '0';
        const m = $('#pacey-time-m').value || '00';
        const s = $('#pacey-time-s').value || '00';
        const timeTarget = `${h.padStart(2, '0')}:${m.padStart(2, '0')}:${s.padStart(2, '0')}`;
        const purpose = $('#pacey-purpose').value;
        const dist = formGoalDistance(purpose, $('#pacey-custom-distance').value, $('#pacey-custom-distance-unit').value);
        return {
            race_name: $('#pacey-race-name').value.trim(),
            // The type is kept so the forms can re-open on it, but every
            // read-only view of the goal works from the distance instead.
            purpose,
            distance: dist ? dist.distance : 0,
            distance_unit: dist ? dist.distance_unit : 'km',
            time_target: timeTarget,
            race_date: $('#pacey-race-date').value,
            weekly_mileage: $('#pacey-mileage').value,
            mileage_unit: $('#pacey-mileage-unit').value,
            gender: $('#pacey-gender').value,
            age: $('#pacey-age').value,
        };
    }

    onboardForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        // A no-goal save locks the whole screen while it runs — a submit that
        // slipped through (e.g. Enter) must not write a goal over it.
        if (noGoalSavePending) return;
        $$('.pacey-input.error').forEach(el => el.classList.remove('error'));
        $$('.pacey-field-error').forEach(el => el.hidden = true);

        const h = $('#pacey-time-h').value || '0';
        const m = $('#pacey-time-m').value || '00';
        const s = $('#pacey-time-s').value || '00';
        const timeTarget = `${h.padStart(2, '0')}:${m.padStart(2, '0')}:${s.padStart(2, '0')}`;

        const purposeValue = $('#pacey-purpose').value;
        const required = [
            { id: 'pacey-race-name', val: $('#pacey-race-name').value.trim() },
            { id: 'pacey-purpose', val: purposeValue },
            // The custom distance only matters when Custom is picked. The field
            // is hidden otherwise, so requiring it unconditionally would block
            // the four standard types.
            ...(purposeValue === 'Custom'
                ? [{ id: 'pacey-custom-distance', val: $('#pacey-custom-distance').value }]
                : []),
            { id: 'pacey-time-h', val: timeTarget !== '00:00:00' ? timeTarget : '' },
            { id: 'pacey-race-date', val: $('#pacey-race-date').value },
            { id: 'pacey-mileage', val: $('#pacey-mileage').value },
            { id: 'pacey-gender', val: $('#pacey-gender').value },
            { id: 'pacey-age', val: Number($('#pacey-age').value) >= 18 },
        ];

        let hasError = false;
        for (const f of required) {
            if (!f.val) {
                const el = document.getElementById(f.id);
                if (el) el.classList.add('error');
                const fg = el && el.closest('.pacey-field');
                if (fg) { const er = fg.querySelector('.pacey-field-error'); if (er) er.hidden = false; }
                if (f.id === 'pacey-time-h') {
                    ['pacey-time-h','pacey-time-m','pacey-time-s'].forEach(id => {
                        const inp = document.getElementById(id); if (inp) inp.classList.add('error');
                    });
                    const dpErr = document.querySelector('#pacey-duration-picker').nextElementSibling;
                    if (dpErr && dpErr.classList.contains('pacey-field-error')) dpErr.hidden = false;
                }
                hasError = true;
            }
        }
        if (hasError) return;

        setButtonLoading(onboardBtn, true);
        const body = buildOnboardingBody();
        try {
            const resp = await apiCall('POST', 'onboarding', body, true);
            const data = await resp.json();
            if (!resp.ok) { window.PaceyOverlays?.toast(coach(data.error) || tr('Failed to save race goal.'), { tone: 'error' }); return; }
            raceGoal = data.goal;
            if (!demoEphemeral) localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
            // Saving a real goal leaves no-goal mode on this device — the
            // server writes a real goal over the tombstone in the same call.
            setGoalMode('race');
            // The goal is saved — there is nothing left to return to.
            onboardingReturnSnapshot = null;
            // A saved goal starts without the previous race's course, locally
            // and across devices, so the runner can upload the matching route.
            await clearCourse();
            // Proceed to Step 3 — latest race result (current fitness)
            showScreen(onboardFitnessScreen);
        } catch (err) { window.PaceyOverlays?.toast(tr('Network error. Please try again.'), { tone: 'error' }); }
        finally { setButtonLoading(onboardBtn, false); }
    });

    // ---- Latest race result helpers -------------------------------------
    // Race type -> distance in km, used only for the pace readout. Types
    // without a fixed distance (Ultra, Triathlon) are absent, so the pace
    // clause is dropped and we just state the time.
    const RACE_TYPE_KM = { '5K': 5, '10K': 10, 'Half Marathon': 21.0975, 'Marathon': 42.195 };

    // Read the H/M/S duration picker into a total-second count.
    function readDurationSeconds(hId, mId, sId) {
        const h = parseInt($(hId).value, 10) || 0;
        const m = parseInt($(mId).value, 10) || 0;
        const s = parseInt($(sId).value, 10) || 0;
        return h * 3600 + m * 60 + s;
    }

    // Format total seconds as "H:MM:SS" (or "MM:SS" under an hour). Named
    // distinctly because an existing formatDuration(minutes) lives further
    // down the same scope and would otherwise win via hoisting.
    function formatRaceTime(totalSec) {
        const h = Math.floor(totalSec / 3600);
        const m = Math.floor((totalSec % 3600) / 60);
        const s = totalSec % 60;
        const pad = n => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    }

    // Format a per-km pace from total seconds and a distance in km.
    function formatPacePerKm(totalSec, km) {
        const secPerKm = Math.round(totalSec / km);
        let m = Math.floor(secPerKm / 60);
        let s = secPerKm % 60;
        if (s === 60) { m += 1; s = 0; }
        return `${m}:${String(s).padStart(2, '0')}/km`;
    }

    // Live sentence under the race-result inputs, e.g.
    // "You completed your latest race of Half Marathon in 1:48:00, which
    //  converts to 5:07/km pace."
    function updateFitnessSummary() {
        const el = $('#pacey-fitness-summary');
        if (!el) return;
        const type = $('#pacey-fitness-distance').value;
        const totalSec = readDurationSeconds('#pacey-fitness-time-h', '#pacey-fitness-time-m', '#pacey-fitness-time-s');
        if (!type || !totalSec) { el.hidden = true; el.textContent = ''; return; }
        const time = formatRaceTime(totalSec);
        const km = RACE_TYPE_KM[type];
        el.textContent = km
            ? tr('You completed your latest race of {race} in {time}, which converts to {pace} pace.', { race: tr(type), time, pace: formatPacePerKm(totalSec, km) })
            : tr('You completed your latest race of {race} in {time}.', { race: tr(type), time });
        el.hidden = false;
    }

    ['#pacey-fitness-distance', '#pacey-fitness-time-h', '#pacey-fitness-time-m', '#pacey-fitness-time-s'].forEach(sel => {
        const el = $(sel);
        if (el) { el.addEventListener('input', updateFitnessSummary); el.addEventListener('change', updateFitnessSummary); }
    });

    // Step 3 — latest race result (current fitness anchor). Saves the full
    // goal with the fitness fields, then proceeds to planning preferences.
    onboardFitnessForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        $$('.pacey-input.error').forEach(el => el.classList.remove('error'));
        $$('.pacey-field-error').forEach(el => el.hidden = true);

        const raceType = $('#pacey-fitness-distance').value;
        const totalSec = readDurationSeconds('#pacey-fitness-time-h', '#pacey-fitness-time-m', '#pacey-fitness-time-s');
        // A race type and a non-zero time are both required.
        const checks = [
            { el: $('#pacey-fitness-distance'), bad: !raceType },
            { el: $('#pacey-fitness-time-m'), bad: !totalSec },
        ];
        let hasError = false;
        for (const c of checks) {
            if (!c.bad) continue;
            if (c.el) c.el.classList.add('error');
            const fg = c.el && c.el.closest('.pacey-field');
            if (fg) { const er = fg.querySelector('.pacey-field-error'); if (er) er.hidden = false; }
            hasError = true;
        }
        if (hasError) return;

        setButtonLoading(onboardFitnessBtn, true);
        const body = buildOnboardingBody();
        body.fitness_race_distance = raceType;
        body.fitness_race_time = formatRaceTime(totalSec);
        try {
            const resp = await apiCall('POST', 'onboarding', body, true);
            const data = await resp.json();
            if (!resp.ok) { window.PaceyOverlays?.toast(coach(data.error) || tr('Failed to save race goal.'), { tone: 'error' }); return; }
            raceGoal = data.goal;
            if (!demoEphemeral) localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
            setGoalMode('race');
            // The goal is saved — there is nothing left to return to.
            onboardingReturnSnapshot = null;
            // Proceed to Step 4 — planning preferences
            showScreen(onboardPlanScreen);
        } catch (err) { window.PaceyOverlays?.toast(tr('Network error. Please try again.'), { tone: 'error' }); }
        finally { setButtonLoading(onboardFitnessBtn, false); }
    });

    // Step 3 — planning preferences. Saves the runner's plan prefs and
    // proceeds to the dashboard. The prefs are stored locally and used
    // when the coach plan is first generated on the Plan page.
    onboardPlanForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const prefs = {
            days_per_week: Number($('#pacey-onboard-pref-days').value) || 3,
            intensity: $('#pacey-onboard-pref-intensity').value || 'moderate',
            distance_adj: DISTANCE_ADJ[Number($('#pacey-onboard-pref-distance').value)] || 'keep',
        };
        coachPrefs = prefs;
        writeCoachPrefs(prefs);
        // Force AI refresh — the user just set a new goal, so any cached
        // insights from a previous goal are no longer valid.
        showDashboard(true);
    });

    // =========================================================================
    // No-goal entry points
    // =========================================================================
    //
    // The same choice is offered wherever a goal is decided on: the first
    // onboarding screen, the welcome-back reminder, the post-race recap, the
    // settings panel's current-goal row, and the edit-goal modal. All of them
    // funnel through saveNoGoalMode, which writes the account-wide tombstone
    // and keeps the previous state when the save fails.

    // Onboarding step 1 — "Run without a goal" skips the whole flow. There is
    // no live plan to warn about here: onboarding only runs when no goal (or
    // tombstone) exists.
    const onboardNoGoalBtn = $('#pacey-onboard-nogoal');
    if (onboardNoGoalBtn) {
        onboardNoGoalBtn.addEventListener('click', () => {
            // The screen doubles as the lock scope: every field and button in
            // the form is disabled so a normal goal cannot be submitted while
            // the tombstone save is in flight.
            saveNoGoalMode({
                button: onboardNoGoalBtn,
                modal: onboardScreen,
                errorEl: $('#pacey-onboard-nogoal-error'),
            });
        });
    }

    // Back out of onboarding — only offered when a dashboard exists to return
    // to (no-goal mode or an active goal; openOnboardingScreen decides). A
    // flow that cleared the local goal first (Set a new goal) gets it back
    // here — nothing was saved, so nothing should be lost.
    const onboardBackBtn = $('#pacey-onboard-back');
    if (onboardBackBtn) {
        onboardBackBtn.addEventListener('click', () => {
            if (onboardingReturnSnapshot) {
                raceGoal = onboardingReturnSnapshot.raceGoal;
                setGoalMode(onboardingReturnSnapshot.goalMode);
                if (raceGoal && !demoEphemeral) {
                    localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
                }
                onboardingReturnSnapshot = null;
            }
            showDashboard();
        });
    }

    // The no-goal note's two doors: distance options, or the standalone
    // goal dialog. First-run onboarding is untouched — it only runs for an
    // account that has never chosen a goal.
    const noGoalExploreBtn = $('#pacey-no-goal-explore');
    if (noGoalExploreBtn) noGoalExploreBtn.addEventListener('click', () => openGoalSuggestions(noGoalExploreBtn));
    const noGoalSetBtn = $('#pacey-no-goal-set');
    if (noGoalSetBtn) noGoalSetBtn.addEventListener('click', () => openEditGoalPopup({ mode: 'create', trigger: noGoalSetBtn }));

    // The Plan page's history-only note offers the same two doors. The
    // suggestions sheet lives on the overview — openGoalSuggestions navigates
    // there itself when the page is elsewhere.
    const planSetGoalBtn = $('#pacey-plan-set-goal');
    if (planSetGoalBtn) planSetGoalBtn.addEventListener('click', () => openEditGoalPopup({ mode: 'create', trigger: planSetGoalBtn }));
    const planExploreGoalBtn = $('#pacey-plan-explore-goal');
    if (planExploreGoalBtn) planExploreGoalBtn.addEventListener('click', () => openGoalSuggestions(planExploreGoalBtn));

    // =========================================================================
    // Show dashboard + load all data
    // =========================================================================

    // Update the sidebar avatar with the Garmin profile image, or fall back to
    // the runner icon in demo mode and initials when no image URL is available
    function updateAvatar() {
        if (!avatarEl) return;
        if (profileImageUrl) {
            // Try loading the profile image; on error, fall back to initials
            avatarEl.innerHTML = `<img src="${escapeHtml(profileImageUrl)}" alt="${escapeHtml(displayName || tr('Runner'))}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"/><span class="pacey-avatar-initials" style="display:none">${escapeHtml(getInitials(displayName))}</span>`;
        } else {
            // No profile image — show initials (or runner icon in demo mode)
            const initials = getInitials(displayName);
            if (initials && !window.__demoMode) {
                avatarEl.innerHTML = `<span class="pacey-avatar-initials">${escapeHtml(initials)}</span>`;
            } else {
                // Demo mode or no name — use the Lucide "user" icon as the
                // profile placeholder (cleaner than a hand-drawn runner figure)
                avatarEl.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
            }
        }
    }

    // Extract up to 2 initials from a display name (e.g. "Terrance Hah" → "TH")
    function getInitials(name) {
        if (!name) return '';
        const parts = name.trim().split(/\s+/);
        if (parts.length === 0) return '';
        if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
        return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
    }

    function showDashboard(forceAIRefresh = false) {
        showScreen(dashboardScreen);
        // Show full display name in sidebar (not just first name)
        greetingEl.textContent = displayName || tr('Runner');
        // Update avatar with profile image or initials fallback
        updateAvatar();
        // Show demo banner only in demo mode
        demoBanner.hidden = !window.__demoMode;
        dashboardScreen.classList.toggle('pacey-demo-dashboard', Boolean(window.__demoMode));
        // Show "Connect Garmin" footer CTA only in demo mode — hide it
        // for real Garmin sessions so users don't see a redundant prompt
        const demoCta = $('#pacey-demo-cta');
        if (demoCta) demoCta.hidden = !window.__demoMode;

        // Load race goal from localStorage if not already set
        if (!raceGoal) {
            const saved = localStorage.getItem('pacey_race_goal');
            if (saved) {
                try { raceGoal = JSON.parse(saved); } catch (e) {}
            }
        }
        if (raceGoal) {
            // Two lines on purpose (race type, then target time): at the 15px label
            // size the one-line form is wider than the sidebar and broke at the dash.
            sidebarGoalEl.textContent = `${goalTypeLabel(raceGoal)}\n${raceGoal.time_target}`;
            renderGoalSpecifics(raceGoal);
            renderRaceDetail(raceGoal);
            // Post-race the readiness elements give way to the recap. Applied here
            // as well as from loadAISummary so demo mode and the session-restore
            // path — neither of which reaches the AI fetch — land in the same mode.
            applyRaceRecapMode(postRaceState(raceGoal, fullActivitiesLoaded), raceGoal);
        }
        // No-goal mode swaps the goal/readiness row for its own note and hides
        // every race-shaped surface — applied after the normal renders so it
        // wins the last word on visibility.
        applyGoalModeChrome();
        // The course is titled after the race goal, and a cached course is
        // restored before the goal is known — re-title it now.
        if (courseRecord) updateCourseHead();
        // The board was hidden when the map was built, so re-measure it now
        // that it has a real size.
        requestAnimationFrame(resizeCourseMap);

        loadAllData(forceAIRefresh);
        // Pull the course stored against this account (cross-device).
        loadCourseRemote();
        // Pull the archived races and reveal the past-races entrance if there are
        // any. Separate from the course because the history carries full recaps.
        loadPastRaces();
        // If the user landed directly on the Plan page, kick off its load too
        if (getPageFromHash() === 'plan') openPlanPage();

        // Re-position the sidebar/tab indicators now that the dashboard is
        // visible. On initial page load, navigateTo() runs before the
        // dashboard screen is unhidden, so getBoundingClientRect() returns
        // zeros and the indicator is invisible until the next page change.
        // Calling it here ensures the active nav highlight appears immediately.
        requestAnimationFrame(() => positionIndicators());
    }

    // Standard race distances in km, used to turn the race type picked in the
    // two forms into a number. Everything outside those forms works in distance
    // rather than type, so this table is the only place the type names live.
    //
    // Ultra and Triathlon are deliberately absent from the pickers — their
    // distances vary too much to assume for the runner — but they stay listed
    // here so goals saved before the pickers changed still resolve.
    const RACE_DISTANCE_KM = {
        '5K': 5, '10K': 10, 'Half Marathon': 21.1,
        'Marathon': 42.2, 'Ultra Marathon': 50, 'Triathlon': 40,
    };

    const KM_PER_MILE = 1.609344;

    // Distance in km for a goal, whichever shape it was saved in:
    //   - current: goal.distance is a number, in goal.distance_unit
    //   - legacy:  goal.distance (and goal.purpose) hold a race-type label
    function goalDistanceKm(goal) {
        const n = parseFloat(goal.distance);
        if (isFinite(n) && n > 0) return goal.distance_unit === 'mi' ? n * KM_PER_MILE : n;
        return RACE_DISTANCE_KM[goal.distance] || RACE_DISTANCE_KM[goal.purpose] || 0;
    }

    // The distance as it should read on screen. Always in km, so it agrees with
    // the /km pace shown beside it and with the pace the API sends the plan page
    // — the unit picker on the forms is an input convenience, not a display
    // preference. Rounded to one decimal so a converted 13.1 mi does not read as
    // 21.084096 km.
    function goalDistanceLabel(goal) {
        const km = goalDistanceKm(goal);
        if (km > 0) return `${Math.round(km * 10) / 10} km`;
        return tr(goal.distance || goal.purpose || '');
    }

    // The sidebar and the settings panel name the race by its TYPE ("Half
    // Marathon") rather than a bare distance, because that is what the runner
    // recognises at a glance — a number needs reading, the type does not.
    // "Custom" is a picker value rather than a race type, so it falls through to
    // the distance the runner actually entered instead of showing the word.
    function goalTypeLabel(goal) {
        const type = goal.purpose;
        if (type && type !== 'Custom') return tr(type);
        return goalDistanceLabel(goal) || '';
    }

    // How far the race run's distance may sit from the goal and still count as
    // the race itself. GPS-measured courses read 1-3% long routinely (a marathon
    // logs 42.4-42.6 km), so exact equality would never fire; 5% accepts a
    // properly measured course while still rejecting a short shakeout run on the
    // same morning.
    const RACE_DISTANCE_TOLERANCE = 0.05;

    // The goal's target time in seconds, from H:MM:SS or MM:SS.
    function goalTargetSeconds(goal) {
        if (!goal || !goal.time_target) return 0;
        const parts = String(goal.time_target).split(':').map(Number);
        let totalSec = 0;
        if (parts.length === 3) totalSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
        else if (parts.length === 2) totalSec = parts[0] * 60 + parts[1];
        return totalSec > 0 ? totalSec : 0;
    }

    // Local YYYY-MM-DD. toISOString() is UTC, which would put a runner in UTC+8
    // on the previous day for the first eight hours of their race morning.
    const DEMO_SNAPSHOT_DATE = new Date(2026, 11, 9, 12, 0, 0);
    function demoClockNow() {
        return window.__demoMode ? new Date(DEMO_SNAPSHOT_DATE) : new Date();
    }
    function localDateIso(d = demoClockNow()) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    // A race finish time as H:MM:SS (MM:SS under an hour), which is how runners
    // read a result — not the "1h 58m" shape formatDuration uses for the
    // activity list, where the seconds are noise.
    function formatFinishTime(totalSeconds) {
        const sec = Math.max(0, Math.round(totalSeconds));
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = sec % 60;
        const mm = String(m).padStart(2, '0');
        const ss = String(s).padStart(2, '0');
        return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
    }

    // The run that was the race: on race day, a running activity, within the
    // distance tolerance of the goal. Deliberately no date window — a watch that
    // syncs late, or a runner who uploads afterwards, does not move the race to
    // another day, and the runner's own race-day upload is authoritative.
    function findRaceActivity(goal, activities) {
        if (!goal || !goal.race_date || !Array.isArray(activities)) return null;
        const goalKm = goalDistanceKm(goal);
        if (!(goalKm > 0)) return null;
        const raceDay = String(goal.race_date).slice(0, 10);
        const tolerance = goalKm * RACE_DISTANCE_TOLERANCE;
        return activities.find(a => {
            if (!isRunningActivity(a)) return false;
            if (String(a.start_time || '').slice(0, 10) !== raceDay) return false;
            const km = parseFloat(a.distance);
            return isFinite(km) && Math.abs(km - goalKm) <= tolerance;
        }) || null;
    }

    // Normalise a slim activity into the race-result shape we persist, so a
    // linked result and a matched one are interchangeable downstream.
    function raceResultFromActivity(a) {
        return {
            activity_id: a.id || null,
            date: String(a.start_time || '').slice(0, 10),
            distance_km: parseFloat(a.distance) || 0,
            duration_min: parseFloat(a.duration) || 0,
            avg_pace_ms: parseFloat(a.avg_pace) || 0,
            avg_hr: a.avg_hr || null,
            elevation_gain: a.elevation_gain || 0,
            source: 'garmin',
            linked_at: new Date().toISOString(),
        };
    }

    // Where the goal sits relative to today. Post-race is a distinct mode: the
    // readiness analysis scores six areas of fitness against a race that has
    // already happened, so the radar, the six areas and the Big Picture are
    // replaced by the race recap.
    //
    //   detected — we have a result, either linked by the runner or matched from
    //              the activity list. False after race day means "ask them".
    //   achieved — finish time at or under the target; null when there is no
    //              target to compare against.
    function postRaceState(goal, activities) {
        if (!goal || !goal.race_date) return { isPostRace: false };
        const raceDay = String(goal.race_date).slice(0, 10);
        const today = localDateIso();
        if (raceDay > today) return { isPostRace: false };
        // Race day itself counts only once the race has been run. A matching run
        // dated race day is proof it is over — nobody logs their goal distance on
        // race morning by accident — and until then the countdown is still the
        // right thing to show, because race morning is when it matters most.
        if (raceDay === today) {
            const done = (goal.race_result && goal.race_result.date === raceDay)
                || !!findRaceActivity(goal, activities);
            if (!done) return { isPostRace: false };
        }

        // A persisted result wins. It is what the runner explicitly linked, and
        // it survives the activity ageing out of the cached first page.
        let result = goal.race_result || null;
        if (!result) {
            const matched = findRaceActivity(goal, activities);
            if (matched) result = raceResultFromActivity(matched);
        }
        // A result without a real finish time is no result: a missing or
        // malformed duration must not be read as a zero-minute finish, so it
        // falls back to the same "no run linked" state as no match at all.
        if (!result || !Number.isFinite(result.duration_min) || result.duration_min <= 0) {
            // Before the activity fetch lands, "no run matched" and "no data yet"
            // are the same state — reporting the first would ask the runner a
            // question the data may already answer. `pending` lets the caller hold
            // the recap back instead of flashing a prompt it has to retract.
            return { isPostRace: true, detected: false, pending: !activitiesLoaded, raceResult: null };
        }

        const targetSec = goalTargetSeconds(goal);
        const finishSec = Math.round(result.duration_min * 60);
        // The comparison needs a real number on both sides — an absent or
        // malformed target means the finish is reported without a verdict.
        const comparable = Number.isFinite(targetSec) && targetSec > 0
            && Number.isFinite(finishSec) && finishSec > 0;
        return {
            isPostRace: true,
            detected: true,
            raceResult: result,
            achieved: comparable ? finishSec <= targetSec : null,
            deltaSeconds: comparable ? finishSec - targetSec : null,
        };
    }

    // =========================================================================
    // Race Recap (post-race mode)
    // =========================================================================
    //
    // Once race day passes the readiness analysis has nothing left to measure:
    // the six areas score fitness toward a race that has already happened, and
    // the countdown counts nothing. In its place the overview and the readiness
    // page show the result — or, when no run could be matched, ask the runner
    // to link one.
    //
    // The figures here are arithmetic, not AI. Only the written paragraph comes
    // from the backend's race-recap action, so the numbers appear instantly and
    // the prose fills in when it arrives.

    // Average pace in min/km from a stored m/s figure.
    function paceFromMs(ms) {
        if (!(ms > 0)) return '';
        const paceSec = Math.round(1000 / ms);
        return `${Math.floor(paceSec / 60)}:${String(paceSec % 60).padStart(2, '0')}`;
    }

    // The goal's own facts, kept after the race because they are what the result
    // is read against — a finish time means nothing without the target it was
    // chasing, and the recap replaces the card that used to carry them.
    //
    // The race name is deliberately absent: it is the recap's heading, and
    // printing it again as a labelled row below itself would just be repetition.
    function raceGoalFacts(goal) {
        const facts = [];
        if (goal.race_date) {
            facts.push({
                label: tr('Date'),
                value: new Date(goal.race_date + 'T00:00:00')
                    .toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric', year: 'numeric' }),
            });
        }
        const distance = goalDistanceLabel(goal);
        if (distance) facts.push({ label: tr('Distance'), value: distance });
        // The target time and the target pace are separate figures to a runner —
        // one is the goal, the other is what it demands per kilometre — so they
        // get their own labels rather than sharing one row.
        if (goal.time_target) {
            facts.push({ label: tr('Target time'), value: goal.time_target });
            const pace = goalPacePerKm(goal);
            if (pace) facts.push({ label: tr('Target pace'), value: `${pace} /km` });
        }
        return facts;
    }

    // The figures the run produced, in the order a runner reads them. Distance
    // is deliberately absent: the goal group already carries the race distance,
    // and printing the GPS-measured one beside it reads as a discrepancy rather
    // than as information.
    function raceRecapStats(state) {
        const r = state.raceResult || {};
        const finishSec = Math.round((r.duration_min || 0) * 60);
        const stats = [];
        if (finishSec) stats.push({ label: tr('Finish time'), value: formatFinishTime(finishSec) });
        const pace = paceFromMs(r.avg_pace_ms);
        if (pace) stats.push({ label: tr('Average pace'), value: `${pace} /km` });
        if (r.avg_hr) stats.push({ label: tr('Average HR'), value: `${Math.round(r.avg_hr)} bpm` });
        if (r.elevation_gain) stats.push({ label: tr('Elevation gain'), value: `${Math.round(r.elevation_gain)} m` });
        return stats;
    }

    // The delta against the target, phrased the way a runner would say it.
    // Hitting the target is a win at any margin — a single second counts — and
    // the margin is always stated, seconds included, however small. A miss
    // inside a minute is softened rather than counted out: the exact figure
    // would read as a rebuke for something barely worth a sentence. Beyond that
    // the miss is stated plainly, with the time.
    function raceVerdict(state) {
        // A verdict exists only for a real detected result compared against
        // a real target. A pending lookup, an unmatched race day, or a
        // malformed finish has nothing to pronounce on — and must not reach
        // the formatting below, where undefined would surface as NaN.
        if (!state || state.detected !== true
            || typeof state.achieved !== 'boolean'
            || !Number.isFinite(state.deltaSeconds)) return '';
        const d = Math.abs(state.deltaSeconds);
        if (state.achieved) {
            // Exactly on the target has no margin to state.
            return d === 0 ? tr('Goal achieved') : tr('Goal achieved — {time} under target', { time: formatFinishTime(d) });
        }
        return d < 60 ? tr('Just over target') : tr('Missed target by {time}', { time: formatFinishTime(d) });
    }

    // The one action an archived race's recap offers inside the card: the
    // readiness review reuses the archive's own stored snapshot — shown only
    // when one was filed with the race. The way forward (explore, set a goal)
    // sits outside the card in the archive actions row — it is about the
    // future, not this race. History is read-only, so the live recap's link
    // and opt-out actions never appear here.
    function historicalRecapActions(entry) {
        const idx = (pastRaces || []).indexOf(entry);
        const snapshot = entry.race_readiness || {};
        const hasReadiness = !!((snapshot.data || {}).dimensions || []).length;
        if (!hasReadiness || idx === -1) return '';
        return `<div class="pacey-race-recap-actions">
            <button class="pacey-btn pacey-btn-secondary pacey-btn-inline" type="button" data-recap-action="review-readiness" data-past-race-index="${idx}">${tr('Review race readiness')}</button>
        </div>`;
    }

    // One recap, rendered in two places: the overview's goal section (which it
    // replaces outright) and the whole Readiness page. Both get the same markup
    // so the two can never report different numbers. With `opts.historical` the
    // same layout renders an archived race instead — a closed record that uses
    // its stored result and saved read only, so nothing is matched, fetched or
    // linked for it.
    function raceRecapHtml(state, goal, opts = {}) {
        const historical = !!(opts && opts.historical);
        if (!state.detected) {
            if (historical) {
                // The entry was archived without a usable finish — say so
                // plainly. There is no run to point at and nothing to link:
                // history can no longer be rewritten.
                return `
                    <p class="pacey-race-recap-question">${tr('No race result saved')}</p>
                    <p class="pacey-race-recap-note">${tr('This race was archived without a linked finish, so there is no result to compare against the goal.')}</p>
                    ${historicalRecapActions(goal)}
                `;
            }
            return `
                <p class="pacey-race-recap-question">${tr('Did you run the race?')}</p>
                <p class="pacey-race-recap-note">${tr("We couldn't find a run on race day that matches your goal distance.")}</p>
                <button class="pacey-btn pacey-btn-primary pacey-btn-inline pacey-race-recap-link-btn" type="button" data-recap-action="link">${tr('Link your race')}</button>
                <div class="pacey-race-recap-actions">
                    <button class="pacey-btn pacey-btn-secondary pacey-btn-inline" type="button" data-recap-action="explore">${tr('Explore my next goal')}</button>
                </div>
                <!-- Opting out gets its own quiet row below the actions —
                     it is a preference, not a choice among them. -->
                <div class="pacey-race-recap-no-goal">
                    <button class="pacey-btn pacey-btn-ghost" type="button" data-recap-action="no-goal">${tr('Run without a goal')}</button>
                </div>
                <p class="pacey-race-recap-nogoal-error" hidden></p>
            `;
        }
        const r = state.raceResult || {};
        const verdict = raceVerdict(state);

        // One labelled block per question: what the runner set out to do, and
        // what they actually did. Keeping them apart is the point — the gap
        // between the two is the story the recap tells.
        const group = (label, facts) => facts.length ? `
            <div class="pacey-race-recap-group">
                <span class="pacey-race-recap-group-label">${label}</span>
                <div class="pacey-race-recap-stats">${facts.map(s => `
                    <div class="pacey-race-recap-stat">
                        <span class="pacey-race-recap-stat-label">${escapeHtml(s.label)}</span>
                        <span class="pacey-race-recap-stat-value">${escapeHtml(s.value)}</span>
                    </div>`).join('')}
                </div>
            </div>` : '';

        // The read block differs by source: the live recap's prose is fetched
        // into a shimmer slot, while an archived race already carries its saved
        // paragraph — rendered directly, with no data-recap-prose hook, so a
        // late live-goal response can never repaint over the archive. A stored
        // entry with no saved read gets the quiet unavailable line.
        const histProse = historical ? ((goal.race_recap || {}).text || '').trim() : '';
        const readBlock = historical
            ? `<div class="pacey-race-recap-prose">${histProse
                ? escapeHtml(coach(histProse))
                : `<span class="pacey-race-recap-unavailable">${escapeHtml(tr(RACE_RECAP_UNAVAILABLE))}</span>`}</div>`
            : `<div class="pacey-race-recap-prose" data-recap-prose>
                    ${skeletonCopy(500)}
                </div>`;

        // Reading order: which race it was, then how it went, then the figures,
        // then the coach's prose. The course preview takes the top-right corner
        // beside the race name — it is what the runner raced, so it belongs with
        // the identity of the race rather than buried among the numbers. An
        // archived race gets no map slot: the live map belongs to the current
        // goal's own surfaces and is never relocated into history.
        return `
            <div class="pacey-race-recap-top">
                <div class="pacey-race-recap-id">
                    <span class="pacey-race-recap-name">${escapeHtml(goal.race_name || goalTypeLabel(goal) || tr('Your race'))}</span>
                    ${verdict ? `<span class="pacey-race-recap-verdict${state.achieved ? ' is-achieved' : ''}">${escapeHtml(verdict)}</span>` : ''}
                </div>
                <!-- The course preview is moved in here from the goal card by
                     placeGoalMapNote() — it holds a live map, so it cannot be
                     duplicated and has to be relocated rather than rebuilt. -->
                ${historical ? '' : '<div class="pacey-race-recap-map" data-recap-map></div>'}
            </div>
            <!-- Goal and result sit side by side so the comparison is direct —
                 what was set against what was run. Each is its own panel, so
                 eight figures read as two answers rather than one list. -->
            <div class="pacey-race-recap-figures">
                ${group(tr('The goal'), raceGoalFacts(goal))}
                ${group(tr('The result'), raceRecapStats(state))}
            </div>
            <!-- The coach's read closes the recap: it is the only prose here, and
                 it reads as the last word rather than as an introduction. For a
                 live race it is filled by loadRaceRecapProse(). -->
            <div class="pacey-race-recap-read">
                <span class="pacey-race-recap-group-label">${tr("The coach's read")}</span>
                ${readBlock}
            </div>
            ${historical ? historicalRecapActions(goal) : `
            <div class="pacey-race-recap-actions">
                <!-- The six-area analysis gives way to the recap post-race, so
                     this keeps it reachable: it opens the readiness that stood
                     before the race, frozen on the goal on race day. -->
                <button class="pacey-btn pacey-btn-secondary pacey-btn-inline" type="button" data-recap-action="review-readiness">${tr('Review race readiness')}</button>
                <!-- Distance options for what comes next — the same sheet the
                     no-goal note opens. Choosing one only ever prefills the
                     standalone goal dialog; it never saves or removes this
                     race. -->
                <button class="pacey-btn pacey-btn-secondary pacey-btn-inline" type="button" data-recap-action="explore">${tr('Explore my next goal')}</button>
                <button class="pacey-btn pacey-btn-secondary pacey-btn-inline" type="button" data-recap-action="new-goal">${tr('Set a new goal')}</button>
            </div>
            <!-- Opting out entirely is an offer too — completed races,
                 this one included, stay filed in Past races. It gets its
                 own quiet row below the choices, not a seat among them. -->
            <div class="pacey-race-recap-no-goal">
                <button class="pacey-btn pacey-btn-ghost" type="button" data-recap-action="no-goal">${tr('Run without a goal')}</button>
            </div>
            <p class="pacey-race-recap-nogoal-error" hidden></p>
            `}
        `;
    }

    // Put the overview and the readiness page into post-race mode, or back out of
    // it. Driven from one place so the two pages cannot disagree about which mode
    // they are in — the elements they swap are the same ones the readiness
    // analysis fills, so this has to run before that analysis renders.
    function applyRaceRecapMode(state, goal) {
        // No-goal mode owns the goal section — the recap/row swap must not
        // unhide the race cards it replaces.
        if (isNoGoalMode()) { applyGoalModeChrome(); return; }
        const post = !!(state && state.isPostRace);
        // The readiness elements give way as soon as race day passes — there is
        // nothing left for them to measure. The recap itself waits for the
        // activity fetch, so it never shows a prompt it may have to retract.
        const showRecap = post && !state.pending;
        const recapHtml = showRecap ? raceRecapHtml(state, goal) : '';

        // Both recap containers are rebuilt below. The course preview holds a live
        // map, so it would be destroyed if it happened to be inside one — it is
        // moved home first and re-placed at the end.
        const note = $('#pacey-goal-map-note');
        const mapHome = $('#pacey-goal-map-home');
        if (note && mapHome && note.parentElement !== mapHome) mapHome.appendChild(note);

        // --- Overview: one section replaces both cards ---
        const goalRow = $('#pacey-goal-row');
        if (goalRow) goalRow.hidden = post;
        const goalTitle = $('#pacey-goal-section-title');
        if (goalTitle) goalTitle.textContent = post ? tr('Race Recap') : tr('Race Goal & Readiness');
        const overviewRecap = $('#pacey-overview-recap');
        if (overviewRecap) {
            overviewRecap.innerHTML = recapHtml;
            overviewRecap.hidden = !showRecap;
        }
        // The six-area verdict and the pillars are what the recap replaces.
        // Only ever hidden here — renderOverallInsight decides their pre-race
        // visibility, and forcing it back would race with the AI fetch.
        if (post) {
            const overallInsight = $('#pacey-overall-insight');
            if (overallInsight) overallInsight.hidden = true;
            const overallSkeleton = $('#pacey-overall-insight-skeleton');
            if (overallSkeleton) overallSkeleton.hidden = true;
        }
        // The Big Picture is the six-area verdict in prose, so it goes with them.
        const bigPicture = $('#pacey-big-picture-section');
        if (bigPicture) bigPicture.hidden = post;
        const pillarsSection = $('#pacey-overview-pillars-section');
        if (pillarsSection) pillarsSection.hidden = post;

        // --- Readiness page: the whole analysis becomes the recap ---
        renderReadinessRecap(state, goal);
        syncReadinessNav();

        // Finally, put the course preview in whichever recap is on screen.
        placeGoalMapNote(showRecap);
    }

    // One repaint of the whole readiness page — title row, recap, analysis —
    // for the current goal's own state, or for the archived race the page is
    // pointed at when one is selected (or defaulted to in no-goal mode). Kept
    // in one function because several seams re-render it — mode changes, goal
    // saves, the history load — and the historical view must win the last word
    // whenever it applies, so a current-goal repaint can never paint over it.
    function renderReadinessRecap(state, goal) {
        const post = !!(state && state.isPostRace);
        const showRecap = post && !state.pending;
        const readinessTitle = $('#pacey-readiness-title');
        const readinessSub = $('#pacey-readiness-sub');
        const dimensionBtn = $('#pacey-dimension-info-btn');
        const recapMark = $('#pacey-recap-mark');
        const readinessUpdated = $('#pacey-readiness-updated');
        const readinessRecap = $('#pacey-readiness-recap');
        const readinessAnalysis = $('#pacey-readiness-analysis');
        const archiveActions = $('#pacey-readiness-archive-actions');

        // A pointed-at (or defaulted) archive entry owns the page outright:
        // its own stored result and read, no live analysis, no course map.
        const entry = currentPastRace();
        if (entry) {
            // The archived recap has no map host. If a live goal's course
            // preview was sitting inside the recap this page just had, bring
            // it home first — the innerHTML swap below would destroy it.
            placeGoalMapNote(false);
            if (readinessTitle) readinessTitle.textContent = tr('Recap');
            // The sub describes the six-area read, which an archived race does
            // not carry — it steps aside entirely rather than repeat itself.
            if (readinessSub) readinessSub.hidden = true;
            if (dimensionBtn) dimensionBtn.hidden = true;
            if (recapMark) recapMark.hidden = false;
            if (readinessUpdated) readinessUpdated.hidden = true;
            if (readinessRecap) {
                readinessRecap.innerHTML = raceRecapHtml(pastRaceState(entry), entry, { historical: true });
                readinessRecap.hidden = false;
            }
            if (readinessAnalysis) readinessAnalysis.hidden = true;
            if (archiveActions) {
                archiveActions.hidden = false;
                // In no-goal mode the archive IS what the page is for — the
                // row carries the way forward instead of a way back.
                const noGoal = isNoGoalMode();
                const backBtn = $('#pacey-readiness-back-btn');
                if (backBtn) {
                    backBtn.hidden = noGoal;
                    backBtn.textContent = post ? tr('Back to current recap') : tr('Back to current readiness');
                }
                const exploreBtn = $('#pacey-readiness-explore-goal');
                if (exploreBtn) exploreBtn.hidden = !noGoal;
                const setGoalBtn = $('#pacey-readiness-set-goal');
                if (setGoalBtn) setGoalBtn.hidden = !noGoal;
            }
            return;
        }
        if (archiveActions) archiveActions.hidden = true;

        if (readinessTitle) readinessTitle.textContent = post ? tr('Recap') : tr('Race Readiness');
        // Legibility refresh: the sub text under the title is gone (too much
        // copy), so the element stays empty and hidden instead of being refilled.
        if (readinessSub) readinessSub.hidden = true;
        // The six-dimension explainer has nothing to explain once the six areas
        // are gone; the summary mark takes its place beside the title.
        if (dimensionBtn) dimensionBtn.hidden = post;
        if (recapMark) recapMark.hidden = !post;
        // The "last analysed" stamp belongs to the six-area analysis, not the recap.
        if (readinessUpdated && post) readinessUpdated.hidden = true;
        if (readinessRecap) {
            readinessRecap.innerHTML = showRecap ? raceRecapHtml(state, goal) : '';
            readinessRecap.hidden = !showRecap;
        }
        if (readinessAnalysis) readinessAnalysis.hidden = post || isNoGoalMode();
        // Back from the archive: the live recap has a map host again, so the
        // course preview (sent home while the page was historical) re-joins
        // it. Pre-race or pending this is a no-op — the note is already home.
        placeGoalMapNote(showRecap);
    }

    // The sidebar and tab entries for the readiness page. The page doubles as
    // the recap view — post-race, or pointed at an archived race — so the
    // label and glyph follow what it would actually open. In no-goal mode the
    // entries survive only while the archive has a race to look back at.
    function syncReadinessNav() {
        const noGoal = isNoGoalMode();
        const hasHistory = !!(pastRaces && pastRaces.length);
        const post = !noGoal && postRaceState(raceGoal, fullActivitiesLoaded).isPostRace;
        const recap = post || !!currentPastRace();
        $$('.pacey-nav-item[href="#readiness"], .pacey-tab-item[href="#readiness"]')
            .forEach(el => { el.hidden = noGoal && !hasHistory; });
        // Both glyphs are stroked sketchyicons shapes on the same 24-unit grid,
        // so they share the nav's weight rule and swap cleanly.
        const navLabel = $('#pacey-nav-readiness-label');
        if (navLabel) navLabel.textContent = recap ? tr('Recap') : tr('Readiness');
        const tabLabel = $('#pacey-tab-readiness-label');
        if (tabLabel) tabLabel.textContent = recap ? tr('Recap') : tr('Readiness');
        ['#pacey-nav-readiness-icon', '#pacey-tab-readiness-icon'].forEach((sel) => {
            const use = document.querySelector(`${sel} use`);
            if (use) use.setAttribute('href', recap ? '#pacey-icon-recap' : '#pacey-icon-readiness');
        });
    }

    /**
     * Move the course preview into the recap, or back into the goal card.
     *
     * The preview holds a live MapLibre instance, so there is exactly one of it
     * and it cannot be shown in two places. Only one page is ever visible, so
     * relocating the node is the honest way to do this rather than a compromise —
     * and courseEls() re-queries the DOM on every call, so the map code follows
     * it without knowing it moved.
     */
    function placeGoalMapNote(useRecapHost) {
        const note = $('#pacey-goal-map-note');
        const home = $('#pacey-goal-map-home');
        if (!note || !home) return;

        let host = home;
        if (useRecapHost) {
            // Whichever recap sits on a visible page. Array.from because $$ is
            // querySelectorAll — a NodeList has forEach but no filter.
            const recaps = Array.from($$('[data-recap-map]')).filter((el) => {
                const page = el.closest('.pacey-page');
                return !page || !page.hidden;
            });
            if (recaps.length) host = recaps[0];
        }
        if (note.parentElement === host) return;

        const moved = host !== home;
        host.appendChild(note);
        note.classList.toggle('pacey-goal-map-note--recap', moved);
        // The map measures its container, so it has to be told the box changed.
        // layoutGoalNote re-runs the note's own sizing and position.
        requestAnimationFrame(() => {
            layoutGoalNote();
            resizeCourseMap();
        });
    }

    // =========================================================================
    // No-goal mode
    // =========================================================================
    //
    // The runner can explicitly train without a race goal. The choice is a
    // server-side tombstone (account-wide, survives logout), so this file only
    // concerns itself with rendering it: the goal/readiness row and the
    // post-race recap give way to one paper note, every race-shaped surface is
    // hidden, and no race-specific request is made.

    // Swap the race chrome for the no-goal note, or back. Runs after the
    // normal renders (showDashboard, applyRaceRecapMode) so it wins the last
    // word on what is visible.
    function applyGoalModeChrome() {
        const noGoal = isNoGoalMode();
        // Post-race mode swaps the goal row for the recap on its own pass —
        // chrome must keep it hidden there too, not unhide it.
        const postRace = !noGoal && postRaceState(raceGoal, fullActivitiesLoaded).isPostRace;

        // The readiness nav follows what the page would open — hidden with no
        // goal unless the archive still has a race's recap to show.
        syncReadinessNav();

        const goalRow = $('#pacey-goal-row');
        if (goalRow) goalRow.hidden = noGoal || postRace;
        const overviewRecap = $('#pacey-overview-recap');
        if (overviewRecap && noGoal) overviewRecap.hidden = true;
        const goalSectionTitle = $('#pacey-goal-section-title');
        if (goalSectionTitle && noGoal) goalSectionTitle.textContent = tr('Your running');
        // The course belongs to a race — with no goal there is nothing to
        // map, and the section stays out of the way entirely.
        const courseSection = $('#pacey-course-section');
        if (courseSection) courseSection.hidden = noGoal;

        const note = $('#pacey-no-goal-note');
        if (note) note.hidden = !noGoal;
        const suggestionsBox = $('#pacey-goal-suggestions');
        // Post-race keeps the sheet reachable from the recap's "Explore my
        // next goal" — only an ordinary goal (or no mode at all) hides it.
        if (!noGoal && !postRace && suggestionsBox) suggestionsBox.hidden = true;

        if (noGoal) {
            // With no live goal the readiness page's only job is the archive:
            // render its default recap (or leave it empty when there is no
            // history) before the blanket hides below land last.
            renderReadinessRecap(postRaceState(raceGoal, fullActivitiesLoaded), raceGoal);
            // Every race-shaped surface the AI payload would paint is hidden
            // outright, so a stale cached response cannot repaint them.
            ['pacey-overall-insight', 'pacey-overall-insight-skeleton',
             'pacey-big-picture-section', 'pacey-overview-pillars-section',
             'pacey-readiness-analysis'].forEach((id) => {
                const el = document.getElementById(id);
                if (el) el.hidden = true;
            });
            showRadarSkeleton(false);
            if (sidebarGoalEl) sidebarGoalEl.textContent = '';
            const settingsGoal = $('#pacey-settings-profile-goal');
            if (settingsGoal) settingsGoal.textContent = tr('No race goal');
        }
        // The goal-shaped controls go with the goal: the sidebar's goal row
        // (empty text + edit pencil) and, inside settings, both the edit
        // shortcut and the opt-out itself — there is nothing left to opt
        // out of once it is chosen.
        const sidebarGoalRow = $('.pacey-sidebar-goal-row');
        if (sidebarGoalRow) sidebarGoalRow.hidden = noGoal;
        ['pacey-reset-goal-btn', 'pacey-settings-reset-goal-btn',
         'pacey-settings-nogoal-btn'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.hidden = noGoal;
        });
    }

    // Apply the no-goal choice locally after the server has accepted it —
    // clears the goal and everything derived from it (AI cache, coach plan,
    // course) exactly like a goal change would, then repaints the dashboard.
    function applyNoGoalModeLocally() {
        raceGoal = null;
        setGoalMode('no_goal');
        // Ephemeral demo — the account's stored goal stays put.
        if (!demoEphemeral) localStorage.removeItem('pacey_race_goal');
        clearAICache();
        clearCoachCache();
        cancelCoachBuild();
        coachLoaded = false;
        coachLoadedWeekKey = '';
        coachPlanData = null;
        coachEditingDate = null;
        coachSyncedDates.clear();
        lastRadarData = null;
        lastMileageWeeks = null;
        // Snapshot the activities the pace chart last drew before clearing —
        // it is re-rendered from them below so the goal line drops immediately
        // instead of waiting for the next fetch.
        const paceDistSnapshot = lastPaceDistActivities;
        lastPaceDistActivities = null;
        lastHrPaceActivities = null;
        // The goal pace line on the pace chart keys off raceGoalPaceMs — it
        // recomputes to 0 on the next activity render, but zero it now so a
        // re-render from stored data cannot draw a line for a goal that is gone.
        raceGoalPaceMs = 0;
        // The course belonged to the goal; the server already cleared the
        // persistent copy, so only this browser's state needs resetting.
        resetCourseLocal(true);
        // A suggestions fetch made before the choice was saved must not paint
        // over the dashboard it lands on.
        invalidateGoalSuggestions();
        applyGoalModeChrome();
        // Re-render the pace chart from stored data so the goal line
        // disappears immediately rather than on the next fetch.
        if (paceDistSnapshot) renderPaceDistribution(paceDistSnapshot);
    }

    // Save the no-goal choice to the server (a real session writes the
    // tombstone; demo mode applies it locally). Controls are locked and the
    // previous mode/goal are kept when the save fails — the error is shown
    // inline beside the control that was clicked.
    let noGoalSavePending = false;
    async function saveNoGoalMode(opts = {}) {
        if (noGoalSavePending) return;
        noGoalSavePending = true;
        const errorEl = opts.errorEl || null;
        const modal = opts.modal || null;
        if (errorEl) errorEl.hidden = true;
        if (opts.button) setButtonLoading(opts.button, true);
        if (modal) setModalControlsDisabled(modal, true);
        let saved = false;
        // The accepted reference is captured here — in demo mode it comes
        // from the goal's own result, which must be read before the goal is
        // cleared below.
        let acceptedReference = null;
        try {
            if (window.__demoMode) {
                acceptedReference = derivePaceReferenceFromGoal(raceGoal);
                saved = true;
            } else {
                const resp = await apiCall('POST', 'onboarding', { mode: 'no_goal' }, true);
                const data = await resp.json().catch(() => ({}));
                if (resp.ok) {
                    // The server's own reference — the race just archived —
                    // is preferred over anything derived locally.
                    acceptedReference = data.pace_reference || null;
                    saved = true;
                } else if (errorEl) {
                    errorEl.textContent = coach(data.error) || tr('Could not save that choice. Please try again.');
                    errorEl.hidden = false;
                }
            }
        } catch (err) {
            if (errorEl) {
                errorEl.textContent = tr('Network error. Please try again.');
                errorEl.hidden = false;
            }
        }
        noGoalSavePending = false;
        if (opts.button) setButtonLoading(opts.button, false);
        if (modal) setModalControlsDisabled(modal, false);
        if (saved) {
            // The reference lands before the local clear so the chart's
            // immediate re-render already centres on the actual finish.
            setPaceReference(acceptedReference);
            applyNoGoalModeLocally();
            // Entering no-goal mode retires the live goal — the readiness
            // page's job is now the archive's default recap, not a race
            // picked earlier. showDashboard's loadPastRaces paints it once
            // the refreshed list lands.
            clearPastRaceSelection();
            if (typeof opts.closeModal === 'function') opts.closeModal();
            showDashboard();
        }
    }

    // --- Next-goal suggestions ---------------------------------------------
    // The four fixed distance options, each carrying an estimate the server
    // derives from the latest actual finish or recent running — plain GET,
    // ordinary skeleton. The optional coach's-perspective prose is a second
    // request that fills the cards' AI-shimmer slots when it lands.

    // Bumped per fetch: a late response after a mode/user change must never
    // paint over the dashboard's current state.
    let goalSuggestionsReq = 0;
    // The rendered list is kept so "Use this distance" can read back the
    // option it came from.
    let goalSuggestionsData = [];

    // Retire anything a suggestions fetch could still deliver — called from
    // every seam where the account or mode it was loaded under has changed
    // (logout, a no-goal save, a new goal, a canonical reconcile) and from
    // closeGoalSuggestions. The sheet stays dismissed: hiding it here means
    // a redraw or a late response can never bring it back on its own.
    function invalidateGoalSuggestions() {
        goalSuggestionsReq++;
        goalSuggestionsData = [];
        const box = $('#pacey-goal-suggestions');
        if (box) box.hidden = true;
    }

    // The element that last opened the sheet — closeGoalSuggestions hands
    // focus back to it when it is still on the page rather than stranding
    // focus on a node that just went hidden.
    let goalSuggestionsTrigger = null;

    // What demo mode shows for the four distances — a complete worked example
    // built on the same sample runner as the rest of the demo (a 10K in
    // 48:30), so the sheet reads exactly like the real one. The figures are
    // frozen mock data, never computed, and the coach's prose is supplied
    // text — no request is ever made for it.
    function demoGoalOptions() {
        return [
            { purpose: '5K', distance_km: 5, title: 'Build speed',
              target_time: '0:23:15', target_pace_sec: 279, source: 'demo', source_label: '',
              explanation: 'A shorter race gives this sample runner room to work on speed after a 48:30 10K. The next step is building faster sessions gradually while keeping easy runs comfortable.' },
            { purpose: '10K', distance_km: 10, title: 'Find a steady rhythm',
              target_time: '0:48:30', target_pace_sec: 291, source: 'demo', source_label: '',
              explanation: 'Another 10K offers a familiar distance for practising a steadier effort from start to finish. This starting time matches the sample result; a faster target would need support from later training.' },
            { purpose: 'Half Marathon', distance_km: 21.1, title: 'Build endurance',
              target_time: '1:47:00', target_pace_sec: 6420 / 21.1, source: 'demo', source_label: '',
              explanation: 'A half marathon shifts the focus from speed toward holding an effort for longer. The sample time is a distance-based estimate, so longer runs and a consistent training block matter more than the number alone.' },
            { purpose: 'Marathon', distance_km: 42.2, title: 'Take on a longer block',
              target_time: '3:43:10', target_pace_sec: 13390 / 42.2, source: 'demo', source_label: '',
              explanation: 'A marathon is a longer-term option rather than an immediate next step. This estimate does not establish endurance readiness; the sample runner would need a substantial long-run base and enough time to build the block.' },
        ];
    }

    // One ruled row per option: distance and purpose lead, the title
    // supports, and the proposed time (with its /km pace) or an honest
    // more-data note sits beside the evidence label. The expanded detail
    // holds just the coach's perspective and the pick button — the estimate
    // caveat lives once at section level, in the intro.
    function renderGoalSuggestions(suggestions) {
        const listEl = $('#pacey-goal-suggestions-list');
        if (!listEl) return;
        listEl.innerHTML = suggestions.map((s, i) => {
            const hasTime = !!s.target_time;
            const paceLine = (hasTime && s.target_pace_sec > 0)
                ? `<span class="pacey-goal-suggestion-pace">${escapeHtml(formatPace(1000 / s.target_pace_sec))} /km</span>`
                : '';
            const targetBlock = hasTime
                ? `<span class="pacey-goal-suggestion-time">${escapeHtml(s.target_time)}</span>${paceLine}`
                : `<span class="pacey-goal-suggestion-need">${escapeHtml(coach(s.source_label) || tr('More running data needed for an estimate.'))}</span>`;
            const sourceLine = (hasTime && s.source_label)
                ? `<span class="pacey-goal-suggestion-source">${escapeHtml(coach(s.source_label))}</span>` : '';
            return `
            <div class="pacey-goal-suggestion">
                <button class="pacey-goal-suggestion-toggle" type="button" aria-expanded="false" aria-controls="pacey-goal-suggestion-detail-${i}" data-suggestion-index="${i}">
                    <span class="pacey-goal-suggestion-main">
                        <span class="pacey-goal-suggestion-distance">${escapeHtml(tr(s.purpose || ''))} · ${escapeHtml(String(s.distance_km))} km</span>
                        <span class="pacey-goal-suggestion-title">${escapeHtml(tr(s.title || ''))}</span>
                    </span>
                    <span class="pacey-goal-suggestion-target">${targetBlock}</span>
                    ${sourceLine}
                    <svg class="pacey-goal-suggestion-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
                </button>
                <div class="pacey-goal-suggestion-detail pacey-disclosure" id="pacey-goal-suggestion-detail-${i}" inert aria-hidden="true">
                    <div class="pacey-disclosure-inner">
                        <div class="pacey-goal-suggestion-detail-inner">
                            <div class="pacey-goal-suggestion-why" id="pacey-goal-suggestion-why-${i}" data-explain-state="pending" aria-live="polite">
                                <div class="pacey-ai-insight-loading" role="status" aria-label="${tr('Generating coach perspective')}"><span class="pacey-goal-suggestion-why-label">${skeletonWord(18)}</span><p class="pacey-goal-suggestion-why-text">${skeletonCopy(160)}</p></div>
                            </div>
                            <button class="pacey-btn pacey-btn-secondary pacey-btn-inline pacey-goal-suggestion-use" type="button" data-use-suggestion="${i}">${hasTime ? tr('Use this starting goal') : tr('Use this distance')}</button>
                        </div>
                    </div>
                </div>
            </div>`;
        }).join('');
    }

    // The options sheet while it loads: the four rows below with bars for words.
    function goalSuggestionsSkeletonHtml() {
        return `
            <div class="pacey-goal-suggestion" aria-hidden="true">
                <div class="pacey-goal-suggestion-toggle pacey-skeleton-row">
                    <span class="pacey-goal-suggestion-main">
                        <span class="pacey-goal-suggestion-distance">${skeletonWord(15)}</span>
                        <span class="pacey-goal-suggestion-title">${skeletonWord(16)}</span>
                    </span>
                    <span class="pacey-goal-suggestion-target">
                        <span class="pacey-goal-suggestion-time">${skeletonWord(7)}</span>
                        <span class="pacey-goal-suggestion-pace">${skeletonWord(8)}</span>
                    </span>
                    <span class="pacey-goal-suggestion-chevron"></span>
                </div>
            </div>`.repeat(4);
    }

    // A coach's explanation lands in the option's own slot — labelled only
    // once real prose exists, so a pending shimmer never wears the label.
    function attachGoalExplanation(index, text) {
        const option = goalSuggestionsData[index];
        const slot = $(`#pacey-goal-suggestion-why-${index}`);
        if (!option || !slot) return;
        option.explanation = text;
        slot.setAttribute('data-explain-state', 'ready');
        slot.innerHTML = `<span class="pacey-goal-suggestion-why-label">${tr('Coach&rsquo;s perspective')}</span><p class="pacey-goal-suggestion-why-text">${escapeHtml(coach(text))}</p>`;
    }

    // One slot's honest note — when the prose cannot be had (demo, no key,
    // AI trouble, evidence that moved mid-flight) it says so plainly rather
    // than wearing a fake coach's voice.
    function markGoalExplanationUnavailable(i, message = '') {
        const slot = $(`#pacey-goal-suggestion-why-${i}`);
        if (slot) {
            slot.setAttribute('data-explain-state', 'unavailable');
            slot.innerHTML = `<p class="pacey-goal-suggestion-why-unavailable">${tr('The coach&rsquo;s perspective isn&rsquo;t available for this option.')}</p>`;
            if (message) slot.firstElementChild.textContent = coach(message);
        }
    }

    function markGoalExplanationsUnavailable(message) {
        goalSuggestionsData.forEach((s, i) => markGoalExplanationUnavailable(i, message));
    }

    // Phase two: the options are already on screen and usable — this request
    // only adds the coach's prose. Same token and hidden-sheet guards as the
    // options fetch, so a late answer can never reopen or repaint a sheet
    // the runner has dismissed.
    async function loadGoalExplanations(req) {
        const box = $('#pacey-goal-suggestions');
        try {
            const resp = await apiCallWithAuthRetry('GET', 'onboarding?explain=true');
            const data = await resp.json().catch(() => ({}));
            if (req !== goalSuggestionsReq || !box || box.hidden) return;
            if (resp.ok && data.explanation_status === 'available'
                    && Array.isArray(data.suggestions)) {
                await coachReady(data.suggestions.map(opt => opt && opt.explanation).filter(Boolean));
                if (req !== goalSuggestionsReq || box.hidden) return;
                const byPurpose = {};
                data.suggestions.forEach((opt) => {
                    if (opt && typeof opt.explanation === 'string' && opt.explanation.trim()) {
                        byPurpose[opt.purpose] = opt;
                    }
                });
                goalSuggestionsData.forEach((s, i) => {
                    const opt = byPurpose[s.purpose];
                    if (!opt) return;
                    // The prose describes the evidence the AI was shown — if
                    // the estimate moved between the two requests (a result
                    // corrected on another device, say) the explanation
                    // belongs to numbers the runner never saw. Mark that
                    // option unavailable rather than attach stale prose.
                    if (opt.target_time !== s.target_time
                            || opt.source !== s.source
                            || opt.source_label !== s.source_label) {
                        markGoalExplanationUnavailable(i);
                        return;
                    }
                    attachGoalExplanation(i, opt.explanation);
                });
                // Options the AI said nothing about still get the honest note.
                goalSuggestionsData.forEach((s, i) => {
                    if (!s.explanation) markGoalExplanationUnavailable(i);
                });
                return;
            }
            markGoalExplanationsUnavailable(limitMessage(resp, data));
        } catch (err) {
            if (req !== goalSuggestionsReq || !box || box.hidden) return;
            markGoalExplanationsUnavailable();
        }
    }

    function showGoalSuggestionsError(message) {
        const listEl = $('#pacey-goal-suggestions-list');
        const status = $('#pacey-goal-suggestions-status');
        if (listEl) listEl.innerHTML = '';
        if (status) {
            status.innerHTML = `${escapeHtml(message)} <button class="pacey-btn pacey-btn-secondary pacey-btn-inline pacey-goal-suggestions-retry" type="button">${tr('Retry')}</button>`;
            status.hidden = false;
        }
    }

    async function loadGoalSuggestions() {
        const box = $('#pacey-goal-suggestions');
        if (!box) return;
        const req = ++goalSuggestionsReq;
        // The demo note belongs to demo renders only — every real load
        // clears it so switching accounts restores the plain intro.
        const demoNote = $('#pacey-goal-suggestions-demo');
        if (demoNote) demoNote.hidden = true;
        // Demo sessions have no server evidence — the four distances render
        // from frozen mock data with supplied coach prose, and neither the
        // options fetch nor the explain request is ever made.
        if (window.__demoMode || !sessionToken || sessionToken === 'demo') {
            goalSuggestionsData = demoGoalOptions();
            renderGoalSuggestions(goalSuggestionsData);
            goalSuggestionsData.forEach((s, i) => attachGoalExplanation(i, s.explanation));
            if (demoNote) demoNote.hidden = false;
            return;
        }
        try {
            const resp = await apiCallWithAuthRetry('GET', 'onboarding');
            const data = await resp.json().catch(() => ({}));
            // A newer request — or the note being re-hidden by a mode change —
            // wins; never paint stale options over a changed dashboard.
            if (req !== goalSuggestionsReq || box.hidden) return;
            if (!resp.ok || !Array.isArray(data.suggestions)) {
                showGoalSuggestionsError(coach(data.error) || tr('Could not load suggestions.'));
                return;
            }
            goalSuggestionsData = data.suggestions;
            renderGoalSuggestions(data.suggestions);
            // The list arrived under the runner's pointer but focus is still
            // back on "Explore my next goal" — hand it to the first option.
            const firstRow = $('#pacey-goal-suggestions-list .pacey-goal-suggestion-toggle');
            if (firstRow) firstRow.focus();
            // The coach's prose follows on its own request — selection and
            // dismissal never wait on it.
            loadGoalExplanations(req);
        } catch (err) {
            if (req !== goalSuggestionsReq || box.hidden) return;
            showGoalSuggestionsError(tr('Network error. Please try again.'));
        }
    }

    // Reveal the suggestions sheet and fetch — shared by the no-goal note and
    // the post-race recap. Always lands on the overview, where it lives. The
    // element that opened it is remembered so closing can hand focus back —
    // buttons do not always take DOM focus on click, so it is passed rather
    // than read back from document.activeElement.
    function openGoalSuggestions(trigger) {
        const box = $('#pacey-goal-suggestions');
        const list = $('#pacey-goal-suggestions-list');
        const status = $('#pacey-goal-suggestions-status');
        if (!box || !list) return;
        goalSuggestionsTrigger = trigger || document.activeElement || null;
        box.hidden = false;
        if (status) status.hidden = true;
        // Ordinary skeleton lines while the options themselves load — the
        // coach's prose gets its own AI shimmer inside each card later.
        list.innerHTML = goalSuggestionsSkeletonHtml();
        // Smooth-scroll unless the runner has asked for reduced motion.
        const reduceMotion = window.matchMedia
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        goToPage('overview', () => {
            box.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
        });
        loadGoalSuggestions();
    }

    // Explicit dismissal: the sheet hides, outstanding requests are retired,
    // and focus goes back to whatever opened it. The dismissal holds across
    // redraws — nothing but another Explore opens the sheet again.
    function closeGoalSuggestions() {
        invalidateGoalSuggestions();
        const trigger = goalSuggestionsTrigger;
        goalSuggestionsTrigger = null;
        if (trigger && trigger.isConnected !== false && !trigger.hidden) {
            try { trigger.focus(); } catch (e) {}
        }
    }

    // Kept for the back affordance below: a flow that once cleared the local
    // goal before opening onboarding used it to restore on Back. The current
    // replace flow keeps the goal until save, so nothing sets it now.
    let onboardingReturnSnapshot = null;

    // Show onboarding step 1. The back affordance only appears when there is
    // a dashboard behind it — a first-run account has nothing to return to.
    function openOnboardingScreen() {
        const backBtn = $('#pacey-onboard-back');
        if (backBtn) backBtn.hidden = !(isNoGoalMode() || raceGoal || onboardingReturnSnapshot);
        showScreen(onboardScreen);
        // Move focus into the form — otherwise it stays on the control that
        // opened this screen, which is now hidden.
        const firstField = $('#pacey-race-name');
        if (firstField) firstField.focus();
    }

    // A suggestion prefills the standalone goal dialog but never saves: race
    // name and race date are the runner's own, and the goal is only written
    // by the form's submit. The name is kept for the callers that knew it,
    // but the destination is the goal modal — picking an option no longer
    // opens the first-run onboarding screen.
    function prefillOnboardingFromSuggestion(s) {
        if (!s) return;
        // An existing goal is replaced rather than edited: the suggestion is
        // a starting point for the next goal, not a tweak to the current one.
        openEditGoalPopup({
            mode: raceGoal ? 'replace' : 'create',
            suggestion: s,
        });
    }

    // The written recap, cached in localStorage against the result it describes.
    // Keyed on the result rather than the goal so linking a different run
    // regenerates, and so a stale paragraph cannot follow a corrected time.
    const RACE_RECAP_CACHE_KEY = 'pacey_race_recap_v1';

    // Shown in place of the coach's read when it cannot be written. Deliberately
    // plain and short: the result figures beside it are the substance, so this
    // only has to say why the paragraph is missing rather than apologise at length.
    const RACE_RECAP_UNAVAILABLE = "The coach's read isn't available right now.";

    function raceRecapCacheKey(state) {
        const r = state.raceResult || {};
        return `${r.date || ''}|${r.duration_min || ''}|${r.distance_km || ''}`;
    }

    function readRaceRecapCache(state) {
        try {
            const raw = localStorage.getItem(RACE_RECAP_CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return parsed && parsed.key === raceRecapCacheKey(state) ? parsed.text : null;
        } catch (err) {
            return null;
        }
    }

    function writeRaceRecapCache(state, text) {
        if (demoEphemeral) return; // Visit-only demo — nothing is stored.
        try {
            localStorage.setItem(RACE_RECAP_CACHE_KEY, JSON.stringify({
                key: raceRecapCacheKey(state),
                text,
            }));
        } catch (err) {
            // Quota or private mode — the recap simply regenerates next time.
        }
    }

    // Fill the recap paragraph. Both the overview and the readiness page carry a
    // [data-recap-prose] container, so one fetch fills whichever is on screen.
    //
    // The container starts with a placeholder rather than being hidden, because
    // the coach's read is a labelled part of the recap — leaving it out entirely
    // made the whole thing read as a results table. So every exit path here has
    // to replace that placeholder, including the failure one.
    async function loadRaceRecapProse(state, goal) {
        if (!state.detected) return;
        const targets = $$('[data-recap-prose]');
        if (!targets.length) return;

        const setText = async (text) => {
            await coachReady([text]);
            targets.forEach(el => { el.textContent = coach(text); });
        };

        // The server keeps the paragraph on the goal, so a second device already
        // has it: check-session hands the goal over with the recap attached. This
        // is the copy that survives a cleared browser, and it is checked before
        // the local cache for that reason.
        //
        // The key is verified rather than trusted — a goal can arrive carrying a
        // recap written for a run that has since been re-linked, and showing the
        // old paragraph for the new result would be worse than showing nothing.
        const fromGoal = goal && goal.race_recap;
        if (fromGoal && fromGoal.text && fromGoal.key === raceRecapCacheKey(state)) {
            // Warm the local copy on the way through, so a later load that cannot
            // reach the server still renders the paragraph.
            writeRaceRecapCache(state, fromGoal.text);
            setText(fromGoal.text);
            return;
        }

        const cached = readRaceRecapCache(state);
        if (cached) {
            setText(cached);
            return;
        }

        // Demo mode has no server to write the paragraph, so the showcase uses a
        // fixed one — the rest of the demo's AI content is mocked the same way.
        if (window.__demoMode) {
            setText(getMockRaceRecap());
            return;
        }

        try {
            const resp = await apiCall('POST', 'coach-plan', {
                action: 'race-recap',
                race_result: state.raceResult,
            });
            const data = await resp.json();
            if (!resp.ok || !data.recap) {
                setText(limitMessage(resp, data) || RACE_RECAP_UNAVAILABLE);
                return;
            }
            writeRaceRecapCache(state, data.recap);
            setText(data.recap).then(() => targets.forEach(fadeInContent));
            // The server stored this paragraph on the goal; mirror it locally so
            // a re-render — a theme change, a page switch — reads it without a
            // second call, and so it survives a reload.
            if (raceGoal && !data.cached) {
                raceGoal.race_recap = { text: data.recap, key: raceRecapCacheKey(state) };
                try {
                    if (!demoEphemeral) localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
                } catch (err) {
                    // Quota or private mode — the server copy is the durable one.
                }
            }
        } catch (err) {
            // The figures stand on their own, so this is not worth an alert — but
            // it should not leave the block shimmering forever either.
            console.warn('Race recap unavailable:', err);
            setText(RACE_RECAP_UNAVAILABLE);
        }
    }

    // =========================================================================
    // Linking a race result
    // =========================================================================
    //
    // Reached from the recap when no run matched the goal: the runner points at
    // the right activity, or uploads the GPX for a run that never reached
    // Garmin. Either way the result is theirs rather than an inference from a
    // date, and it is attached to the goal so it survives the activity ageing
    // out of the cached first page — and reaches their other devices through the
    // existing goal sync.

    // Attach a result to the goal, locally and on the server, then re-render the
    // recap in place. The local copy is written first so the UI is correct even
    // if the sync fails.
    async function saveRaceResult(result) {
        if (!raceGoal) return;
        // Remember which run the result pointed at before it moves — its
        // cached insight was written for the old story.
        const previousActivityId = raceGoal.race_result && raceGoal.race_result.activity_id != null
            ? String(raceGoal.race_result.activity_id) : null;
        if (result) raceGoal.race_result = result;
        else delete raceGoal.race_result;
        // Until the server confirms it, the result exists only here.
        if (!window.__demoMode) raceGoal.race_result_unsaved = true;
        const newActivityId = result && result.activity_id != null
            ? String(result.activity_id) : null;
        // The server writes the run's read against the context it resolves, so
        // a changed linkage makes a stored insight on the affected runs
        // obsolete. Drop only those in-memory entries — the button comes back
        // and the next view asks for a read written for the new story.
        [previousActivityId, newActivityId].forEach(id => {
            if (id) {
                activityInsights.delete(id);
                renderActivityInsightSlots(id);
            }
        });
        // The stored paragraph describes the old result, so it goes with it. The
        // key check in loadRaceRecapProse would catch the mismatch anyway, but
        // dropping it here keeps the local goal honest rather than carrying a
        // recap nothing matches.
        delete raceGoal.race_recap;
        try {
            // An ephemeral demo's result lives in memory only.
            if (!demoEphemeral) {
                localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
                localStorage.removeItem(RACE_RECAP_CACHE_KEY);
            }
        } catch (err) {
            // Quota or private mode — the server copy below is the durable one.
        }

        // The live goal changed — an archive view would now sit over stale
        // context, so the readiness page resumes the current race's own recap.
        clearPastRaceSelection();
        const state = postRaceState(raceGoal, fullActivitiesLoaded);
        renderGoalSpecifics(raceGoal);
        applyRaceRecapMode(state, raceGoal);
        loadRaceRecapProse(state, raceGoal);

        if (window.__demoMode) return;
        if (!await pushRaceResult()) {
            window.PaceyOverlays?.toast(tr("Your result isn't saved to your account yet. Pacey will try again."), { tone: 'error' });
        }
    }

    // Send the result held here to the account. While that has not worked the
    // goal keeps its race_result_unsaved mark, so reconcileServerRaceGoal sends
    // it again instead of replacing it with the server's older copy.
    async function pushRaceResult() {
        const goal = raceGoal;
        const result = goal.race_result || null;
        try {
            const resp = await apiCallWithAuthRetry('POST', 'coach-plan', { action: 'race-result', race_result: result });
            if (!resp.ok) return false;
        } catch (err) {
            return false;
        }
        // Another result or goal may have been saved here in the meantime.
        if (raceGoal !== goal || (goal.race_result || null) !== result) return true;
        delete goal.race_result_unsaved;
        try {
            localStorage.setItem('pacey_race_goal', JSON.stringify(goal));
        } catch (err) { /* quota or private mode */ }
        return true;
    }

    // Candidate runs for the manual link: running activities within a week of
    // race day, whether or not they matched the distance. The point of this
    // screen is that the automatic match found nothing, so it deliberately does
    // not pre-filter by distance — it flags a close one instead.
    function raceLinkCandidates(goal) {
        if (!goal || !goal.race_date) return [];
        const raceMs = new Date(String(goal.race_date).slice(0, 10) + 'T00:00:00').getTime();
        const dayMs = 86400000;
        const dayOf = (a) => new Date(String(a.start_time || '').slice(0, 10) + 'T00:00:00').getTime();
        return fullActivitiesLoaded
            .filter(a => {
                if (!isRunningActivity(a) || !a.start_time) return false;
                const t = dayOf(a);
                return isFinite(t) && Math.abs(t - raceMs) <= 7 * dayMs;
            })
            .sort((a, b) => {
                // Nearest to race day first, then longest — the race is both.
                const da = Math.abs(dayOf(a) - raceMs);
                const db = Math.abs(dayOf(b) - raceMs);
                return da !== db ? da - db : (b.distance || 0) - (a.distance || 0);
            });
    }

    // A candidate link or a GPX parse is in flight — the dialog locks as one
    // unit so a second click cannot start a competing save.
    let linkRacePending = false;
    function setLinkRacePending(pending) {
        linkRacePending = pending;
        setModalControlsDisabled($('#pacey-link-race-modal'), pending);
    }

    function openLinkRaceModal() {
        const modal = $('#pacey-link-race-modal');
        const list = $('#pacey-link-race-list');
        if (!modal || !list) return;

        const goalKm = raceGoal ? goalDistanceKm(raceGoal) : 0;
        const candidates = raceLinkCandidates(raceGoal);

        if (!candidates.length) {
            list.innerHTML = `<p class="pacey-link-race-empty">${tr('No runs from that week are loaded. Upload the GPX below, or open Activities and load more first.')}</p>`;
        } else {
            list.innerHTML = candidates.map(a => {
                const km = parseFloat(a.distance) || 0;
                // Flagged, not filtered — the runner decides, but the goal
                // distance is the likeliest one so it should not need hunting for.
                const near = goalKm > 0 && Math.abs(km - goalKm) <= goalKm * RACE_DISTANCE_TOLERANCE;
                const date = a.start_time ? parseDate(a.start_time).toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' }) : '—';
                return `
                    <button class="pacey-link-race-item${near ? ' is-near' : ''}" type="button" data-link-index="${fullActivitiesLoaded.indexOf(a)}">
                        <span class="pacey-link-race-item-date">${escapeHtml(date)}</span>
                        <span class="pacey-link-race-item-name">${escapeHtml(a.name || tr('Run'))}</span>
                        <span class="pacey-link-race-item-meta">${km ? `${Math.round(km * 10) / 10} km` : '—'} · ${formatDuration(a.duration)}</span>
                    </button>`;
            }).join('');
        }

        const status = $('#pacey-link-race-status');
        if (status) status.hidden = true;
        // Reopening always starts unlocked — a previous in-flight flag would
        // otherwise wedge the dialog closed if the modal was reopened after a
        // programmatic close.
        setLinkRacePending(false);
        modal.hidden = false;
    }

    function closeLinkRaceModal() {
        const modal = $('#pacey-link-race-modal');
        if (modal) modal.hidden = true;
    }

    // A run recorded on something that never reached Garmin. Parsed in the
    // browser with the same parser as the course card, and the finish time is
    // taken from the first and last trackpoint timestamps.
    async function linkRaceFromGpx(file) {
        const status = $('#pacey-link-race-status');
        const setStatus = (msg) => {
            if (!status) return;
            status.textContent = msg;
            status.hidden = !msg;
        };
        if (linkRacePending) return;
        if (!file || !window.PaceyCourse) return;
        if (file.size > COURSE_MAX_BYTES) {
            setStatus(tr('That file is too large to read.'));
            return;
        }

        // Lock the dialog before the async parse/save starts — a second file
        // pick or candidate click would race this write.
        setLinkRacePending(true);
        setStatus(tr('Reading the file…'));
        try {
            const parsed = PaceyCourse.parseGpx(await file.text());
            if (!parsed.points || parsed.points.length < 2) {
                setStatus(tr('That file has no track points we can read.'));
                return;
            }
            // computeCourse takes the point list, not the parse result.
            const course = PaceyCourse.computeCourse(parsed.points);
            const times = parsed.points.map(p => p.time).filter(Boolean);
            const startMs = times.length ? Date.parse(times[0]) : NaN;
            const endMs = times.length ? Date.parse(times[times.length - 1]) : NaN;
            const durationMin = isFinite(startMs) && isFinite(endMs) && endMs > startMs
                ? (endMs - startMs) / 60000
                : 0;
            if (!durationMin) {
                setStatus(tr('That file has no timestamps, so we cannot read a finish time from it.'));
                return;
            }

            const distanceKm = course.distanceKm || 0;
            await saveRaceResult({
                activity_id: null,
                date: times.length ? String(times[0]).slice(0, 10) : localDateIso(),
                distance_km: distanceKm,
                duration_min: durationMin,
                avg_pace_ms: distanceKm > 0 ? (distanceKm * 1000) / (durationMin * 60) : 0,
                avg_hr: null,
                elevation_gain: course.gainM || 0,
                source: 'gpx',
                linked_at: new Date().toISOString(),
            });
            closeLinkRaceModal();
        } catch (err) {
            setStatus(tr('We could not read that file.'));
        } finally {
            setLinkRacePending(false);
        }
    }

    // =========================================================================
    // Readiness review modal
    // =========================================================================
    //
    // Post-race the six-area analysis gives way to the recap on both pages, so
    // this is the only way back to it. The data is the snapshot the server froze
    // onto the goal on race day (`race_readiness`), which survives the AI cache
    // expiring; the local AI cache is the fallback for goals saved before the
    // snapshot existed.

    // The pre-race analysis to show, or null when there is nothing to review.
    // Shape matches the AI radar payload: { dimensions, overall }.
    function readinessReviewData() {
        const snapshot = raceGoal && raceGoal.race_readiness;
        const snapData = (snapshot || {}).data || {};
        if ((snapData.dimensions || []).length) {
            return { data: snapData, generatedAt: snapshot.generated_at || snapData.generated_at || '' };
        }
        // Demo mode has no server snapshot, so it reviews the same mocks the rest
        // of the demo's readiness content is built from.
        if (window.__demoMode) {
            return { data: { dimensions: getMockPillars().dimensions, overall: getMockOverallInsight() }, generatedAt: '' };
        }
        const cached = readAICache();
        if (cached && (cached.dimensions || []).length) {
            return { data: cached, generatedAt: cached.generated_at || '' };
        }
        return null;
    }

    // Read a time the server saved. Stamps saved before it named their zone are
    // UTC, which the Date constructor would take for the runner's local time.
    function serverTime(iso) {
        const text = String(iso);
        const zoneless = /T\d\d:/.test(text) && !/(Z|[+-]\d\d:?\d\d)$/.test(text);
        return new Date(zoneless ? `${text}Z` : iso);
    }

    // The date the analysis was written, as a short "Aug 30". Empty when the
    // timestamp is missing or unparseable, so the line simply omits it.
    function formatReviewDate(iso) {
        if (!iso) return '';
        // A bare date (YYYY-MM-DD) is read as UTC midnight by the Date
        // constructor, which lands on the previous day west of Greenwich — so it
        // is parsed as local midnight instead, matching the rest of the app.
        const d = String(iso).length === 10 ? new Date(`${iso}T00:00:00`) : serverTime(iso);
        if (isNaN(d.getTime())) return '';
        return d.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
    }

    // A radar chart built for the modal, kept out of radarCharts so a page
    // re-render can never tear it down. Destroyed when the modal closes.
    let reviewRadarChart = null;

    function openReadinessReviewModal(override = null) {
        const modal = $('#pacey-readiness-review-modal');
        if (!modal) return;

        // The live goal's snapshot by default. An archived race passes its own
        // through `override`, so the same modal can review any past race.
        const review = override || readinessReviewData();
        const empty = $('#pacey-readiness-review-empty');
        const radarWrap = modal.querySelector('.pacey-readiness-review-radar');
        const overallEl = $('#pacey-readiness-review-overall');
        const pillarsEl = $('#pacey-readiness-review-pillars');
        const whenEl = $('#pacey-readiness-review-when');

        if (!review) {
            // Nothing to show — say so plainly rather than opening an empty card.
            if (empty) empty.hidden = false;
            if (radarWrap) radarWrap.hidden = true;
            if (overallEl) { overallEl.hidden = true; overallEl.innerHTML = ''; }
            if (pillarsEl) { pillarsEl.hidden = true; pillarsEl.innerHTML = ''; }
            if (whenEl) whenEl.textContent = '';
            modal.hidden = false;
            return;
        }

        if (empty) empty.hidden = true;
        if (radarWrap) radarWrap.hidden = false;
        // The CTA is dropped here: it points at the readiness page, which now
        // shows the recap rather than the analysis.
        if (overallEl) { overallEl.hidden = false; overallEl.innerHTML = overallInsightHtml(review.data.overall || {}, false); }
        if (pillarsEl) { pillarsEl.hidden = false; pillarsEl.innerHTML = pillarInsightsHtml(review.data.dimensions || []); }
        // The intro line carries the analysis date when we have one.
        const dateStr = formatReviewDate(review.generatedAt);
        if (whenEl) whenEl.textContent = dateStr ? tr(', analysed {date}', { date: dateStr }) : '';

        modal.hidden = false;

        // The radar needs a laid-out canvas, so it is built after the modal is
        // visible — a hidden canvas measures 0x0 and would draw NaN coordinates.
        if (reviewRadarChart) { reviewRadarChart.destroy(); reviewRadarChart = null; }
        const canvas = modal.querySelector('.pacey-readiness-review-canvas');
        if (canvas) reviewRadarChart = buildRadarChart(canvas, radarValuesFromData(review.data));
    }

    function closeReadinessReviewModal() {
        const modal = $('#pacey-readiness-review-modal');
        if (modal) modal.hidden = true;
        // Free the chart; the canvas is rebuilt on the next open.
        if (reviewRadarChart) { reviewRadarChart.destroy(); reviewRadarChart = null; }
    }

    // =========================================================================
    // Past races
    // =========================================================================
    //
    // A finished race is archived server-side when the next goal replaces it, so
    // its recap and pre-race readiness survive the overwrite. This is that list,
    // newest first — the way back to a race after the goal has moved on.

    // Identity for an archived race, mirroring the server's _race_history_key:
    // race date + result date + duration, else the recap fingerprint, else ''.
    function pastRaceIdentity(entry) {
        const result = (entry || {}).race_result || null;
        if (result && Object.keys(result).length) {
            return [entry.race_date || '', result.date || '', result.duration_min || ''].join('|');
        }
        const recapKey = ((entry || {}).race_recap || {}).key || '';
        return recapKey ? `recap:${recapKey}` : '';
    }

    // The archived race the readiness page is showing right now, if any. An
    // explicit selection wins; no-goal mode defaults to the latest race with
    // a real result — or the newest entry when none has one. With a live goal
    // and no selection the page stays on the current race.
    function currentPastRace() {
        if (!pastRaces || !pastRaces.length) return null;
        if (selectedPastRaceKey != null || selectedPastRaceIndex != null) {
            const found = selectedPastRaceKey
                ? pastRaces.find(e => pastRaceIdentity(e) === selectedPastRaceKey)
                : null;
            // A vanished identity falls back to the latest entry rather than
            // to whatever now sits in the old slot. Only entries with no
            // identity at all keep the index pin. History arrives newest
            // first, so index 0 is the latest.
            return found || (selectedPastRaceKey ? null : pastRaces[selectedPastRaceIndex]) || pastRaces[0];
        }
        if (isNoGoalMode()) {
            return pastRaces.find(e => {
                const d = ((e || {}).race_result || {}).duration_min;
                return Number.isFinite(d) && d > 0;
            }) || pastRaces[0];
        }
        return null;
    }

    // Post-race state for an archived race, built from the entry's own stored
    // result only — history is a closed record: there is nothing to match
    // against current activities and nothing to wait on, so no pending state.
    function pastRaceState(entry) {
        const result = (entry && entry.race_result) || null;
        if (!result || !Number.isFinite(result.duration_min) || result.duration_min <= 0) {
            return { isPostRace: true, detected: false, pending: false, raceResult: null };
        }
        const targetSec = goalTargetSeconds(entry);
        const finishSec = Math.round(result.duration_min * 60);
        const comparable = Number.isFinite(targetSec) && targetSec > 0
            && Number.isFinite(finishSec) && finishSec > 0;
        return {
            isPostRace: true,
            detected: true,
            raceResult: result,
            achieved: comparable ? finishSec <= targetSec : null,
            deltaSeconds: comparable ? finishSec - targetSec : null,
        };
    }

    function selectPastRace(entry) {
        selectedPastRaceKey = pastRaceIdentity(entry) || null;
        selectedPastRaceIndex = (pastRaces || []).indexOf(entry);
        if (selectedPastRaceIndex < 0) selectedPastRaceIndex = null;
    }
    function clearPastRaceSelection() {
        selectedPastRaceKey = null;
        selectedPastRaceIndex = null;
    }

    // Re-run everything the archive drives once it (re)loads — the readiness
    // nav, and the readiness page when it depends on the archive. A current
    // goal's own readiness or recap is never touched here.
    function syncPastRaceSelection() {
        syncReadinessNav();
        if (selectedPastRaceKey == null && selectedPastRaceIndex == null && !isNoGoalMode()) return;
        renderReadinessRecap(postRaceState(raceGoal, fullActivitiesLoaded), raceGoal);
    }

    // Fetch the history and reveal the entrance when there is anything to show.
    // Called on dashboard load; the list is small and read whole.
    async function loadPastRaces() {
        if (window.__demoMode) {
            // Nothing to look back on: the demo's race is still ahead, so no
            // race has been archived yet.
            pastRaces = [];
            syncPastRacesButton();
            syncPastRaceSelection();
            return;
        }
        try {
            const resp = await apiCallWithAuthRetry('GET', 'coach-plan?action=history');
            const data = await resp.json();
            pastRaces = resp.ok && Array.isArray(data.history) ? data.history : [];
        } catch (err) {
            // Offline — leave the entrance hidden rather than open an empty list.
            pastRaces = [];
        }
        syncPastRacesButton();
        syncPastRaceSelection();
        // A #readiness hash opened before the archive was known was redirected
        // to the overview. Now that a race exists the page has a recap to show
        // — go there, unless the runner has since navigated somewhere else.
        if (pastRaces.length && isNoGoalMode() && getPageFromHash() === 'readiness') {
            navigateTo('readiness');
        }
    }

    // The entrance stays out of sight until there is a race to look back at, so
    // it never adds a dead control to a title row. There is one in each title
    // row that carries it — the Readiness page and the overview's goal section.
    function syncPastRacesButton() {
        const hasRaces = !!(pastRaces && pastRaces.length);
        $$('.pacey-past-races-btn').forEach(btn => { btn.hidden = !hasRaces; });
    }

    // One archived race: a collapsed row that expands to the coach's read and a
    // way into the six-area review that stood before it. Collapsible because the
    // list can hold many races — closed rows keep it scannable.
    function pastRaceEntryHtml(goal, index) {
        const r = goal.race_result || {};
        const finish = r.duration_min ? formatFinishTime(Math.round(r.duration_min * 60)) : '';
        const date = formatReviewDate(goal.race_date || r.date);
        const meta = [date, finish].filter(Boolean).join(' · ');
        const recap = (goal.race_recap || {}).text || '';
        const readiness = (goal.race_readiness || {}).data || {};
        const hasReadiness = !!(readiness.dimensions || []).length;
        // Every race starts collapsed so the history remains scannable until
        // the runner chooses an entry to review.
        const panelId = `pacey-past-race-panel-${index}`;
        // "View recap" points the readiness page at this archive entry;
        // "Review readiness" opens its stored six-area snapshot in place.
        const actions = [
            `<button class="pacey-btn pacey-btn-secondary pacey-btn-inline pacey-past-race-view-recap" type="button" data-past-race-view="${index}">${tr('View recap')}</button>`,
            hasReadiness ? `<button class="pacey-btn pacey-btn-secondary pacey-btn-inline pacey-past-race-review" type="button" data-past-race-index="${index}">${tr('Review readiness')}</button>` : '',
        ].filter(Boolean).join('');
        return `
            <article class="pacey-past-race">
                <button class="pacey-past-race-head" type="button" data-past-race-toggle aria-expanded="false" aria-controls="${panelId}">
                    <span class="pacey-past-race-name">${escapeHtml(goal.race_name || tr(goal.purpose || 'Race'))}</span>
                    ${meta ? `<span class="pacey-past-race-meta">${escapeHtml(meta)}</span>` : ''}
                    <svg class="pacey-past-race-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
                </button>
                <div class="pacey-past-race-panel" id="${panelId}" inert aria-hidden="true">
                    <div class="pacey-past-race-panel-inner">
                        ${recap ? `<p class="pacey-past-race-recap">${escapeHtml(coach(recap))}</p>` : ''}
                        <div class="pacey-past-race-actions">${actions}</div>
                    </div>
                </div>
            </article>`;
    }

    function openPastRacesModal() {
        const modal = $('#pacey-past-races-modal');
        const list = $('#pacey-past-races-list');
        const empty = $('#pacey-past-races-empty');
        if (!modal || !list) return;

        const races = pastRaces || [];
        list.innerHTML = races.map(pastRaceEntryHtml).join('');
        list.hidden = !races.length;
        if (empty) empty.hidden = !!races.length;
        modal.hidden = false;
    }

    function closePastRacesModal() {
        const modal = $('#pacey-past-races-modal');
        if (modal) modal.hidden = true;
    }

    // Wiring — the recap blocks are re-rendered on every mode change, so the
    // buttons are handled by delegation rather than bound per render.
    (function bindRaceRecapControls() {
        // Async because linking a candidate run awaits the goal save while
        // the modal stays locked.
        document.addEventListener('click', async (e) => {
            const actionBtn = e.target.closest('[data-recap-action]');
            if (actionBtn) {
                const action = actionBtn.getAttribute('data-recap-action');
                if (action === 'link') openLinkRaceModal();
                // A goal after a finished race replaces it — replace mode
                // opens blank rather than offering the old goal's fields as
                // the new one's starting point.
                if (action === 'new-goal') openEditGoalPopup({ mode: 'replace', trigger: actionBtn });
                // From a historical recap — a fresh goal, not a replacement:
                // the same standalone create dialog the overview offers.
                if (action === 'set-goal') openEditGoalPopup({ mode: 'create', trigger: actionBtn });
                if (action === 'review-readiness') {
                    // On a historical recap the button carries the archive
                    // index, so the review opens that race's stored snapshot
                    // rather than the live goal's.
                    const idx = actionBtn.getAttribute('data-past-race-index');
                    const archived = idx != null ? (pastRaces || [])[Number(idx)] : null;
                    if (archived) {
                        const snapshot = archived.race_readiness || {};
                        openReadinessReviewModal({
                            data: snapshot.data || {},
                            generatedAt: snapshot.generated_at || '',
                        });
                    } else {
                        openReadinessReviewModal();
                    }
                }
                // Next-goal options — the suggestions sheet lives on the
                // overview, so the button navigates there first if needed.
                if (action === 'explore') openGoalSuggestions(actionBtn);
                // Run without a goal — saved server-side as the account-wide
                // tombstone; post-race there is no live plan to warn about, so
                // the save runs straight through.
                if (action === 'no-goal') {
                    // Locking the recap sheet keeps its other goal actions
                    // (explore, new goal, link) from mutating state mid-save.
                    saveNoGoalMode({
                        button: actionBtn,
                        modal: actionBtn.closest('.pacey-race-recap'),
                        errorEl: actionBtn.closest('.pacey-race-recap')
                            ?.querySelector('.pacey-race-recap-nogoal-error'),
                    });
                }
                return;
            }
            // Expand or collapse one goal suggestion row — the details (and the
            // "Use this distance" action) sit behind the row's own toggle.
            const sugToggle = e.target.closest('.pacey-goal-suggestion-toggle');
            if (sugToggle) {
                const detail = sugToggle.parentElement
                    && sugToggle.parentElement.querySelector('.pacey-goal-suggestion-detail');
                if (detail) {
                    // aria-expanded on the toggle is the authoritative state —
                    // the helper mirrors it onto the panel's class, inert and
                    // aria-hidden so rapid toggles can't drift apart.
                    const open = sugToggle.getAttribute('aria-expanded') !== 'true';
                    sugToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
                    setDisclosureExpanded(detail, open, sugToggle);
                }
                return;
            }
            // "Use this starting goal" / "Use this distance" — the sheet
            // closes and the standalone goal dialog opens prefilled from
            // the option; nothing is saved until the runner submits the
            // form themselves. closeGoalSuggestions has already returned
            // focus to the sheet's opener, which becomes the dialog's
            // return-focus target.
            const useBtn = e.target.closest('[data-use-suggestion]');
            if (useBtn) {
                const s = goalSuggestionsData[Number(useBtn.getAttribute('data-use-suggestion'))];
                closeGoalSuggestions();
                prefillOnboardingFromSuggestion(s);
                return;
            }
            // The X close — an explicit dismiss that also retires any
            // in-flight options or explanation requests.
            if (e.target.closest('.pacey-goal-suggestions-close')) {
                closeGoalSuggestions();
                return;
            }
            // A failed suggestions fetch offers a Retry in its status line.
            if (e.target.closest('.pacey-goal-suggestions-retry')) {
                const list = $('#pacey-goal-suggestions-list');
                const status = $('#pacey-goal-suggestions-status');
                if (status) status.hidden = true;
                if (list) list.innerHTML = goalSuggestionsSkeletonHtml();
                loadGoalSuggestions();
                return;
            }
            // Past races — the entrance sits in two title rows, so it is handled
            // by delegation rather than bound per element.
            if (e.target.closest('[data-past-races-open]')) {
                openPastRacesModal();
                return;
            }
            // Expand or collapse one archived race. The card carries the open
            // state; CSS animates the panel to the content's own height.
            const raceToggle = e.target.closest('[data-past-race-toggle]');
            if (raceToggle) {
                const card = raceToggle.closest('.pacey-past-race');
                if (card) {
                    const open = card.classList.toggle('is-open');
                    raceToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
                    setDisclosureExpanded(
                        card.querySelector('.pacey-past-race-panel'), open, raceToggle);
                }
                return;
            }
            // A candidate run in the link modal — the index points back into the
            // loaded list, so the result carries the activity's own figures.
            const item = e.target.closest('[data-link-index]');
            if (item) {
                // Ignore the pick while a link/GPX write is already running —
                // the buttons are disabled anyway, this is the belt-and-braces
                // check for programmatic or rapid keyboard clicks.
                if (linkRacePending) return;
                const activity = fullActivitiesLoaded[Number(item.getAttribute('data-link-index'))];
                if (activity) {
                    setLinkRacePending(true);
                    const status = $('#pacey-link-race-status');
                    if (status) {
                        status.textContent = tr('Linking your run…');
                        status.hidden = false;
                    }
                    try {
                        await saveRaceResult(raceResultFromActivity(activity));
                        closeLinkRaceModal();
                    } finally {
                        setLinkRacePending(false);
                    }
                }
                return;
            }
            // "View recap" on an archived race — point the readiness page at
            // that entry, close the picker, and navigate there. The repaint
            // runs before the navigation so the page is already the recap.
            const viewRecap = e.target.closest('[data-past-race-view]');
            if (viewRecap) {
                const entry = (pastRaces || [])[Number(viewRecap.getAttribute('data-past-race-view'))];
                if (entry) {
                    selectPastRace(entry);
                    renderReadinessRecap(postRaceState(raceGoal, fullActivitiesLoaded), raceGoal);
                    syncReadinessNav();
                    closePastRacesModal();
                    goToPage('readiness');
                }
                return;
            }
            // Review readiness on an archived race — the index points back into
            // the loaded history, so the modal gets that race's own snapshot.
            const pastRace = e.target.closest('[data-past-race-index]');
            if (pastRace) {
                const entry = (pastRaces || [])[Number(pastRace.getAttribute('data-past-race-index'))];
                if (entry) {
                    const snapshot = entry.race_readiness || {};
                    openReadinessReviewModal({
                        data: snapshot.data || {},
                        generatedAt: snapshot.generated_at || '',
                    });
                }
            }
        });

        const closeBtn = $('#pacey-link-race-close');
        if (closeBtn) closeBtn.addEventListener('click', closeLinkRaceModal);
        const modal = $('#pacey-link-race-modal');
        if (modal) {
            // Backdrop dismissal is ignored while a link is in flight — the
            // save writes to the goal, so it must not lose its context.
            modal.addEventListener('click', (e) => { if (e.target === modal && !linkRacePending) closeLinkRaceModal(); });
        }
        const skipBtn = $('#pacey-link-race-skip');
        if (skipBtn) skipBtn.addEventListener('click', () => {
            if (linkRacePending) return;
            closeLinkRaceModal();
            openEditGoalPopup();
        });
        const fileInput = $('#pacey-link-race-file');
        if (fileInput) {
            fileInput.addEventListener('change', () => {
                const file = fileInput.files && fileInput.files[0];
                // Reset so re-picking the same file fires change again.
                fileInput.value = '';
                if (file) linkRaceFromGpx(file);
            });
        }

        // Readiness review modal — close button and backdrop, the same pattern
        // as the link-race modal above.
        const reviewClose = $('#pacey-readiness-review-close');
        if (reviewClose) reviewClose.addEventListener('click', closeReadinessReviewModal);
        const reviewModal = $('#pacey-readiness-review-modal');
        if (reviewModal) {
            reviewModal.addEventListener('click', (e) => { if (e.target === reviewModal) closeReadinessReviewModal(); });
        }

        // Past races — its modal controls, bound once. The entrance button is
        // handled by delegation in the click listener above.
        const pastRacesClose = $('#pacey-past-races-close');
        if (pastRacesClose) pastRacesClose.addEventListener('click', closePastRacesModal);
        const pastRacesModal = $('#pacey-past-races-modal');
        if (pastRacesModal) {
            pastRacesModal.addEventListener('click', (e) => { if (e.target === pastRacesModal) closePastRacesModal(); });
        }

        // Historical view chrome — "Back" clears the selection so the page
        // resumes the current goal's own readiness or recap. The archive
        // picker stays on the Past races button in the title row.
        const readinessBackBtn = $('#pacey-readiness-back-btn');
        if (readinessBackBtn) readinessBackBtn.addEventListener('click', () => {
            clearPastRaceSelection();
            // The current race's recap is rebuilt fresh, so its read block is
            // a shimmer again — refill it the same way the live render does.
            // A no-op when the current view has no detected result to read.
            const state = postRaceState(raceGoal, fullActivitiesLoaded);
            renderReadinessRecap(state, raceGoal);
            syncReadinessNav();
            loadRaceRecapProse(state, raceGoal);
        });
    })();

    // Turn the two form pickers into the stored pair. The four standard types
    // carry their own distance; "Custom" takes the number and unit the runner
    // typed. Returns null when Custom is picked with no usable number, so the
    // caller fails validation rather than saving a zero distance.
    function formGoalDistance(purposeValue, customValue, customUnit) {
        if (purposeValue === 'Custom') {
            const n = parseFloat(customValue);
            if (!isFinite(n) || n <= 0) return null;
            return { distance: n, distance_unit: customUnit || 'km' };
        }
        const km = RACE_DISTANCE_KM[purposeValue];
        return km ? { distance: km, distance_unit: 'km' } : null;
    }

    // The custom distance field only exists for the "Custom" race type, so it is
    // revealed on demand instead of sitting there for the four standard types.
    function bindCustomDistanceToggle(selectId, fieldId) {
        const select = document.getElementById(selectId);
        const field = document.getElementById(fieldId);
        if (!select || !field) return;
        const sync = () => { field.hidden = select.value !== 'Custom'; };
        select.addEventListener('change', sync);
        sync();
    }

    bindCustomDistanceToggle('pacey-purpose', 'pacey-custom-distance-field');
    bindCustomDistanceToggle('pacey-edit-purpose', 'pacey-edit-custom-distance-field');

    // Target pace as M:SS per km, or '' when the distance or time is missing or
    // unparseable — each caller decides what an absent pace should look like,
    // rather than this having to guess for both of them.
    function goalPacePerKm(goal) {
        const distKm = goalDistanceKm(goal);
        if (!(distKm > 0) || !goal.time_target) return '';
        // Accepts H:MM:SS or MM:SS
        const parts = goal.time_target.split(':').map(Number);
        let totalSec = 0;
        if (parts.length === 3) totalSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
        else if (parts.length === 2) totalSec = parts[0] * 60 + parts[1];
        if (!(totalSec > 0)) return '';
        // Round to whole seconds before splitting. Rounding the remainder on its
        // own can land on 60 and print a pace like "4:60".
        const paceSec = Math.round(totalSec / distKm);
        return `${Math.floor(paceSec / 60)}:${String(paceSec % 60).padStart(2, '0')}`;
    }

    // Race detail on the readiness page — the goal the six scores are measured
    // against, so the radar below has something to be read against before it
    // gives a verdict.
    function renderRaceDetail(goal) {
        const card = $('#pacey-race-detail');
        if (!card) return;
        if (!goal) { card.hidden = true; return; }

        const pace = goalPacePerKm(goal);

        $('#pacey-race-detail-name').textContent = goal.race_name || '—';
        $('#pacey-race-detail-date').textContent = goal.race_date
            ? new Date(goal.race_date + 'T00:00:00').toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric', year: 'numeric' })
            : '—';
        $('#pacey-race-detail-distance').textContent = goalDistanceLabel(goal) || '—';
        $('#pacey-race-detail-pace').textContent = pace ? `${pace} /km` : '—';

        card.hidden = false;
    }

    // Render the Race Goal panel with key metrics + countdown
    function renderGoalSpecifics(goal) {
        const grid = $('#pacey-goal-specifics-grid');
        if (!grid) return;

        // Compute countdown days to race date. This card is hidden entirely once
        // the race is done — the recap replaces it — so the countdown only ever
        // needs to count forward.
        let countdownValue = '--';
        let countdownLabel = tr('days to go');
        if (goal.race_date) {
            const raceDate = new Date(goal.race_date + 'T00:00:00');
            const today = demoClockNow();
            today.setHours(0, 0, 0, 0);
            const diffMs = raceDate - today;
            const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
            countdownValue = diffDays;
            countdownLabel = diffDays === 1 ? tr('day to go') : tr('days to go');
        }

        // Derive target pace from race distance + time target
        const targetPace = goalPacePerKm(goal) || '--';

        // Build stat tiles — value and unit render inline on the same line
        // Weekly target removed per design decision; countdown is rendered separately as a highlight
        // Race name is shown first (if set) as a full-width row, then the
        // remaining stats fill the 2-column grid: 1-2-2 layout
        const stats = [
            ...(goal.race_name ? [{ label: tr('Race Name'), value: goal.race_name, unit: '', fullWidth: true }] : []),
            { label: tr('Distance'), value: goalDistanceLabel(goal) || '--', unit: '' },
            { label: tr('Race Date'), value: goal.race_date ? new Date(goal.race_date + 'T00:00:00').toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric', year: 'numeric' }) : '--', unit: '' },
            { label: tr('Target Time'), value: goal.time_target || '--', unit: '' },
            { label: tr('Target Pace'), value: targetPace, unit: targetPace === '--' ? '' : '/km' },
        ];

        grid.innerHTML = stats.map(s => `
            <div class="pacey-goal-stat${s.fullWidth ? ' pacey-goal-stat--full' : ''}">
                <span class="pacey-goal-stat-label">${escapeHtml(s.label)}</span>
                <div class="pacey-goal-stat-value-row">
                    <span class="pacey-goal-stat-value">${escapeHtml(s.value)}</span>
                    ${s.unit ? `<span class="pacey-goal-stat-unit">${escapeHtml(s.unit)}</span>` : ''}
                </div>
            </div>
        `).join('');

        // Populate the countdown highlight in the top-right corner
        const countdownValueEl = $('#pacey-countdown-value');
        const countdownLabelEl = $('#pacey-countdown-label');
        if (countdownValueEl) countdownValueEl.textContent = countdownValue;
        if (countdownLabelEl) countdownLabelEl.textContent = countdownLabel;

    }

    // =========================================================================
    // Race Course (GPX)
    // =========================================================================
    //
    // Optional GPX upload. The file is parsed entirely in the browser by
    // PaceyCourse (pacey-course.js) — the raw track never leaves the device.
    // Only a distilled record (distance, filtered elevation, a simplified
    // route outline) is persisted and handed to the coach.
    //
    // The course is advisory: it is displayed and informs race-day advice, but
    // it deliberately does not change the goal time or the pace zones.

    const COURSE_CACHE_KEY = 'pacey_course_v1';
    // Larger files freeze the tab while parsing; a real course export is far
    // smaller than this.
    const COURSE_MAX_BYTES = 15 * 1024 * 1024;
    // The route is drawn into a fixed viewBox and scaled by CSS.
    const COURSE_VIEW_W = 300;
    const COURSE_VIEW_H = 200;
    // Points kept for the route trace. A 300x200 box can't resolve more, and
    // it keeps the stored record (local + server) small.
    const COURSE_ROUTE_POINTS = 200;

    let courseRecord = null;   // compact, renderable course record
    let courseChart = null;    // Chart.js elevation-profile instance
    let courseMap = null;      // MapLibre instance for the route map
    let goalMap = null;        // the pinned mini map in the Race Goal card
    let courseMapObserver = null;  // keeps the map canvases matched to their boxes
    let courseInsight = null;  // { text, fingerprint } — the coach's read
    // The read needs a verified session: a restored course paints before
    // check-session has proven the saved token, and firing the request early
    // spends a 401 and hides the block. This flips only on confirmed auth —
    // startup check-session success or a completed login — never on the token
    // merely being assigned.
    let courseAuthConfirmed = false;
    let courseInsightLoadingKey = null;  // fingerprint of the in-flight read

    // Resolve the course DOM lazily so a missing card can never throw.
    function courseEls() {
        return {
            card: $('#pacey-course-card'),
            drop: $('#pacey-course-drop'),
            input: $('#pacey-course-input'),
            loaded: $('#pacey-course-loaded'),
            name: $('#pacey-course-name'),
            meta: $('#pacey-course-meta'),
            routeLine: $('#pacey-course-route-line'),
            routeStart: $('#pacey-course-route-start'),
            routeEnd: $('#pacey-course-route-end'),
            map: $('#pacey-course-map'),
            routeSvg: $('#pacey-course-route-svg'),
            goalMapNote: $('#pacey-goal-map-note'),
            goalMap: $('#pacey-goal-map'),
            mapModal: $('#pacey-course-map-modal'),
            mapModalMap: $('#pacey-course-map-modal-map'),
            mapModalTitle: $('#pacey-course-map-modal-title'),
            mapModalClose: $('#pacey-course-map-modal-close'),
            chart: $('#pacey-course-chart'),
            stats: $('#pacey-course-stats'),
            insight: $('#pacey-course-insight'),
            insightText: $('#pacey-course-insight-text'),
            insightLoading: $('#pacey-course-insight-loading'),
            replace: $('#pacey-course-replace'),
            remove: $('#pacey-course-remove'),
            error: $('#pacey-course-error'),
        };
    }

    /** Thin the point list for the route trace (first and last always kept). */
    function downsamplePoints(points, max) {
        const limit = max || COURSE_ROUTE_POINTS;
        if (points.length <= limit) return points;
        const step = points.length / limit;
        const out = [];
        for (let i = 0; i < limit; i++) out.push(points[Math.floor(i * step)]);
        out.push(points[points.length - 1]);
        return out;
    }

    /**
     * Turn a computed course into the compact record we render and store.
     *
     * The record is deliberately self-contained — it carries the projected
     * route path and the downsampled profile, so it renders without the raw
     * track points and stays small enough for localStorage and Redis.
     */
    function makeCourseRecord(course, points, meta) {
        const routePoints = downsamplePoints(points);
        const route = PaceyCourse.buildRoutePath(routePoints, COURSE_VIEW_W, COURSE_VIEW_H, 12);
        return {
            version: 1,
            savedAt: new Date().toISOString(),
            meta: {
                name: meta.name || '',
                fileName: meta.fileName || '',
                hasElevation: !!course.hasElevation,
                source: meta.source || 'track',
                pointCount: course.pointCount,
            },
            stats: {
                distanceKm: PaceyCourse.round(course.distanceKm, 2),
                gainM: course.gainM === null ? null : Math.round(course.gainM),
                lossM: course.lossM === null ? null : Math.round(course.lossM),
                minEleM: course.minEleM === null ? null : Math.round(course.minEleM),
                maxEleM: course.maxEleM === null ? null : Math.round(course.maxEleM),
                avgGradePct: PaceyCourse.round(course.avgGradePct, 1),
                maxGradePct: PaceyCourse.round(course.maxGradePct, 1),
                gainPerKm: PaceyCourse.round(course.gainPerKm, 1),
                difficulty: course.difficulty,
            },
            gradeBuckets: course.gradeBuckets || [],
            profile: course.profile || [],
            route,
            // [longitude, latitude] pairs — the order GeoJSON and MapLibre use,
            // and the OPPOSITE of the GPX's own [lat, lon]. Rounded to ~1 m,
            // which is far tighter than any basemap, and keeps the record small.
            coords: routePoints.map(p => [PaceyCourse.round(p.lon, 5), PaceyCourse.round(p.lat, 5)]),
            aiSummary: PaceyCourse.buildAiSummary(course),
        };
    }

    /**
     * The course is titled after the race goal. The GPX's own <name> is an
     * export artefact ("Morning Run", a timestamp) and the file name is no
     * better, so neither is used.
     */
    function courseDisplayName() {
        if (window.__demoMode && courseRecord?.meta.demoEdition === 2026) return tr('Twincity Half Marathon · 2026 course');
        if (raceGoal && raceGoal.race_name) return raceGoal.race_name;
        return tr('Race course');
    }

    /** Name + one-line summary. Split out so the goal can re-title a course
        that was restored from cache before the goal was known. */
    function updateCourseHead() {
        const el = courseEls();
        if (!el.name || !courseRecord) return;
        el.name.textContent = courseDisplayName();
        const bits = [`${courseRecord.stats.distanceKm.toFixed(2)} km`];
        bits.push(courseRecord.meta.hasElevation
            ? tr('{n} m gain', { n: Math.round(courseRecord.stats.gainM) })
            : tr('no elevation data'));
        el.meta.textContent = bits.join(' · ');
    }

    /** Paint the card from the current record. Single render path — the
        freshly parsed course and the restored one both go through here. */
    function renderCourseRecord() {
        const el = courseEls();
        if (!el.card || !courseRecord) return;
        const rec = courseRecord;

        el.drop.hidden = true;
        el.error.hidden = true;
        el.loaded.hidden = false;

        updateCourseHead();

        if (rec.route && rec.route.d) {
            el.routeLine.setAttribute('d', rec.route.d);
            // Sketched dots, matching the markers on the map. The radius is in
            // the trace's own 300x200 viewBox units, not screen pixels.
            el.routeStart.setAttribute('d', sketchyCirclePath(rec.route.start.x, rec.route.start.y, 6.5));
            el.routeEnd.setAttribute('d', sketchyCirclePath(rec.route.end.x, rec.route.end.y, 6.5));

            // Same split treatment as the map: on a loop the two dots would sit
            // on top of each other, so the start dot takes the half-and-half
            // fill and the end dot is dropped. Set via style, because the class
            // rule for the start pin would otherwise win over an attribute.
            const closed = routeCloses(rec.coords);
            el.routeEnd.hidden = closed;
            el.routeStart.style.fill = closed ? 'url(#pacey-course-split)' : '';
        }

        renderCourseStats(rec);
        renderCourseChart(rec);
        renderCourseMap(rec);
        renderGoalMap(rec);
        renderCourseInsight(rec);
    }

    /** Course statistic tiles. */
    function renderCourseStats(rec) {
        const el = courseEls();
        const s = rec.stats;
        const tiles = [{ label: tr('Distance'), value: s.distanceKm.toFixed(2), unit: 'km' }];

        if (rec.meta.hasElevation) {
            const cap = (w) => w ? w.charAt(0).toUpperCase() + w.slice(1) : '--';
            tiles.push({ label: tr('Elevation gain'), value: Math.round(s.gainM).toLocaleString(), unit: 'm' });
            tiles.push({ label: tr('Elevation loss'), value: Math.round(s.lossM).toLocaleString(), unit: 'm' });
            tiles.push({ label: tr('High point'), value: Math.round(s.maxEleM).toLocaleString(), unit: 'm' });
            tiles.push({ label: tr('Low point'), value: Math.round(s.minEleM).toLocaleString(), unit: 'm' });
            tiles.push({ label: tr('Avg grade'), value: s.avgGradePct.toFixed(1), unit: '%' });
            tiles.push({ label: tr('Max grade'), value: s.maxGradePct.toFixed(1), unit: '%' });
            tiles.push({ label: tr('Terrain'), value: tr(cap(s.difficulty)), unit: '' });
        }

        el.stats.innerHTML = tiles.map(t => `
            <div class="pacey-course-stat">
                <span class="pacey-course-stat-label">${t.label}</span>
                <span class="pacey-course-stat-value">${escapeHtml(t.value)}${t.unit ? `<span class="pacey-course-stat-unit">${escapeHtml(t.unit)}</span>` : ''}</span>
            </div>
        `).join('');
    }

    /** Elevation profile. Uses the board's chart fonts and paper tokens so it
        matches the other charts, and the global roughness plugin supplies the
        hand-drawn stroke. */
    function renderCourseChart(rec) {
        const el = courseEls();
        if (!el.chart || typeof Chart === 'undefined') return;
        if (courseChart) { courseChart.destroy(); courseChart = null; }
        if (!rec.meta.hasElevation || !rec.profile.length) return;

        const canvas = el.chart;
        const style = getComputedStyle(canvas);
        const chartFonts = pinboardChartFonts(canvas);
        // The chart sits directly on the dark board, so it reads chalk-on-slate
        // rather than the ink-on-paper tokens the other charts use. The palette
        // is defined on the card in pinboard-course.css.
        const chartText = style.getPropertyValue('--pacey-course-chart-text').trim() || '#f4f1e8';
        const chartGrid = style.getPropertyValue('--pacey-course-chart-grid').trim() || 'rgba(244, 241, 232, 0.18)';
        const chartSurface = style.getPropertyValue('--pacey-course-chart-surface').trim() || '#2f3b35';
        const accent = style.getPropertyValue('--pacey-course-chart-line').trim() || '#8fc4ea';
        const chartFill = style.getPropertyValue('--pacey-course-chart-fill').trim() || 'rgba(143, 196, 234, 0.18)';

        courseChart = new Chart(canvas, {
            type: 'line',
            data: {
                datasets: [{
                    data: rec.profile.map(p => ({ x: p.km, y: p.ele })),
                    fill: true,
                    backgroundColor: chartFill,
                    borderColor: accent,
                    borderWidth: 2,
                    pointRadius: 0,
                    pointHitRadius: 12,
                    tension: 0.2,
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: { duration: 600, easing: 'easeOutQuart' },
                interaction: { mode: 'index', intersect: false },
                scales: {
                    x: {
                        type: 'linear',
                        min: 0,
                        // End the axis where the course ends. Without an explicit
                        // max, Chart.js extends the scale to the next round tick
                        // (a 21.1 km course would run to 25), leaving dead space
                        // past the finish line.
                        max: rec.stats.distanceKm,
                        title: { display: true, text: 'km', color: chartText, font: { family: chartFonts.body, size: 13 } },
                        ticks: { color: chartText, font: { family: chartFonts.body, size: 13 }, maxTicksLimit: 6 },
                        grid: { color: chartGrid, drawTicks: false },
                        border: { color: chartGrid },
                    },
                    y: {
                        title: { display: true, text: 'm', color: chartText, font: { family: chartFonts.body, size: 13 } },
                        ticks: { color: chartText, font: { family: chartFonts.body, size: 13 }, maxTicksLimit: 5 },
                        grid: { color: chartGrid, drawTicks: false },
                        border: { color: chartGrid },
                    }
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        displayColors: false,
                        padding: 8,
                        cornerRadius: 3,
                        backgroundColor: chartSurface,
                        titleColor: chartText,
                        bodyColor: chartText,
                        borderColor: chartGrid,
                        borderWidth: 1,
                        titleFont: { family: chartFonts.heading, size: 13 },
                        bodyFont: { family: chartFonts.body, size: 13 },
                        titleSpacing: 4,
                        titleMarginBottom: 10,
                        bodySpacing: 10,
                        callbacks: {
                            title: (items) => items.length ? `${items[0].parsed.x.toFixed(1)} km` : '',
                            label: (item) => `${Math.round(item.parsed.y)} m`,
                        },
                    },
                },
            },
        });
    }

    /**
     * A hachure tile for MapLibre's fill-pattern / background-pattern.
     *
     * Parallel pencil strokes over a base colour — the same treatment
     * chartjs-plugin-roughness gives the charts, which fill with rough.js
     * hachure by default. A pattern REPLACES a layer's fill-colour rather than
     * compositing over it, so the base colour is baked into the tile.
     *
     * `size` and `step` must divide evenly, and size must be a power of two,
     * or the tile will not repeat seamlessly.
     */
    function makeHachureImage(baseColor, strokeColor, size, step) {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = baseColor;
        ctx.fillRect(0, 0, size, size);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.2;
        ctx.lineCap = 'round';
        // 45° strokes. Drawing the family past both edges keeps each stroke
        // continuous across the tile seam.
        for (let i = -size; i < size * 2; i += step) {
            ctx.beginPath();
            // Vary the alpha a little so the shading reads as hand-drawn
            // rather than a machine-made hatch.
            ctx.globalAlpha = 0.45 + ((i / step) % 3) * 0.15;
            ctx.moveTo(i, 0);
            ctx.lineTo(i + size, size);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
        return ctx.getImageData(0, 0, size, size);
    }

    /** Draw a transparent, hand-sketched arrow for MapLibre line placement. */
    function makeCourseDirectionImage(strokeColor) {
        const canvas = document.createElement('canvas');
        canvas.width = 40;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 2.8;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // Two imperfect passes make the arrow read like pencil rather than a
        // filled navigation icon, while the transparent centre leaves the map visible.
        ctx.beginPath();
        ctx.moveTo(3, 12);
        ctx.quadraticCurveTo(15, 10.5, 33, 12);
        ctx.moveTo(25, 5);
        ctx.quadraticCurveTo(29, 8.5, 35, 12);
        ctx.quadraticCurveTo(30, 15.5, 25, 19);
        ctx.stroke();
        ctx.globalAlpha = 0.38;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(4, 13.5);
        ctx.quadraticCurveTo(17, 11.4, 32, 13);
        ctx.moveTo(24, 6.5);
        ctx.lineTo(34, 13);
        ctx.lineTo(25, 18);
        ctx.stroke();
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
    }

    /** A tiny route dot with its handwritten kilometre note sitting above it. */
    function makeCourseDistanceMarkerElement(km) {
        const marker = document.createElement('div');
        marker.className = 'pacey-course-distance-marker';
        marker.setAttribute('aria-label', tr('{n} kilometre mark', { n: km }));
        // Alternate the note's angle slightly so repeated markers feel written
        // onto the map rather than stamped from one rigid component.
        marker.style.setProperty('--pacey-distance-note-tilt', km % 10 === 0 ? '2deg' : '-3deg');

        const label = document.createElement('span');
        label.className = 'pacey-course-distance-marker-label';
        label.textContent = String(km);
        const dot = document.createElement('span');
        dot.className = 'pacey-course-distance-marker-dot';
        dot.setAttribute('aria-hidden', 'true');
        marker.append(label, dot);
        return marker;
    }

    /**
     * Read fixed-distance positions from the course helper, with an inline
     * fallback for a browser that cached an older helper beside fresh app code.
     */
    function courseDistanceMarkers(coords, intervalKm) {
        if (typeof PaceyCourse !== 'undefined' && typeof PaceyCourse.routeDistanceMarkers === 'function') {
            return PaceyCourse.routeDistanceMarkers(coords, intervalKm);
        }
        // Older cached pacey-course.js lacks routeDistanceMarkers but still
        // carries haversineM, so the same walk is replicated here.
        if (typeof PaceyCourse === 'undefined' || typeof PaceyCourse.haversineM !== 'function') return [];
        if (!Array.isArray(coords) || coords.length < 2) return [];
        const intervalM = Number(intervalKm) * 1000;
        if (!isFinite(intervalM) || intervalM <= 0) return [];
        const markers = [];
        let travelledM = 0;
        let nextM = intervalM;
        for (let i = 1; i < coords.length; i++) {
            const from = coords[i - 1];
            const to = coords[i];
            if (!Array.isArray(from) || !Array.isArray(to)) return [];
            const segmentM = PaceyCourse.haversineM(from[1], from[0], to[1], to[0]);
            if (!isFinite(segmentM) || segmentM <= 0) continue;
            while (nextM <= travelledM + segmentM + 1e-6) {
                const ratio = Math.min(1, Math.max(0, (nextM - travelledM) / segmentM));
                let deltaLon = to[0] - from[0];
                if (deltaLon > 180) deltaLon -= 360;
                if (deltaLon < -180) deltaLon += 360;
                let lon = from[0] + deltaLon * ratio;
                lon = ((lon + 540) % 360) - 180;
                markers.push({
                    km: nextM / 1000,
                    coordinate: [lon, from[1] + (to[1] - from[1]) * ratio],
                });
                nextM += intervalM;
            }
            travelledM += segmentM;
        }
        return markers;
    }

    /**
     * Close MapLibre's attribution panel.
     *
     * MapLibre's compact control opens itself on init — AttributionControl
     * ._updateCompact sets the `open` attribute, and only removes the compact
     * class when the map is narrower than 640px. On a wide panel that means the
     * full credit line sits on screen permanently. Closing it leaves the small
     * ⓘ button, so the credit is one tap away rather than hidden.
     */
    function collapseCourseAttribution(map) {
        if (!map) return;
        const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
        if (!attrib) return;
        attrib.removeAttribute('open');
        attrib.classList.remove('maplibregl-compact-show');
    }

    /**
     * Re-measure the map canvas against its container.
     *
     * The card is often laid out before the board is revealed — a course
     * restored from cache renders while the dashboard is still hidden — so
     * MapLibre can latch a stale canvas width and leave a gap down its right
     * edge. Guarded on a real size, because resizing a hidden container would
     * zero the canvas instead of fixing it.
     */
    function resizeCourseMap() {
        const el = courseEls();
        [
            [courseMap, el.map],
            [goalMap, el.goalMap],
            [courseModalMap, el.mapModalMap],
        ].forEach(([map, node]) => {
            if (!map || !node || !node.clientWidth || !node.clientHeight) return;
            map.resize();

            // Maps are built during page init, while the dashboard can still be
            // hidden — and a `display: none` container measures 0x0, so
            // MapLibre's fitBounds has no box to work with and latches a
            // nonsense camera. resize() fixes the canvas but NOT the camera,
            // which is why a cached course came back zoomed in. Re-apply the
            // original framing the first time we have a real box.
            const fit = map.__paceyFit;
            if (fit && !map.__paceyFitted) {
                map.fitBounds(fit.bounds, fit.options);
                map.__paceyFitted = true;
            } else if (fit && map === goalMap) {
                // The goal card's map stretches with the card and moves into
                // the recap, and nobody can pan it, so keep the whole route in
                // frame at every size.
                const padding = Math.round(Math.min(18, Math.max(8, node.clientHeight / 7)));
                map.fitBounds(fit.bounds, { ...fit.options, padding, duration: 0 });
            }
        });
    }

    /**
     * Keep every course map's canvas matched to its box.
     *
     * Created once and pointed at all three containers: they are stable for the
     * life of the page, and resizeCourseMap no-ops for a map that doesn't
     * exist or a container with no size yet.
     */
    function observeCourseMapBoxes() {
        if (typeof ResizeObserver === 'undefined' || courseMapObserver) return;
        const el = courseEls();
        courseMapObserver = new ResizeObserver(() => requestAnimationFrame(resizeCourseMap));
        [el.map, el.goalMap, el.mapModalMap].forEach((node) => {
            if (node) courseMapObserver.observe(node);
        });
    }

    /**
     * A hand-drawn-looking circle as an SVG path.
     *
     * The wobble is baked into the path rather than run through the sketch
     * filter, because that filter is tuned for the 300x200 route viewBox and
     * would be almost invisible at marker size.
     *
     * The shape is a true circle with a few gentle bulges, not a circle with
     * noise sprinkled on it. Per-point jitter is the obvious approach and it is
     * wrong: at any point count small enough to be readable it comes out as a
     * rounded polygon, because the variation happens once per point rather than
     * smoothly. Three low harmonics instead give a closed curve that stays
     * unmistakably a circle while clearly being drawn by hand — the first leans
     * the whole thing off centre (a pen circling something pushes out on one
     * side and cuts in on the other), the second makes it slightly oval, the
     * third adds the small lean of a wrist.
     *
     * Fixed amplitudes and phases, not random, so the same circle looks the
     * same on every render instead of twitching each time the map repaints.
     */
    const SKETCH_LEAN = 0.08;    // off-centre lean, 1 cycle round the circle
    const SKETCH_OVAL = 0.055;   // slightly oval, 2 cycles
    const SKETCH_WRIST = 0.03;   // wrist lean, 3 cycles

    function sketchyCirclePath(cx, cy, r) {
        const n = 16;
        const pts = [];
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2 - Math.PI / 2;
            const k = 1
                + SKETCH_LEAN * Math.cos(a - 0.6)
                + SKETCH_OVAL * Math.cos(2 * a + 1.1)
                + SKETCH_WRIST * Math.cos(3 * a + 2.4);
            pts.push([cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k]);
        }
        // Smooth through the points with quadratic segments anchored at the
        // midpoints, so the outline curves instead of faceting.
        let d = `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
        for (let i = 1; i <= n; i++) {
            const cur = pts[i % n];
            const next = pts[(i + 1) % n];
            const mx = (cur[0] + next[0]) / 2;
            const my = (cur[1] + next[1]) / 2;
            d += ` Q${cur[0].toFixed(2)} ${cur[1].toFixed(2)} ${mx.toFixed(2)} ${my.toFixed(2)}`;
        }
        return d + ' Z';
    }

    /**
     * A deliberately rough ring — the mark a coach makes circling something
     * with a pen.
     *
     * Rougher than sketchyCirclePath on purpose: the radius swings much
     * further, the shape is slightly elliptical, and the sweep laps past its
     * own start, which is what a hand-drawn circle actually looks like.
     */
    function sketchyRingPath(cx, cy, r) {
        // Same harmonics as the dot, pushed harder — this is the coach's pen
        // mark circling a point, drawn quickly and loosely. The squash also
        // varies as the pen lifts and settles, because a constant squash is
        // just a clean ellipse, which is the one shape a hand-drawn circle
        // never is. Runs slightly past a full lap so the stroke crosses its own
        // start, the way a real pen circle does.
        const n = 18;
        const turns = 1.14;
        const pts = [];
        for (let i = 0; i <= n; i++) {
            const a = (i / n) * Math.PI * 2 * turns - Math.PI / 2;
            const k = 1
                + (SKETCH_LEAN * 1.5) * Math.cos(a - 0.5)
                + (SKETCH_OVAL * 1.4) * Math.cos(2 * a + 1.3)
                + (SKETCH_WRIST * 1.4) * Math.cos(3 * a + 2.2);
            const squash = 0.93 + 0.04 * Math.cos(a + 0.8);
            pts.push([cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k * squash]);
        }
        let d = `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
        for (let i = 1; i < pts.length - 1; i++) {
            const cur = pts[i];
            const next = pts[i + 1];
            const mx = (cur[0] + next[0]) / 2;
            const my = (cur[1] + next[1]) / 2;
            d += ` Q${cur[0].toFixed(2)} ${cur[1].toFixed(2)} ${mx.toFixed(2)} ${my.toFixed(2)}`;
        }
        const last = pts[pts.length - 1];
        d += ` L${last[0].toFixed(2)} ${last[1].toFixed(2)}`;
        return d;
    }

    /**
     * Whether a route starts and finishes in the same place.
     *
     * Only the straight-line gap between the first and last track point is
     * available here — a real course can pass back near its start without
     * closing, so this is a heuristic, not a proof. The number below is the
     * whole of it.
     *
     * 400 m covers the GPS drift of a closed course plus the fact that a runner
     * starts and stops at slightly different spots, while staying far below the
     * separation of a genuine point-to-point race, where the start and finish
     * are at different venues. Raise it and a point-to-point course whose
     * endpoints happen to sit close starts being drawn as a loop, with the
     * finish marker disappearing.
     *
     * Shared by the map markers and the fallback trace so both treat a loop the
     * same way.
     */
    const ROUTE_CLOSES_M = 400;

    function routeCloses(coords) {
        if (!Array.isArray(coords) || coords.length < 2) return false;
        const a = coords[0];
        const b = coords[coords.length - 1];
        return PaceyCourse.haversineM(a[1], a[0], b[1], b[0]) < ROUTE_CLOSES_M;
    }

    /** A start or end dot for a MapLibre marker, drawn as a sketched circle. */
    function makeCourseMarkerElement(kind, size) {
        const px = size || 18;
        const wrap = document.createElement('div');
        wrap.className = `pacey-course-marker pacey-course-marker--${kind}`;
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', String(px));
        svg.setAttribute('height', String(px));
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', sketchyCirclePath(12, 12, 7.6));
        svg.appendChild(path);
        wrap.appendChild(svg);
        return wrap;
    }

    // SVG ids are document-global, and several maps can be on the page at once,
    // so each split dot's gradient needs its own.
    let splitGradientSeq = 0;

    /**
     * A single dot for a course that closes on itself.
     *
     * A loop starts and finishes in the same place, so two dots would simply
     * stack there with the red hiding the green. This splits the one dot down
     * the middle instead — green for the start, red for the finish — using a
     * hard-stop gradient, so the sketchy outline stays a single hand-drawn
     * stroke rather than two clipped halves.
     */
    function makeCourseSplitMarkerElement(size) {
        const px = size || 18;
        const wrap = document.createElement('div');
        wrap.className = 'pacey-course-marker pacey-course-marker--split';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', String(px));
        svg.setAttribute('height', String(px));
        svg.setAttribute('aria-hidden', 'true');

        const gradId = `pacey-course-split-${splitGradientSeq++}`;
        const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
        const grad = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
        grad.setAttribute('id', gradId);
        grad.setAttribute('x1', '0');
        grad.setAttribute('y1', '0');
        grad.setAttribute('x2', '1');
        grad.setAttribute('y2', '0');
        // The doubled 50% stop is what makes the edge hard rather than a blend.
        [['0', '#2f8f4e'], ['0.5', '#2f8f4e'], ['0.5', '#b83b2e'], ['1', '#b83b2e']]
            .forEach(([offset, color]) => {
                const stop = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
                stop.setAttribute('offset', offset);
                stop.setAttribute('stop-color', color);
                grad.appendChild(stop);
            });
        defs.appendChild(grad);
        svg.appendChild(defs);

        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', sketchyCirclePath(12, 12, 7.6));
        path.setAttribute('fill', `url(#${gradId})`);
        svg.appendChild(path);

        wrap.appendChild(svg);
        return wrap;
    }

    /**
     * A hand-drawn red ring — the coach's pen mark circling a point on the
     * route. Hollow, and sketched like the dots so the two match.
     */
    function makeCourseRingElement(size) {
        const px = size || 44;
        const wrap = document.createElement('div');
        wrap.className = 'pacey-course-ring';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 56 56');
        svg.setAttribute('width', String(px));
        svg.setAttribute('height', String(px));
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        // Sits well inside the viewBox: the exaggerated wobble needs room, or
        // the stroke clips at the edge.
        path.setAttribute('d', sketchyRingPath(28, 28, 19));
        svg.appendChild(path);
        wrap.appendChild(svg);
        return wrap;
    }

    /**
     * Add the course route and the coloured-pencil shading to a loaded map.
     *
     * Shared by the inline card map and the full-screen modal so the two can
     * never drift apart.
     */
    function applyCourseRouteLayers(map, coords, opts) {
        const options = opts || {};
        // Guide colours come from the host card's component tokens; the
        // fallbacks are the same paper-and-pencil values for any container
        // that does not define them.
        const mapStyle = getComputedStyle(map.getContainer());
        const routeColor = mapStyle.getPropertyValue('--pacey-course-map-route').trim() || '#2f6fb0';
        map.addSource('pacey-course-route', {
            type: 'geojson',
            data: {
                type: 'Feature',
                properties: {},
                geometry: { type: 'LineString', coordinates: coords },
            },
        });
        map.addLayer({
            id: 'pacey-course-route',
            type: 'line',
            source: 'pacey-course-route',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': routeColor, 'line-width': 3 },
        });

        // Modal-only visual guides: transparent sketch arrows stamped along
        // the line for direction, plus a numbered dot every cumulative 5 km.
        // The inline card map stays a plain picture, so only callers passing
        // showRouteGuides get these layers.
        if (options.showRouteGuides) {
            map.addImage('pacey-course-direction', makeCourseDirectionImage(routeColor), { pixelRatio: 2 });
            // `symbol-placement: 'line'` stamps the arrow along the route and
            // MapLibre rotates each stamp with the line's direction.
            map.addLayer({
                id: 'pacey-course-directions',
                type: 'symbol',
                source: 'pacey-course-route',
                layout: {
                    'symbol-placement': 'line',
                    'symbol-spacing': 110,
                    'icon-image': 'pacey-course-direction',
                    'icon-size': 1.75,
                    'icon-rotation-alignment': 'map',
                    'icon-pitch-alignment': 'map',
                    'icon-keep-upright': false,
                    'icon-allow-overlap': true,
                },
            });

            // DOM markers avoid a dependency on the basemap's symbol fonts and
            // remain legible while the interactive modal is panned or zoomed.
            courseDistanceMarkers(coords, 5).forEach((marker) => {
                new maplibregl.Marker({
                    element: makeCourseDistanceMarkerElement(marker.km),
                    anchor: 'bottom',
                    // The dot is 0.5rem tall; shifting half its height down
                    // places the dot's centre, rather than the note, on the route.
                    offset: [0, 4],
                })
                    .setLngLat(marker.coordinate)
                    .addTo(map);
            });
        }

        // Start and end dots. DOM markers rather than a MapLibre layer, so the
        // sketchy outline stays crisp at every zoom (a layer would scale with
        // the map) and the colours match the fallback trace's pins. They are
        // torn down with the map, so nothing leaks between renders.
        const markerSize = options.markerSize || 18;
        // Bigger than the dots by design: the ring is a pen mark drawn around
        // them, and the exaggerated wobble needs the clearance.
        const ringSize = options.ringSize || 44;
        const start = coords[0];
        const end = coords[coords.length - 1];

        // A loop starts and finishes in the same place, so two dots would stack
        // with the red hiding the green. A closed course gets one dot split
        // down the middle instead.
        const closes = routeCloses(coords);

        if (closes) {
            new maplibregl.Marker({ element: makeCourseSplitMarkerElement(markerSize) })
                .setLngLat(start)
                .addTo(map);
        } else {
            new maplibregl.Marker({ element: makeCourseMarkerElement('start', markerSize) })
                .setLngLat(start)
                .addTo(map);
            new maplibregl.Marker({ element: makeCourseMarkerElement('end', markerSize) })
                .setLngLat(end)
                .addTo(map);
        }

        // The coach's pen mark: one ring when the course closes on itself, two
        // when it is point-to-point, where a single ring could not cover both.
        new maplibregl.Marker({ element: makeCourseRingElement(ringSize) })
            .setLngLat(start)
            .addTo(map);
        if (!closes) {
            new maplibregl.Marker({ element: makeCourseRingElement(ringSize) })
                .setLngLat(end)
                .addTo(map);
        }

        // Shade the basemap like coloured pencil. Each surface gets a hachure
        // tile ([base colour, stroke]) built at runtime, then the layer is
        // switched to it via fill-pattern / background-pattern. Every step is
        // matched on the paint property the layer actually declares, so a style
        // revision is a no-op rather than a throw.
        const SURFACES = {
            paper: ['#f3eee3', '#e7dfcd'],
            water: ['#cfe3f1', '#a9c8dd'],
            park: ['#e6e8d4', '#c6cba9'],
            landcover: ['#e9e1cf', '#cec2a2'],
            landuse: ['#eee6d5', '#d6cbb0'],
            building: ['#e5dcc6', '#cbbfa3'],
        };
        Object.entries(SURFACES).forEach(([key, [base, stroke]]) => {
            map.addImage(`pacey-hachure-${key}`, makeHachureImage(base, stroke, 32, 8), { pixelRatio: 2 });
        });

        map.getStyle().layers.forEach((layer) => {
            try {
                const src = layer['source-layer'];
                const paint = layer.paint || {};
                if (layer.type === 'background' && 'background-color' in paint) {
                    map.setPaintProperty(layer.id, 'background-color', SURFACES.paper[0]);
                    map.setPaintProperty(layer.id, 'background-pattern', 'pacey-hachure-paper');
                } else if ('fill-color' in paint && SURFACES[src]) {
                    map.setPaintProperty(layer.id, 'fill-color', SURFACES[src][0]);
                    map.setPaintProperty(layer.id, 'fill-pattern', `pacey-hachure-${src}`);
                } else if ('line-color' in paint && src === 'transportation') {
                    map.setPaintProperty(layer.id, 'line-color', '#d8c9a8');
                }
            } catch (e) {
                // Style revision without this property — leave it alone.
            }
        });
    }

    /**
     * Build a MapLibre map for a course record.
     *
     * `interactive` is off for the inline card map, which stays a picture — an
     * embedded map otherwise swallows the page's own scrolling and pinch-zoom
     * on a phone. The modal map turns interaction back on for real exploring.
     */
    function buildCourseMap(container, rec, opts) {
        const options = opts || {};
        const coords = rec.coords;
        const bounds = coords.reduce(
            (b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0])
        );

        const map = new maplibregl.Map({
            container,
            style: 'https://tiles.openfreemap.org/styles/positron',
            bounds,
            fitBoundsOptions: { padding: options.padding || 26 },
            // OpenFreeMap's style JSON ships NO attribution of its own, so it is
            // set explicitly here — OSM data is ODbL and credit is required.
            // Collapsed to a small button; CSS hides it on the recap thumbnail,
            // where it would cover a quarter of the map.
            attributionControl: options.showAttribution === false
                ? false
                : {
                    compact: true,
                    customAttribution: '© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors',
                },
            interactive: options.interactive !== false,
            // One finger scrolls the page, two fingers move the map. Only
            // meaningful when the map is interactive at all.
            cooperativeGestures: options.interactive !== false,
        });

        // Remember how the map was framed so it can be re-applied if the
        // container turns out to have had no size at construction (see
        // resizeCourseMap). One re-fit only, so it can never fight a user who
        // has since panned the modal map.
        map.__paceyFit = { bounds, options: { padding: options.padding || 26 } };
        map.__paceyFitted = false;

        // Collapse the attribution panel, and again on resize — MapLibre
        // re-runs _updateCompact on resize.
        collapseCourseAttribution(map);
        map.on('resize', () => collapseCourseAttribution(map));
        map.on('load', () => applyCourseRouteLayers(map, coords, options));

        return map;
    }

    /**
     * The inline card map.
     *
     * Deliberately NOT interactive: it is a picture of the route, and a map
     * that pans and zooms inside a scrolling page traps the page's own
     * gestures. A click opens the full-screen modal, where the map is
     * genuinely usable.
     */
    function renderCourseMap(rec) {
        const el = courseEls();
        if (!el.map || !el.routeSvg) return;

        if (courseMap) { courseMap.remove(); courseMap = null; }

        const coords = rec.coords;
        // `coords` is [longitude, latitude] — the order GeoJSON, LngLatBounds
        // and MapLibre all use, and the opposite of the [lat, lon] order the
        // GPX itself is written in. Range-checked before use because MapLibre
        // throws on an out-of-range latitude, and a malformed record should
        // fall back to the drawn trace rather than break the card.
        const validCoords = Array.isArray(coords) && coords.length > 1 && coords.every(
            (c) => Array.isArray(c) && isFinite(c[0]) && isFinite(c[1])
                && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90
        );

        if (typeof maplibregl === 'undefined' || !validCoords) {
            el.map.hidden = true;
            el.routeSvg.hidden = false;
            return;
        }

        el.routeSvg.hidden = true;
        el.map.hidden = false;

        try {
            courseMap = buildCourseMap(el.map, rec, { interactive: false });
        } catch (err) {
            // MapLibre refused the map — show the drawn trace instead of
            // leaving an empty panel.
            el.map.hidden = true;
            el.routeSvg.hidden = false;
            courseMap = null;
            return;
        }

        // Re-measure once laid out, and again on every real size change. The
        // observer is created once: the container element is stable for the
        // life of the page, and resizeCourseMap no-ops while no map exists.
        requestAnimationFrame(resizeCourseMap);
        observeCourseMapBoxes();
    }

    /**
     * Re-run the mini map's layout. In the goal card CSS does it all: the map
     * spans the card. In the post-race recap the note hugs the route's shape,
     * and that width follows the map's responsive height, so the resize
     * handler and the post-render hooks call this.
     */
    function layoutGoalNote() {
        const el = courseEls();
        if (!el.goalMapNote || el.goalMapNote.hidden) return;
        if (courseRecord && Array.isArray(courseRecord.coords)) {
            sizeGoalMapToRoute(courseRecord.coords);
        }
    }

    /**
     * Scroll the runner down to the full Race Course card, then flash it.
     *
     * The flash is a CSS class on the card, added once the smooth scroll
     * lands. There is no reliable cross-browser "scroll finished" event, so
     * the scroll listener waits for 150ms of quiet; the outer timeout is
     * the fallback for a no-op scroll (the card was already in view), which
     * produces no scroll events at all.
     */
    function goToCourseSection() {
        const el = courseEls();
        const section = $('#pacey-course-section');
        if (!section || !el.card) return;
        // The overview's Race Course section is collapsible — open it first so
        // the card is there to scroll to.
        openOverviewSection('pacey-course-section');
        section.scrollIntoView({ behavior: 'smooth', block: 'start' });

        let landed = false;
        let scrolled = false;
        let settle = null;
        const land = () => {
            if (landed) return;
            landed = true;
            document.removeEventListener('scroll', onScroll);
            // Reflow between remove and add so a re-click while the class
            // is still on replays the animation rather than doing nothing.
            el.card.classList.remove('pacey-course-card--arrive');
            void el.card.offsetWidth;
            el.card.classList.add('pacey-course-card--arrive');
            el.card.addEventListener('animationend',
                () => el.card.classList.remove('pacey-course-card--arrive'),
                { once: true });
        };
        const onScroll = () => {
            scrolled = true;
            clearTimeout(settle);
            settle = setTimeout(land, 150);
        };
        document.addEventListener('scroll', onScroll, { passive: true });
        // No scroll events at all means the section was already in view —
        // land promptly rather than waiting out a long fallback, which
        // would also risk firing mid-scroll on a long smooth scroll.
        setTimeout(() => { if (!scrolled) land(); }, 400);
    }

    /**
     * Size the recap's mini note to the route's own shape.
     *
     * A fixed box would leave a tall loop as a thin line down the middle of a
     * wide map with dead space either side — KLSCM's route is 2.6 km by 4.8 km,
     * so it needs a portrait note. The note's height is fixed in CSS and the
     * width follows from the route's aspect, clamped so an extreme course
     * can't produce a silly shape.
     */
    function sizeGoalMapToRoute(coords) {
        const el = courseEls();
        if (!el.goalMapNote || !el.goalMap) return;

        // Full width in the goal card: drop anything measured for the recap.
        if (el.goalMapNote.closest('#pacey-goal-map-home')) {
            el.goalMapNote.style.width = '';
            el.goalMapNote.classList.remove('pacey-goal-map-note--portrait');
            return;
        }

        let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
        for (const c of coords) {
            if (c[1] < minLat) minLat = c[1];
            if (c[1] > maxLat) maxLat = c[1];
            if (c[0] < minLon) minLon = c[0];
            if (c[0] > maxLon) maxLon = c[0];
        }

        // A degree of longitude is shorter away from the equator, so scale the
        // width before taking the ratio or every route comes out too wide.
        const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
        const spanW = (maxLon - minLon) * k;
        const spanH = maxLat - minLat;
        const aspect = spanH > 0 ? Math.max(0.7, Math.min(2.1, spanW / spanH)) : 1.6;

        // The map height is responsive — doubled on laptops — and it is read
        // from the CSS custom property rather than the element's computed
        // height. A course restored from cache renders while the dashboard is
        // still hidden, and a display:none element reports a zero box in some
        // browsers, which would collapse the note's width along with it.
        const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        const rawHeight = getComputedStyle(el.goalMapNote)
            .getPropertyValue('--pacey-goal-map-h').trim();
        let mapH = parseFloat(rawHeight) || 3.5 * rootFont;
        if (rawHeight.endsWith('rem')) mapH *= rootFont;

        const noteStyle = getComputedStyle(el.goalMapNote);
        const padX = ((parseFloat(noteStyle.paddingLeft) || 0)
            + (parseFloat(noteStyle.paddingRight) || 0)) || 0.8 * rootFont;

        el.goalMapNote.style.width = `${Math.round(mapH * aspect + padX)}px`;

        // Portrait courses get the tall scribble: stretching the wide ring
        // onto a tall note squashes its wobble into a different, sloppier
        // hand. The class swaps which of the two drawn rings shows.
        el.goalMapNote.classList.toggle('pacey-goal-map-note--portrait', aspect < 1);
    }

    /**
     * The course preview in the Race Goal card (and, post-race, the recap).
     *
     * A non-interactive picture of the same route, so the goal card shows the
     * course the runner is training for even while the Race Course section
     * below is folded. Hidden entirely when there is no course.
     */
    function renderGoalMap(rec) {
        const el = courseEls();
        if (!el.goalMapNote || !el.goalMap) return;

        if (goalMap) { goalMap.remove(); goalMap = null; }

        const coords = rec.coords;
        const validCoords = Array.isArray(coords) && coords.length > 1 && coords.every(
            (c) => Array.isArray(c) && isFinite(c[0]) && isFinite(c[1])
                && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90
        );

        if (typeof maplibregl === 'undefined' || !validCoords) {
            el.goalMapNote.hidden = true;
            return;
        }

        el.goalMapNote.hidden = false;
        sizeGoalMapToRoute(coords);

        // The dots and the ring scale with the map — a fixed size would look
        // undersized on a larger one. The goal card's scale is fixed rather than
        // measured, because a cached course renders while the card is hidden.
        const mapH = parseFloat(getComputedStyle(el.goalMap).height) || 56;
        const scale = el.goalMapNote.closest('#pacey-goal-map-home')
            ? 2.2
            : Math.max(1, mapH / 56);

        requestAnimationFrame(layoutGoalNote);
        try {
            goalMap = buildCourseMap(el.goalMap, rec, {
                interactive: false,
                padding: Math.round(8 * scale),
                markerSize: Math.round(6 * scale),
                ringSize: Math.round(15 * scale),
            });
        } catch (e) {
            goalMap = null;
            el.goalMapNote.hidden = true;
            return;
        }

        requestAnimationFrame(resizeCourseMap);
        observeCourseMapBoxes();
    }

    // --- Full-screen course map ------------------------------------------
    //
    // The inline map is a static picture, so this is where the route can
    // actually be read: panned, zoomed and scrolled at a useful size.

    let courseModalMap = null;

    function isCourseMapModalOpen() {
        const el = courseEls();
        return !!(el.mapModal && !el.mapModal.hidden);
    }

    function openCourseMapModal() {
        const el = courseEls();
        if (!el.mapModal || !el.mapModalMap || !courseRecord) return;
        if (!Array.isArray(courseRecord.coords) || courseRecord.coords.length < 2) return;

        el.mapModal.hidden = false;
        if (el.mapModalTitle) el.mapModalTitle.textContent = courseDisplayName();

        // Built only once the modal has a real size, or MapLibre measures a
        // zero-height box and the canvas comes out wrong.
        requestAnimationFrame(() => {
            if (courseModalMap) { courseModalMap.remove(); courseModalMap = null; }
            try {
                courseModalMap = buildCourseMap(el.mapModalMap, courseRecord, {
                    interactive: true,
                    padding: 48,
                    // The enlarged map is the one place worth annotating: the
                    // inline card stays a quiet picture of the route.
                    showRouteGuides: true,
                });
            } catch (e) {
                courseModalMap = null;
            }
        });
    }

    function closeCourseMapModal() {
        const el = courseEls();
        if (el.mapModal) el.mapModal.hidden = true;
        if (courseModalMap) { courseModalMap.remove(); courseModalMap = null; }
    }

    // --- The coach's read on the course ----------------------------------
    //
    // Generated server-side from the same course structure the card displays,
    // and cached there by email. Demo mode has no server, so it stands in a
    // fixed read written against the sample course.

    function renderCourseInsight(rec) {
        const el = courseEls();
        if (!el.insight) return;
        el.insight.hidden = false;

        const fingerprint = rec.savedAt || '';

        // Already have the read for this exact course.
        if (courseInsight && courseInsight.fingerprint === fingerprint) {
            el.insightText.textContent = window.__demoMode ? courseInsight.text : coach(courseInsight.text);
            el.insightText.hidden = false;
            el.insightLoading.hidden = true;
            return;
        }

        if (window.__demoMode) {
            const distance = rec.stats.distanceKm.toFixed(1);
            const text = rec.meta.hasElevation
                ? tr('The mapped route covers {km} km with {m} m of climbing. Allow your pace to ease on the climbs.', { km: distance, m: rec.stats.gainM })
                : tr('The mapped route covers {km} km. This file has no elevation profile.', { km: distance });
            courseInsight = { text, fingerprint };
            el.insightText.textContent = text;
            el.insightText.hidden = false;
            el.insightLoading.hidden = true;
            return;
        }

        el.insightText.hidden = true;
        el.insightLoading.innerHTML = skeletonCopy(480);
        el.insightLoading.hidden = false;

        // Not yet authenticated: leave the skeleton up and defer. The auth
        // seam (courseAuthReady) re-renders the card once startup knows the
        // session is real; demo and signed-out paths never reach the request.
        if (!courseAuthConfirmed) return;

        loadCourseInsight(rec);
    }

    // Startup auth finished and the session is real — launch the insight the
    // restored course deferred. The fingerprint check inside
    // renderCourseInsight makes repeat calls a no-op.
    function courseAuthReady() {
        courseAuthConfirmed = true;
        if (courseRecord) renderCourseInsight(courseRecord);
    }

    async function loadCourseInsight(rec) {
        const el = courseEls();
        const fingerprint = rec.savedAt || '';
        // A re-render while the read is in flight must not fire a second
        // request for the same course.
        if (courseInsightLoadingKey === fingerprint) return;
        courseInsightLoadingKey = fingerprint;
        try {
            // The record is sent with the request so the read can't race the
            // save of a course that was just uploaded.
            const resp = await apiCallWithAuthRetry('POST', 'coach-plan', {
                action: 'course-insight',
                course: rec,
            });
            const data = await resp.json();
            if (resp.ok && data && data.insight) await coachReady([data.insight]);
            // The card may have been cleared or replaced mid-flight — adopt
            // the response only while the course it was read for is still the
            // one on screen, or a slow reply for a dropped course would
            // overwrite the insight cache the next render trusts.
            if (resp.ok && data && data.insight && courseRecord === rec) {
                courseInsight = { text: data.insight, fingerprint };
                el.insightText.textContent = coach(data.insight);
                el.insightText.hidden = false;
                el.insightLoading.hidden = true;
                return;
            }
            // Over the limit: say so in the block, and remember it for this
            // course so a re-render does not ask again.
            const limited = limitMessage(resp, data);
            if (limited && courseRecord === rec) {
                courseInsight = { text: limited, fingerprint };
                el.insightText.textContent = coach(limited);
                el.insightText.hidden = false;
                el.insightLoading.hidden = true;
                return;
            }
        } catch (e) {
            // Offline or signed out — fall through and hide the block.
        } finally {
            // Clear the in-flight marker only if it still names this read —
            // a newer request for a different course owns it by then.
            if (courseInsightLoadingKey === fingerprint) courseInsightLoadingKey = null;
        }
        if (courseRecord === rec && el.insight) el.insight.hidden = true;
    }

    function showCourseError(msg) {
        const el = courseEls();
        if (!el.error) return;
        el.error.textContent = msg;
        el.error.hidden = false;
    }

    /** Read, parse and display a dropped or chosen GPX file. */
    async function handleCourseFile(file) {
        const el = courseEls();
        if (!file) return;
        if (!/\.gpx$/i.test(file.name)) {
            showCourseError(tr('That is not a .gpx file. Export your course as GPX and try again.'));
            return;
        }
        if (file.size > COURSE_MAX_BYTES) {
            showCourseError(tr('That file is larger than 15 MB. Try exporting a simplified course.'));
            return;
        }
        if (!window.PaceyCourse) {
            showCourseError(tr('The course reader did not load. Please refresh the page.'));
            return;
        }

        el.error.hidden = true;
        el.card.classList.add('is-busy');
        try {
            const text = await file.text();
            const parsed = PaceyCourse.parseGpx(text);
            const course = PaceyCourse.computeCourse(parsed.points);
            courseRecord = makeCourseRecord(course, parsed.points, {
                name: parsed.name, fileName: file.name, source: parsed.source,
            });
            renderCourseRecord();
            persistCourseLocal();
            saveCourseRemote();
        } catch (err) {
            showCourseError(tr(err && err.message ? err.message : 'Could not read that GPX file.'));
        } finally {
            el.card.classList.remove('is-busy');
        }
    }

    async function clearCourse() {
        const el = courseEls();
        courseRecord = null;
        courseInsight = null;
        if (courseChart) { courseChart.destroy(); courseChart = null; }
        if (courseMap) { courseMap.remove(); courseMap = null; }
        if (goalMap) { goalMap.remove(); goalMap = null; }
        if (el.goalMapNote) el.goalMapNote.hidden = true;
        if (el.insight) el.insight.hidden = true;
        closeCourseMapModal();
        if (el.loaded) el.loaded.hidden = true;
        if (el.drop) el.drop.hidden = false;
        if (el.error) el.error.hidden = true;
        if (el.input) el.input.value = '';
        if (!demoEphemeral) localStorage.removeItem(COURSE_CACHE_KEY);
        await saveCourseRemote(); // A null record clears the server copy too.
    }

    function persistCourseLocal() {
        // An ephemeral demo's course never becomes the account's stored one.
        if (demoEphemeral) return;
        try {
            if (courseRecord) localStorage.setItem(COURSE_CACHE_KEY, JSON.stringify(courseRecord));
            else localStorage.removeItem(COURSE_CACHE_KEY);
        } catch (e) {
            // Quota exceeded — the course still renders for this session.
        }
    }

    function restoreCourseLocal() {
        // An ephemeral demo never resurrects the account's cached course —
        // the demo has no verified course to show.
        if (demoEphemeral) return false;
        try {
            const raw = localStorage.getItem(COURSE_CACHE_KEY);
            if (!raw) return false;
            const rec = JSON.parse(raw);
            if (!rec || rec.version !== 1) return false;
            courseRecord = rec;
            renderCourseRecord();
            return true;
        } catch (e) {
            return false;
        }
    }

    // Cross-device sync, keyed by Garmin email server-side (same pattern as
    // the fitness snapshot). Only the distilled record is sent — never the file.
    // `synced` marks a local copy the account is known to hold.
    async function saveCourseRemote() {
        if (window.__demoMode) return;
        const record = courseRecord;
        try {
            const resp = await apiCallWithAuthRetry('POST', 'coach-plan', { action: 'course', course: record });
            if (resp.ok && record && record === courseRecord) {
                record.synced = true;
                persistCourseLocal();
            }
        } catch (e) {
            // Offline or signed out — the local copy still stands.
        }
    }

    // Bring this device's course in line with the account's. The local copy
    // paints first; the account's replaces it when it is newer, and a course
    // removed on another device goes from here too.
    async function loadCourseRemote() {
        // No-goal mode has no race to attach a course to — skip the fetch.
        // demoEphemeral covers the init window before __demoMode is set, so a
        // forced demo visit never sends the account's token after its course.
        if (window.__demoMode || demoEphemeral || isNoGoalMode()) return;
        const local = courseRecord;
        try {
            const resp = await apiCallWithAuthRetry('GET', 'coach-plan?action=course');
            const data = await resp.json();
            // Uploaded, removed or signed out while this was loading.
            if (!resp.ok || !data || courseRecord !== local || window.__demoMode) return;
            const remote = data.course && data.course.version === 1 ? data.course : null;
            if (!remote) {
                if (local && local.synced) resetCourseLocal(true);
                return;
            }
            if (local && !(String(remote.savedAt || '') > String(local.savedAt || ''))) {
                if (local.savedAt === remote.savedAt && !local.synced) {
                    local.synced = true;
                    persistCourseLocal();
                }
                return;
            }
            courseRecord = { ...remote, synced: true };
            renderCourseRecord();
            persistCourseLocal();
        } catch (e) {
            // Offline — whatever is on screen stays.
        }
    }

    // Official GPX from the 2026 edition, bundled so the demo works independently
    // of the organizer's download host. The 2027 goal keeps its own race date.
    async function loadDemoCourse() {
        const el = courseEls();
        courseRecord = null;
        courseInsight = null;
        if (courseChart) { courseChart.destroy(); courseChart = null; }
        if (courseMap) { courseMap.remove(); courseMap = null; }
        if (goalMap) { goalMap.remove(); goalMap = null; }
        if (el.goalMapNote) el.goalMapNote.hidden = true;
        if (el.insight) el.insight.hidden = true;
        if (el.loaded) el.loaded.hidden = true;
        if (el.drop) el.drop.hidden = false;
        const demoGoal = raceGoal;
        const fileName = 'twincity-half-2026.gpx';
        try {
            const response = await fetch('/pacey/assets/' + fileName);
            if (!response.ok) throw new Error('Course unavailable');
            const gpx = await response.text();
            if (!window.__demoMode || raceGoal !== demoGoal || courseRecord) return;
            const parsed = PaceyCourse.parseGpx(gpx);
            courseRecord = makeCourseRecord(PaceyCourse.computeCourse(parsed.points), parsed.points, {
                name: parsed.name, fileName, source: parsed.source,
            });
            courseRecord.meta.demoEdition = 2026;
            renderCourseRecord();
        } catch (error) {
            if (window.__demoMode && raceGoal === demoGoal && !courseRecord) {
                showCourseError(tr('The sample course could not be loaded.'));
            }
        }
    }

    /**
     * Drop the in-memory course WITHOUT touching the server copy. Used when
     * leaving demo mode: the real course (if the runner has one) is fetched
     * afterwards, and clearing remotely here would delete it.
     *
     * @param {boolean} discardCache - Also drop the localStorage copy and the
     *   file input. Still never calls saveCourseRemote — used by cross-device
     *   goal reconciliation, where the remote course may already belong to the
     *   newer goal.
     */
    function resetCourseLocal(discardCache = false) {
        const el = courseEls();
        courseRecord = null;
        courseInsight = null;
        if (courseChart) { courseChart.destroy(); courseChart = null; }
        if (courseMap) { courseMap.remove(); courseMap = null; }
        if (goalMap) { goalMap.remove(); goalMap = null; }
        if (el.goalMapNote) el.goalMapNote.hidden = true;
        if (el.loaded) el.loaded.hidden = true;
        if (el.insight) el.insight.hidden = true;
        if (el.drop) el.drop.hidden = false;
        if (el.error) el.error.hidden = true;
        if (discardCache) {
            if (!demoEphemeral) localStorage.removeItem(COURSE_CACHE_KEY);
            if (el.input) el.input.value = '';
        }
        closeCourseMapModal();
    }

    /** Wire the card once. Safe to call before any course exists. */
    function initCourseCard() {
        const el = courseEls();
        if (!el.card) return;

        // Restore before wiring so a reload lands in the loaded state.
        restoreCourseLocal();

        if (el.drop) {
            el.drop.addEventListener('click', () => el.input && el.input.click());
            el.drop.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    el.input && el.input.click();
                }
            });
        }
        if (el.input) {
            el.input.addEventListener('change', (e) => {
                const f = e.target.files && e.target.files[0];
                if (f) handleCourseFile(f);
            });
        }

        // Drag and drop. dragenter and dragover must both preventDefault, or
        // the browser navigates to the file instead of firing drop.
        ['dragenter', 'dragover'].forEach((evt) => {
            el.card.addEventListener(evt, (e) => {
                if (!e.dataTransfer) return;
                e.preventDefault();
                if (el.drop) el.drop.classList.add('is-dragover');
            });
        });
        ['dragleave', 'drop'].forEach((evt) => {
            el.card.addEventListener(evt, (e) => {
                e.preventDefault();
                if (el.drop) el.drop.classList.remove('is-dragover');
            });
        });
        el.card.addEventListener('drop', (e) => {
            const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            if (f) handleCourseFile(f);
        });

        if (el.replace) el.replace.addEventListener('click', () => el.input && el.input.click());
        if (el.remove) el.remove.addEventListener('click', clearCourse);

        // The inline map is a picture, so a click (or Enter/Space, since it is
        // reachable by keyboard) opens the full-screen one.
        if (el.map) {
            el.map.setAttribute('role', 'button');
            el.map.setAttribute('tabindex', '0');
            el.map.setAttribute('aria-label', tr('Open the full-screen race course map'));
            el.map.addEventListener('click', openCourseMapModal);
            el.map.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openCourseMapModal();
                }
            });
        }

        // The mini note is a pointer to the full card, so a click takes the
        // runner there instead of doing nothing. Reachable by keyboard too.
        if (el.goalMapNote) {
            el.goalMapNote.setAttribute('role', 'button');
            el.goalMapNote.setAttribute('tabindex', '0');
            el.goalMapNote.setAttribute('aria-label', tr('Go to the race course'));
            // The map credit is its own control inside the note.
            const onMapCredit = (e) => !!e.target.closest('.maplibregl-ctrl');
            el.goalMapNote.addEventListener('click', (e) => {
                if (!onMapCredit(e)) goToCourseSection();
            });
            el.goalMapNote.addEventListener('keydown', (e) => {
                if (onMapCredit(e)) return;
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    goToCourseSection();
                }
            });
        }

        // Modal dismissal: the close button, a click on the backdrop, or Escape.
        if (el.mapModalClose) el.mapModalClose.addEventListener('click', closeCourseMapModal);
        if (el.mapModal) {
            el.mapModal.addEventListener('click', (e) => {
                if (e.target === el.mapModal) closeCourseMapModal();
            });
        }
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && isCourseMapModalOpen()) closeCourseMapModal();
        });

        // The countdown above the note is sized in viewport units, and the map
        // itself doubles at the laptop breakpoint, so both have to be
        // re-measured when the layout changes.
        window.addEventListener('resize', layoutGoalNote);
    }

    // The card lives in the dashboard markup, so wire it immediately.
    initCourseCard();

    async function loadAllData(forceAIRefresh = false) {
        const isDemo = window.__demoMode;
        showDataLoadNote('');

        if (isDemo) {
            // Use mock data — no API calls. Metrics/activity list/calendar
            // render immediately; the charts + AI pillars show a loading
            // state for DEMO_CHART_LOADING_MS to simulate the real fetch
            // before their values appear.
            setReadinessFailed(false);
            summaryErrors.forEach(el => el.hidden = true);
            renderMetrics(getMockMetrics());
            const mockActs = generateMockActivities();
            // Seed the shared activity store — the post-race detection reads it,
            // and without this the demo could never recognise its own race.
            fullActivitiesLoaded = mockActs;
            activitiesLoaded = true;
            // Overview shows 5 latest; full page shows all mock activities
            renderActivities(mockActs);
            renderCalendar(mockActs);
            // Hide the "Load more" button in demo mode — the full mock
            // training list is already shown.
            const loadMoreBtn = $('#pacey-load-more-activities');
            if (loadMoreBtn) loadMoreBtn.hidden = true;
            // The fixed demo snapshot is before Twincity race day, and its mock
            // activity list contains training only, so readiness stays active.
            const demoPostRace = postRaceState(raceGoal, fullActivitiesLoaded);
            applyRaceRecapMode(demoPostRace, raceGoal);
            // Charts + pillars load after a simulated 3s delay in demo mode
            setDemoChartsLoading(true);
            showPillarsSkeleton();
            showOverallInsightSkeleton(true);
            setTimeout(() => {
                // Destroy loading charts first so the canvases are free
                // for the real chart instances to render on
                setDemoChartsLoading(false);
                renderMileageChart(getMockWeeklyMileage());
                renderPaceDistribution(mockActs);
                renderHrPaceScatter(mockActs);
                renderBodyTrends(getMockBodyTrends());
                // Post-race there is no six-area analysis left to show: the radar
                // and the pillars stay down and the recap paragraph takes their
                // place. Demo mode never reaches loadAISummary, which is where the
                // real app fills this, so it is done here.
                if (demoPostRace.isPostRace) {
                    showRadarSkeleton(false);
                    showOverallInsightSkeleton(false);
                    loadRaceRecapProse(demoPostRace, raceGoal);
                    return;
                }
                renderRadarChart(getMockRadarData());
                renderPillars(getMockPillars(), getMockOverallInsight());
                renderOverallInsight(getMockOverallInsight());
                // Demo mode never calls loadAISummary (which normally fills
                // this), so stamp the readiness "last updated" line here too.
                renderReadinessUpdated(demoClockNow().toISOString());
            }, DEMO_CHART_LOADING_MS);
            return;
        }

        // Transitioning from demo to real mode — destroy any chart instances
        // left over from demo mock data so the user doesn't see stale values
        // while the real data loads. Show the skeleton immediately so the
        // radar enters a clear loading state.
        radarCharts.forEach(c => c.destroy());
        radarCharts = [];
        lastRadarData = null;
        if (mileageChart) { mileageChart.destroy(); mileageChart = null; }
        lastMileageWeeks = null;
        if (paceDistChart) { paceDistChart.destroy(); paceDistChart = null; }
        lastPaceDistActivities = null;
        if (hrPaceScatter) { hrPaceScatter.destroy(); hrPaceScatter = null; }
        lastHrPaceActivities = null;
        clearBodyTrends();
        showRadarSkeleton(true);
        // Hide pillars content until real AI data arrives
        pillarsContents.forEach(el => el.hidden = true);

        showOverlay();

        // Stale-while-revalidate: render cached metrics + mileage instantly
        // so the dashboard appears without waiting for the API round-trip.
        // The fresh fetch below will re-render if the data has changed.
        const cachedMetrics = readSWRCache(METRICS_CACHE_KEY);
        if (cachedMetrics.data) renderMetrics(cachedMetrics.data);
        const cachedMileage = readSWRCache(MILEAGE_CACHE_KEY);
        if (cachedMileage.data) renderMileageChart(cachedMileage.data);

        // Mileage data is rendered AFTER the overlay hides so the bar
        // grow-from-zero animation is visible to the user (creating the
        // chart under the overlay would play the animation invisibly).
        let mileageWeeks = null;
        let loaded = false;
        let signedOut = false;
        try {
            // Metrics runs FIRST and alone. It is the endpoint that
            // authenticates to Garmin and stocks the shared Redis cache; the
            // activities + mileage calls read from that cache. Firing all
            // three in parallel let the readers miss the still-empty cache and
            // each log into Garmin concurrently — tripping Garmin's rate limit
            // and rotating-token race, which surfaced as empty activities and
            // missing charts. Sequencing guarantees the cache is warm first.
            const metricsResp = await apiCallWithAuthRetry('GET', 'metrics');
            const metricsData = await metricsResp.json().catch(() => ({}));
            if (metricsResp.ok && metricsData.metrics) {
                renderMetrics(metricsData.metrics);
                writeSWRCache(METRICS_CACHE_KEY, metricsData.metrics);
            } else if (metricsResp.status === 401) {
                // Genuine auth failure even after the silent retry — the
                // Garmin session is dead, so ask the runner to log in again.
                signedOut = true;
                openLoginModal();
            }

            // Fetch the first batch of activities for both the overview
            // (5 latest) and the activities page (first 20). Charts use
            // this same batch and are never updated by pagination.
            const [activitiesResp, mileageResp] = await Promise.all([
                apiCallWithAuthRetry('GET', `activities?limit=${ACTIVITIES_PAGE_SIZE}&offset=0`),
                apiCallWithAuthRetry('GET', 'activities?mode=mileage&weeks=12'),
            ]);
            const activitiesData = await activitiesResp.json();
            const mileageData = await mileageResp.json();
            if (activitiesResp.ok && activitiesData.activities) {
                const acts = activitiesData.activities;
                // The response carries the account's pace baseline with the
                // page — keep the mirror current before the chart reads it.
                // An older backend that omits the field leaves it alone.
                if ('pace_reference' in activitiesData) {
                    setPaceReference(activitiesData.pace_reference);
                }
                // Store for the activities page pagination
                fullActivitiesLoaded = acts;
                activitiesLoaded = true;
                activitiesOffset = activitiesData.next_offset;
                renderActivities(acts);
                // Charts use the initial batch only — never updated by "Load more"
                renderCalendar(acts);
                renderPaceDistribution(acts);
                renderHrPaceScatter(acts);
                // Filtered pages can be short even when Garmin has older activities.
                const loadMoreBtn = $('#pacey-load-more-activities');
                if (loadMoreBtn) {
                    loadMoreBtn.hidden = activitiesOffset == null;
                    loadMoreBtn.textContent = tr('Load more');
                }
                // A post-race Plan page opened before this fetch drew empty —
                // repaint it now that the runs are in.
                repaintPlanIfVisible();
            }
            // Mileage chart uses dedicated weekly-mileage endpoint (not activities list)
            if (mileageResp.ok && mileageData.weeks) {
                mileageWeeks = mileageData.weeks;
                writeSWRCache(MILEAGE_CACHE_KEY, mileageData.weeks);
            }
            loaded = metricsResp.ok && activitiesResp.ok && mileageResp.ok;
        } catch (err) { console.error('Load error:', err); }
        hideOverlay();
        // Record the fetch time so the auto-refresh mechanism knows when
        // the data was last refreshed from the API. A failed load is due
        // again in a few minutes, not an hour.
        lastDataFetchTime = loaded ? Date.now() : dataRetryTime();
        if (signedOut) {
            showDataLoadNote(tr('Garmin needs you to sign in again.'), tr('Sign in'), openLoginModal);
        } else if (!loaded) {
            showDataLoadNote(cachedMetrics.data
                ? tr("Couldn't update from Garmin. Some numbers are from your last visit.")
                : tr("Couldn't load your Garmin data."), tr('Try again'), () => loadAllData());
        }

        // Render the mileage chart now that the overlay is gone — its bars
        // grow from the x-axis to their final height as a visible entrance.
        // Skip when the cached weeks already on screen are the same, to avoid
        // replaying the entrance animation.
        if (mileageWeeks && JSON.stringify(mileageWeeks) !== JSON.stringify(cachedMileage.data)) {
            renderMileageChart(mileageWeeks);
        }

        // AI radar + insight text load together — AI scores are the single
        // source of truth for both the radar chart and the pillar analysis.
        // When forceAIRefresh is true (e.g. after a goal change), pass the
        // force flag so the server skips its persistent cache and regenerates.
        loadAISummary(forceAIRefresh);

        // The dashboard's core value is now on screen — the earliest sensible
        // moment to offer the "Add to Home Screen" instructions (the modal
        // itself waits an extra dwell, see maybeScheduleA2HS). Only reached on
        // the real (non-demo) path, so a cold demo visitor is never prompted.
        maybeScheduleA2HS();
    }

    // Fetch the next batch of activities for the activities page.
    // Appends to the existing list and advances the offset. Charts are
    // never affected — this only updates the activities page list.
    async function loadMoreActivities() {
        if (isLoadingMore || activitiesOffset == null) return;
        isLoadingMore = true;
        const loadMoreBtn = $('#pacey-load-more-activities');
        if (loadMoreBtn) {
            loadMoreBtn.textContent = tr('Loading…');
            loadMoreBtn.disabled = true;
        }
        try {
            const resp = await apiCallWithAuthRetry('GET', `activities?limit=${ACTIVITIES_PAGE_SIZE}&offset=${activitiesOffset}`);
            const data = await resp.json();
            if (resp.ok && data.activities) {
                const newActs = data.activities;
                // Later pages carry the same reference — keep the mirror
                // current so a long-lived page still tracks corrections.
                if ('pace_reference' in data) syncPaceReference(data.pace_reference);
                fullActivitiesLoaded = fullActivitiesLoaded.concat(newActs);
                activitiesOffset = data.next_offset;
                // Re-render the full activities list with all accumulated activities.
                // The overview list (5 latest) is not affected since it uses
                // a separate container and only shows the first 5.
                if (activitiesFull) {
                    activitiesFull.innerHTML = buildActivityListHtml(
                        fullActivitiesLoaded.filter(isListedActivity), true
                    );
                    attachActivityHeaderHandlers(activitiesFull);
                }
                // Continue from the Garmin cursor even if this batch contained only excluded activities.
                if (loadMoreBtn) {
                    loadMoreBtn.hidden = activitiesOffset == null;
                    loadMoreBtn.textContent = tr('Load more');
                    loadMoreBtn.disabled = false;
                }
            } else {
                throw new Error(data.error || data.detail || `Status ${resp.status}`);
            }
        } catch (err) {
            console.error('Load more activities error:', err);
            window.PaceyOverlays?.toast(tr("Couldn't load more activities. Please try again."), { tone: 'error' });
            if (loadMoreBtn) {
                loadMoreBtn.textContent = tr('Load more');
                loadMoreBtn.disabled = false;
            }
        }
        isLoadingMore = false;
    }

    // =========================================================================
    // Metric tiles
    // =========================================================================

    // Hand-drawn icons keyed by label. Each one points at a <symbol> in the
    // sprite at the top of app.html, so the same glyph is not inlined once
    // per tile. The class decides how it paints: plain .pacey-icon is a filled
    // ribbon glyph (Duma), .pacey-icon--stroke is an open-path one
    // (sketchyicons, which covers the three glyphs Duma has no equivalent for —
    // bed, battery and dumbbell).
    const METRIC_ICONS = {
        // Lungs — represents oxygen utilization capacity
        'VO₂max': '<svg class="pacey-icon"><use href="#pacey-icon-lungs"/></svg>',
        // Thumbs-up — represents how ready the body is to take on load
        'Readiness': '<svg class="pacey-icon"><use href="#pacey-icon-readiness-score"/></svg>',
        'Sleep': '<svg class="pacey-icon pacey-icon--stroke"><use href="#pacey-icon-sleep"/></svg>',
        'Body Battery': '<svg class="pacey-icon pacey-icon--stroke"><use href="#pacey-icon-battery"/></svg>',
        // Heartbeat trace — represents beat-to-beat variation
        'HRV': '<svg class="pacey-icon"><use href="#pacey-icon-hrv"/></svg>',
        'Resting HR': '<svg class="pacey-icon"><use href="#pacey-icon-heart"/></svg>',
        // Dumbbell — represents stress burden/pressure
        'Stress': '<svg class="pacey-icon pacey-icon--stroke"><use href="#pacey-icon-stress"/></svg>',
        'Recovery': '<svg class="pacey-icon"><use href="#pacey-icon-stopwatch"/></svg>',
        // Calendar — represents biological age relative to chronological age
        'Fitness Age': '<svg class="pacey-icon"><use href="#pacey-icon-calendar"/></svg>',
    };

    // Metric metadata — min/max ranges, zone definitions, and explanations for the popup.
    // Zones are aligned with Garmin's official tier definitions where available.
    // Used by the metric card click-to-popup feature and for color-coding values.
    const METRIC_META = {
        'VO₂max': {
            // VO2max zones are age/gender-dependent — see getVo2maxZones() below.
            // These fallback zones are used when age/gender are unavailable.
            min: 20, max: 80, unit: 'ml/kg/min',
            zones: [
                { label: 'Poor', max: 35, color: '--pacey-accent-red' },
                { label: 'Fair', max: 45, color: '--pacey-accent-amber' },
                { label: 'Good', max: 55, color: '--pacey-blue' },
                { label: 'Excellent', max: 80, color: '--pacey-accent-green' },
            ],
            explanation: 'VO₂max measures the maximum volume of oxygen your body can utilize during intense exercise. Higher values indicate better aerobic capacity. Garmin classifies VO₂max using age and gender-specific tables from The Cooper Institute.',
        },
        'Readiness': {
            // Garmin official: Poor 1-24, Low 25-49, Moderate 50-74, High 75-94, Prime 95-100
            min: 0, max: 100, unit: '/100',
            zones: [
                { label: 'Poor', max: 24, color: '--pacey-accent-red' },
                { label: 'Low', max: 49, color: '--pacey-accent-amber' },
                { label: 'Moderate', max: 74, color: '--pacey-blue' },
                { label: 'High', max: 94, color: '--pacey-accent-green' },
                { label: 'Prime', max: 100, color: '--pacey-accent-purple' },
            ],
            explanation: 'Training Readiness Score combines sleep, recovery, stress, and training load to indicate how prepared your body is for a workout. Garmin uses 5 tiers: Poor (1-24), Low (25-49), Moderate (50-74), High (75-94), and Prime (95-100).',
        },
        'Sleep': {
            // Garmin official: Poor 0-59, Fair 60-79, Good 80-89, Excellent 90-100
            min: 0, max: 100, unit: '/100',
            zones: [
                { label: 'Poor', max: 59, color: '--pacey-accent-red' },
                { label: 'Fair', max: 79, color: '--pacey-accent-amber' },
                { label: 'Good', max: 89, color: '--pacey-blue' },
                { label: 'Excellent', max: 100, color: '--pacey-accent-green' },
            ],
            explanation: 'Sleep Score evaluates the quality and duration of your sleep based on movement, heart rate, and stress data. Garmin classifies sleep as Poor (0-59), Fair (60-79), Good (80-89), or Excellent (90-100).',
        },
        'Body Battery': {
            // Garmin official: Low 0-25, Medium 26-50, High 51-75, Very High 76-100
            min: 0, max: 100, unit: '%',
            zones: [
                { label: 'Low', max: 25, color: '--pacey-accent-red' },
                { label: 'Medium', max: 50, color: '--pacey-accent-amber' },
                { label: 'High', max: 75, color: '--pacey-blue' },
                { label: 'Very High', max: 100, color: '--pacey-accent-green' },
            ],
            explanation: 'Body Battery estimates your available energy reserves throughout the day, draining with activity and stress, and recharging during sleep and rest. Garmin classifies levels as Low (0-25), Medium (26-50), High (51-75), and Very High (76-100).',
        },
        'HRV': {
            // HRV is highly individual — Garmin uses a personal baseline status
            // (Balanced/Unbalanced/Low/Poor) rather than absolute ms ranges.
            // The zones below are rough approximations for the popup gauge only.
            // Color-coding on the card uses the Garmin status field, not these zones.
            min: 0, max: 100, unit: 'ms',
            zones: [
                { label: 'Low', max: 20, color: '--pacey-accent-red' },
                { label: 'Fair', max: 35, color: '--pacey-accent-amber' },
                { label: 'Good', max: 50, color: '--pacey-blue' },
                { label: 'Excellent', max: 100, color: '--pacey-accent-green' },
            ],
            // Garmin HRV status colors — used for card color-coding instead of zones
            statusColors: {
                'BALANCED': '--pacey-accent-green',
                'UNBALANCED': '--pacey-accent-amber',
                'LOW': '--pacey-accent-red',
                'POOR': '--pacey-accent-grey',
            },
            explanation: 'Heart Rate Variability (HRV) measures the variation in time between heartbeats. Garmin uses a personal baseline to classify HRV status as Balanced, Unbalanced, Low, or Poor rather than absolute ranges, since HRV varies widely by individual.',
        },
        'Resting HR': {
            min: 30, max: 90, unit: 'bpm',
            zones: [
                { label: 'High', max: 50, color: '--pacey-accent-green' },
                { label: 'Good', max: 60, color: '--pacey-blue' },
                { label: 'Fair', max: 70, color: '--pacey-accent-amber' },
                { label: 'Elevated', max: 90, color: '--pacey-accent-red' },
            ],
            explanation: 'Resting Heart Rate is your heart rate when fully at rest. Lower values generally indicate better cardiovascular fitness. A sudden increase may signal insufficient recovery or illness.',
        },
        'Stress': {
            // Garmin official: Rest 0-25, Low 26-50, Medium 51-75, High 76-100
            min: 0, max: 100, unit: '/100',
            zones: [
                { label: 'Rest', max: 25, color: '--pacey-accent-green' },
                { label: 'Low', max: 50, color: '--pacey-blue' },
                { label: 'Medium', max: 75, color: '--pacey-accent-amber' },
                { label: 'High', max: 100, color: '--pacey-accent-red' },
            ],
            explanation: 'Stress Level is derived from HRV, heart rate, and other body signals. Garmin classifies stress as Rest (0-25), Low (26-50), Medium (51-75), and High (76-100). Lower stress levels are better for recovery.',
        },
        'Recovery': {
            min: 0, max: 72, unit: 'hrs',
            zones: [
                { label: 'Ready', max: 6, color: '--pacey-accent-green' },
                { label: 'Short', max: 18, color: '--pacey-blue' },
                { label: 'Moderate', max: 36, color: '--pacey-accent-amber' },
                { label: 'Long', max: 72, color: '--pacey-accent-red' },
            ],
            explanation: 'Recovery Time estimates how long your body needs to fully recover from recent training before the next hard effort. Shorter times indicate you are ready for more training; longer times suggest you need more rest.',
        },
        'Fitness Age': {
            min: 15, max: 80, unit: 'years',
            zones: [
                { label: 'Young', max: 30, color: '--pacey-accent-green' },
                { label: 'Good', max: 40, color: '--pacey-blue' },
                { label: 'Average', max: 50, color: '--pacey-accent-amber' },
                { label: 'Older', max: 80, color: '--pacey-accent-red' },
            ],
            explanation: 'Fitness Age estimates your biological age based on fitness metrics like VO₂max and resting heart rate. A fitness age lower than your chronological age indicates above-average fitness for your age group.',
        },
    };

    // VO₂max age/gender-specific zone lookup — uses Garmin's official tables
    // from The Cooper Institute. The user's age and gender are collected
    // during onboarding and stored in the raceGoal object.
    // Returns an array of zones with label, max threshold, and color.
    // If age or gender is unavailable, falls back to the generic zones in METRIC_META.
    function getVo2maxZones() {
        if (!raceGoal || !raceGoal.age || !raceGoal.gender) {
            return METRIC_META['VO₂max'].zones;
        }
        const age = parseInt(raceGoal.age);
        const gender = raceGoal.gender.toLowerCase();
        // Garmin's official VO₂max tables — 5 tiers by age band and gender.
        // Values are the minimum VO₂max for each tier (percentile-based).
        // Source: Garmin fēnix 7 Owner's Manual / The Cooper Institute.
        const tables = {
            male: {
                '20-29': { Superior: 55.4, Excellent: 51.1, Good: 45.4, Fair: 41.7 },
                '30-39': { Superior: 54.0, Excellent: 48.3, Good: 44.0, Fair: 40.5 },
                '40-49': { Superior: 52.5, Excellent: 46.4, Good: 42.4, Fair: 38.5 },
                '50-59': { Superior: 48.9, Excellent: 43.4, Good: 39.2, Fair: 35.6 },
                '60-69': { Superior: 45.7, Excellent: 39.5, Good: 35.5, Fair: 32.3 },
                '70-79': { Superior: 42.1, Excellent: 36.7, Good: 32.3, Fair: 29.4 },
            },
            female: {
                '20-29': { Superior: 49.6, Excellent: 43.9, Good: 39.5, Fair: 36.1 },
                '30-39': { Superior: 47.4, Excellent: 42.4, Good: 37.8, Fair: 34.4 },
                '40-49': { Superior: 45.3, Excellent: 39.7, Good: 36.3, Fair: 33.0 },
                '50-59': { Superior: 41.1, Excellent: 36.7, Good: 33.0, Fair: 30.1 },
                '60-69': { Superior: 37.8, Excellent: 33.0, Good: 30.0, Fair: 27.5 },
                '70-79': { Superior: 36.7, Excellent: 30.9, Good: 28.1, Fair: 25.9 },
            },
        };
        // Find the age band
        let ageBand = null;
        if (age >= 70) ageBand = '70-79';
        else if (age >= 60) ageBand = '60-69';
        else if (age >= 50) ageBand = '50-59';
        else if (age >= 40) ageBand = '40-49';
        else if (age >= 30) ageBand = '30-39';
        else if (age >= 20) ageBand = '20-29';
        else return METRIC_META['VO₂max'].zones; // Under 20 — use generic

        const table = tables[gender] && tables[gender][ageBand];
        if (!table) return METRIC_META['VO₂max'].zones;

        // Build zones array — Poor < Fair < Good < Excellent < Superior.
        // Zone colours are CSS token names resolved against the active theme
        // (same source as the METRIC_META fallback zones).
        const zones = [
            { label: 'Poor', max: table.Fair, color: '--pacey-accent-red' },
            { label: 'Fair', max: table.Good, color: '--pacey-accent-amber' },
            { label: 'Good', max: table.Excellent, color: '--pacey-blue' },
            { label: 'Excellent', max: table.Superior, color: '--pacey-accent-green' },
            { label: 'Superior', max: 100, color: '--pacey-accent-purple' },
        ];
        return zones.map(z => ({ ...z, color: metricZoneColor(z.color) }));
    }

    // Get the zone color for a metric value — used to color-code the
    // metric value text on the card. Returns null if no zone matches
    // or the value is '--'.
    function getMetricZoneColor(label, value) {
        if (value === '--' || value === null || value === undefined) return null;
        const numValue = typeof value === 'number' ? value : parseFloat(value);
        if (isNaN(numValue)) return null;

        // HRV uses Garmin's status field instead of absolute zones
        if (label === 'HRV' && lastHrvStatus) {
            const statusColors = METRIC_META['HRV'].statusColors;
            return statusColors[lastHrvStatus] || null;
        }

        // VO₂max uses age/gender-specific zones
        const zones = label === 'VO₂max' ? getVo2maxZones() : (METRIC_META[label] ? METRIC_META[label].zones : null);
        if (!zones) return null;

        const zone = zones.find(z => numValue <= z.max);
        return zone ? zone.color : null;
    }

    // The vitals label: when the watch last handed its data to Garmin, from the
    // upload time the server read off the device. Falls back to the date the
    // newest reading is from — a date only, never Pacey's fetch time — and to
    // nothing at all when neither is known.
    function garminSyncLabel(m) {
        const synced = m.synced_at ? new Date(m.synced_at) : null;
        if (synced && !isNaN(synced.getTime())) {
            const timeStr = synced.toLocaleTimeString(siteLang.locale, { hour: 'numeric', minute: '2-digit' });
            return tr('Last Garmin sync: {day}, {time}', { day: relativeDayLabel(synced), time: timeStr });
        }
        if (m.metrics_date) {
            const dataDate = new Date(m.metrics_date + 'T00:00:00');
            if (!isNaN(dataDate.getTime())) return tr('Last Garmin sync: {day}', { day: relativeDayLabel(dataDate) });
        }
        return '';
    }

    // "today" / "yesterday" / "Aug 15" — the wording the vitals label uses.
    function relativeDayLabel(d) {
        const today = demoClockNow();
        today.setHours(0, 0, 0, 0);
        const that = new Date(d);
        that.setHours(0, 0, 0, 0);
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        if (that.getTime() === today.getTime()) return tr('today');
        if (that.getTime() === yesterday.getTime()) return tr('yesterday');
        return that.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
    }

    function renderMetrics(m) {
        // Store HRV status for color-coding — Garmin uses a personal baseline
        // status (BALANCED/UNBALANCED/LOW/POOR) rather than absolute ms ranges
        lastHrvStatus = m.hrv_status || null;
        // Body & Recovery trends ride along on the metrics response (and its
        // cache), so every path that renders metrics renders them too.
        if (m.trends) renderBodyTrends(m.trends);

        // "Last Garmin sync" — when the WATCH last uploaded to Garmin, never
        // when Pacey fetched it. Our own check time says nothing here: if the
        // watch has not synced, checking again returns the same numbers.
        // Format: "Last Garmin sync: today, 3:45 PM" or "Last Garmin sync: yesterday"
        const metricsDateEl = $('#pacey-metrics-date');
        if (metricsDateEl) {
            const label = garminSyncLabel(m);
            metricsDateEl.textContent = label;
            metricsDateEl.hidden = !label;
        }

        // Build tile data — values are color-coded based on Garmin's official
        // tier zones. HRV color-coding uses the Garmin status field.
        // Tile order matters: the first 4 are "primary" vitals shown on
        // mobile by default (Readiness, Sleep, Recovery, Body Battery).
        // The remaining 5 are "extra" vitals hidden behind a Show More
        // button on mobile (max-width: 30rem), and always visible on
        // larger screens.
        const tiles = [
            { label: 'Readiness', value: m.training_readiness_score || '--', unit: m.training_readiness_level ? metricZoneName('Readiness', m.training_readiness_level.charAt(0) + m.training_readiness_level.slice(1).toLowerCase()) : '' },
            { label: 'Sleep', value: m.sleep_score || '--', unit: '/100' },
            { label: 'Recovery', value: m.recovery_time_hrs || '--', unit: tr('hrs') },
            { label: 'Body Battery', value: m.body_battery || '--', unit: '%' },
            { label: 'VO₂max', value: m.vo2max || '--', unit: 'ml/kg/min' },
            { label: 'HRV', value: m.hrv_last_night_avg || '--', unit: 'ms' },
            { label: 'Resting HR', value: m.resting_hr || '--', unit: 'bpm' },
            { label: 'Stress', value: m.stress_level || '--', unit: '/100' },
            { label: 'Fitness Age', value: m.fitness_age || '--', unit: tr('years') },
        ];
        // Number of primary vitals shown on mobile before the Show More button
        const MOBILE_PRIMARY_VITALS = 4;
        // Render primary tiles as direct grid children, then wrap extra tiles
        // in a collapsible container (.pacey-metrics-extra > .pacey-metrics-extra-inner).
        // On desktop, both wrappers use display:contents so all tiles flow in
        // the parent grid as before. On mobile, the outer wrapper animates its
        // grid-template-rows from 0fr to 1fr for a smooth expand/collapse.
        const primaryTiles = tiles.slice(0, MOBILE_PRIMARY_VITALS);
        const extraTiles = tiles.slice(MOBILE_PRIMARY_VITALS);

        const renderTile = (t) => {
            const displayLabel = metricDisplayLabel(t.label);
            const color = getMetricZoneColor(t.label, t.value);
            const valueStyle = color ? `style="color: ${color};"` : '';
            return `
            <div class="pacey-metric-tile" data-metric-label="${t.label}"
                 role="button" tabindex="0" aria-haspopup="dialog"
                 aria-label="${tr('{metric}: {value}. Select for details.', { metric: displayLabel, value: escapeHtml(t.value) + (t.unit ? ' ' + escapeHtml(t.unit) : '') })}">
                ${METRIC_PEG_SVG}
                <div class="pacey-metric-top">
                    <span class="pacey-metric-icon">${METRIC_ICONS[t.label] || ''}</span>
                    <span class="pacey-metric-label">${displayLabel}</span>
                    <svg class="pacey-metric-info" width="14" height="14" viewBox="0 0 16 16"
                         fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"
                         aria-hidden="true" focusable="false">
                        <circle cx="8" cy="8" r="6.5"/>
                        <path d="M8 7.5v3.5 M8 5v.1"/>
                    </svg>
                </div>
                <div class="pacey-metric-value-row">
                    <span class="pacey-metric-value" ${valueStyle}>${escapeHtml(t.value)}</span>
                    ${t.unit ? `<span class="pacey-metric-unit">${escapeHtml(t.unit)}</span>` : ''}
                </div>
            </div>`;
        };

        // The "Tap a metric" hint was cut in the legibility refresh; it stays hidden.
        $('#pacey-metrics-hint').hidden = true;
        metricsGrid.innerHTML =
            primaryTiles.map(renderTile).join('') +
            `<div class="pacey-metrics-extra" id="pacey-metrics-extra"><div class="pacey-metrics-extra-inner">` +
            extraTiles.map(renderTile).join('') +
            `</div></div>`;

        // Chevron disclosure toggle — mobile only. Toggles the --expanded
        // class on the grid to reveal/hide the extra tiles. Updates
        // aria-expanded for screen reader state and swaps the label text.
        const vitalsToggle = $('#pacey-vitals-show-more');
        if (vitalsToggle) {
            // Check if we're on a mobile viewport (matches the CSS breakpoint)
            const isMobile = window.matchMedia('(max-width: 30rem)').matches;
            vitalsToggle.hidden = !isMobile;
            // Reset to collapsed state on each render
            metricsGrid.classList.remove('pacey-metrics-grid--expanded');
            vitalsToggle.setAttribute('aria-expanded', 'false');
            const toggleLabel = vitalsToggle.querySelector('.pacey-vitals-toggle-label');
            if (toggleLabel) toggleLabel.textContent = tr('More vitals');
            vitalsToggle.onclick = () => {
                const expanded = metricsGrid.classList.toggle('pacey-metrics-grid--expanded');
                vitalsToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
                if (toggleLabel) toggleLabel.textContent = expanded ? tr('Fewer vitals') : tr('More vitals');
                syncVitalsDisclosure();
            };
        }

        // The extra tiles were just rebuilt — resync inert/aria-hidden to the
        // collapsed state (or clear them where the drawer does not exist, e.g.
        // the pinboard carousel's display:contents layout).
        syncVitalsDisclosure();

        // Hang the notes on the washing line (see layoutMetricYarn)
        metricsGrid.classList.add('pacey-metrics-grid--line');
        layoutMetricYarn();

        // Attach click + keyboard handlers to each metric tile for the popup.
        // Keyboard: Enter and Space both trigger the same popup as a click.
        metricsGrid.querySelectorAll('.pacey-metric-tile').forEach(tile => {
            const openTile = () => {
                const label = tile.getAttribute('data-metric-label');
                const valueEl = tile.querySelector('.pacey-metric-value');
                const value = valueEl ? parseFloat(valueEl.textContent) : null;
                openMetricPopup(label, isNaN(value) ? null : value, tile);
            };
            tile.addEventListener('click', openTile);
            tile.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openTile();
                }
            });
        });
    }

    // =========================================================================
    // Metric detail popup — gauge bar with color-coded zones and explanation
    // =========================================================================

    const metricPopup = $('#pacey-metric-popup');
    const metricPopupContent = $('#pacey-metric-popup-content');
    const metricPopupClose = $('#pacey-metric-popup-close');

    // Close popup on close button click, overlay click, or Escape key.
    // Focus management: move focus to the close button when the popup opens,
    // and return focus to the metric tile that triggered it when it closes.
    let metricPopupTrigger = null;
    metricPopupClose.addEventListener('click', closeMetricPopup);
    metricPopup.addEventListener('click', (e) => {
        if (e.target === metricPopup) closeMetricPopup();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !metricPopup.hidden) closeMetricPopup();
    });

    function closeMetricPopup() {
        // The note goes back on its peg: fly a copy from the card to the
        // tile while the backdrop fades, then show the tile again.
        const tile = metricPopupSourceTile;
        metricPopupSourceTile = null;
        // Close the dialog first, so nothing below can leave it stuck open
        const card = metricPopup.querySelector('.pacey-metric-popup-card');
        const from = card.getBoundingClientRect();
        const outline = metricCardOutline(card);
        metricFlight = null;
        metricPopup.classList.remove('pacey-metric-popup--flying', 'pacey-metric-popup--landing', 'pacey-metric-popup--held');
        metricPopup.hidden = true;
        // A note still on its way in is dropped; the return trip replaces it.
        // Any other note left picked (an interrupted flight) goes back up.
        document.querySelectorAll('.pacey-metric-flyer').forEach(el => el.remove());
        metricsGrid?.querySelectorAll('.pacey-metric-tile.is-picked').forEach(el => {
            if (el !== tile) el.classList.remove('is-picked');
        });
        if (tile && tile.isConnected && !metricFlightReducedMotion() && from.width > 0) {
            flyMetricNote(tile, from, { reverse: true, outline });
        } else if (tile) {
            tile.classList.remove('is-picked');
        }
        // Return focus to the metric tile that opened the popup
        if (metricPopupTrigger) metricPopupTrigger.focus({ preventScroll: true });
    }

    // =========================================================================
    // Vitals washing line — yarn per row, notes hung on pegs
    // (the peg markup is METRIC_PEG_SVG, near the top)
    // =========================================================================

    // The yarn is one SVG layer on the metrics section, spanning the full
    // width of the content pane (edge to edge on a phone), with one sagging
    // line per row of notes. It sits outside the notes' scroller, so on a
    // phone the notes slide along a line that stays put, and each note drops
    // onto the sag wherever it currently is. A small spring model makes the
    // line react to scrolling: sideways scrolling drags the line and swings
    // the notes, page scrolling bounces the sag.
    const metricYarn = {
        svg: null, section: null, rows: [], width: 0, gridLeft: 0,
        // spring state: a = extra sag (px), va its velocity. Each note has
        // its own springs (see notes): swing, and where its peg pinches the
        // yarn (lx sideways, dy down), so they don't all move in step.
        a: 0, va: 0, notes: [],
        frame: 0, lastScrollLeft: 0, lastScrollY: 0,
    };
    const YARN_BASE_SAG = { phone: 5, desk: 11 }; // phone: a near-straight line across the screen
    const METRIC_SWING_MAX = 2.2; // degrees: a gentle sway, not a flap

    function layoutMetricYarn() {
        const y = metricYarn;
        if (!metricsGrid || !metricsGrid.classList.contains('pacey-metrics-grid--line')) return;
        metricsGrid.querySelectorAll('.pacey-metric-yarn').forEach(el => el.remove());
        const section = metricsGrid.parentElement;
        const pane = document.getElementById('pacey-content') || section;
        if (!section || !metricsGrid.offsetWidth) return;
        section.classList.add('pacey-metrics-section--line');
        const tiles = [...metricsGrid.querySelectorAll('.pacey-metric-tile')].filter(el => el.offsetWidth > 0);
        if (!tiles.length) {
            // Nothing on the line (signed out, no data): take the line down
            y.svg?.remove();
            y.svg = null;
            y.rows = [];
            y.notes = [];
            return;
        }
        const secRect = section.getBoundingClientRect();
        const paneRect = pane.getBoundingClientRect();
        const gridRect = metricsGrid.getBoundingClientRect();
        // Rows from the notes' own offsets inside the grid
        const byTop = new Map();
        tiles.forEach(tile => {
            const top = tile.offsetTop;
            const key = [...byTop.keys()].find(k => Math.abs(k - top) < 8);
            if (key == null) byTop.set(top, [tile]); else byTop.get(key).push(tile);
        });
        const gridTop = gridRect.top - secRect.top + metricsGrid.clientTop;
        y.width = Math.round(paneRect.width);
        y.gridLeft = gridRect.left - paneRect.left + metricsGrid.clientLeft;
        y.rows = [...byTop.entries()].map(([top, rowTiles]) => ({ y0: gridTop + top - 4, top, tiles: rowTiles, paths: [] }));
        // Every note gets its own weight: a slightly different natural
        // swing speed, damping and how hard a tug catches it, fixed per
        // position so the line looks the same each visit.
        const rnd = (i, salt) => { const v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453; return v - Math.floor(v); };
        const prev = new Map(y.notes.map(n => [n.tile, n]));
        y.notes = tiles.map((tile, i) => prev.get(tile) || {
            tile, s: 0, vs: 0, lx: 0, vlx: 0, dy: 0, vdy: 0,
            k: 0.055 + rnd(i, 1) * 0.06,
            d: 0.84 + rnd(i, 2) * 0.07,
            g: 0.6 + rnd(i, 3) * 0.8,
        });
        if (!y.svg || !y.svg.isConnected) {
            y.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            y.svg.setAttribute('class', 'pacey-metric-yarn');
            y.svg.setAttribute('aria-hidden', 'true');
            section.appendChild(y.svg);
        }
        y.section = section;
        Object.assign(y.svg.style, { left: `${paneRect.left - secRect.left}px`, width: `${y.width}px`, height: `${section.offsetHeight}px` });
        y.svg.setAttribute('width', y.width);
        y.svg.setAttribute('height', section.offsetHeight);
        y.svg.innerHTML = '';
        y.rows.forEach(row => {
            row.paths = ['pacey-metric-yarn-shadow', 'pacey-metric-yarn-strand', 'pacey-metric-yarn-twist'].map(cls => {
                const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                el.setAttribute('class', cls);
                if (cls === 'pacey-metric-yarn-shadow') el.setAttribute('transform', 'translate(0 3)');
                y.svg.appendChild(el);
                return el;
            });
        });
        y.lastScrollLeft = metricsGrid.scrollLeft;
        renderMetricYarn();
    }

    // Draw the lines from the current spring state. The yarn is not a fixed
    // curve the notes slide along: each peg pinches it and its note's weight
    // pulls it down there, so the line runs edge to peg to peg to edge, with
    // a small sag in every span. As the notes scroll, the pinch points travel
    // with them and the whole line reshapes, so the notes read as hanging
    // from it.
    function renderMetricYarn() {
        const y = metricYarn;
        if (!y.rows.length || !y.width) return;
        const W = y.width;
        const phone = window.matchMedia('(max-width: 48rem)').matches;
        const sag = (phone ? YARN_BASE_SAG.phone : YARN_BASE_SAG.desk) + y.a;
        const weight = phone ? 2.5 : 2;          // extra dip at a peg
        const scrollLeft = metricsGrid.scrollLeft;
        const byTile = new Map(y.notes.map(n => [n.tile, n]));
        const baseAt = (x) => { const t = Math.min(1, Math.max(0, x / W)); return 4 * sag * t * (1 - t); };
        y.rows.forEach(row => {
            const pegs = row.tiles.map(tile => {
                const n = byTile.get(tile) || { lx: 0, dy: 0 };
                const x = y.gridLeft + tile.offsetLeft - scrollLeft + tile.offsetWidth / 2 + n.lx;
                const drop = baseAt(x) + (x > 0 && x < W ? weight : 0) + n.dy;
                return { tile, x, y: row.y0 + drop, n };
            });
            // Hang each note from where its peg sits on the line
            pegs.forEach(p => p.tile.style.setProperty('--hang', `${(p.y - row.y0).toFixed(1)}px`));
            // The line: edge, the pegs on screen, edge; each span sags a
            // little more than a straight line between its two supports
            const pts = [{ x: 0, y: row.y0 }]
                .concat(pegs.filter(p => p.x > 1 && p.x < W - 1).sort((a, b) => a.x - b.x))
                .concat([{ x: W, y: row.y0 }]);
            let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
            for (let i = 1; i < pts.length; i++) {
                const a = pts[i - 1];
                const b = pts[i];
                const span = b.x - a.x;
                const slack = Math.min(phone ? 3 : 4, span * 0.025);
                d += ` Q${((a.x + b.x) / 2).toFixed(1)} ${((a.y + b.y) / 2 + 2 * slack).toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
            }
            row.paths.forEach(el => el.setAttribute('d', d));
        });
        y.notes.forEach(n => n.tile.style.setProperty('--swing', `${n.s.toFixed(2)}deg`));
    }

    // Spring step; keeps running until the line has settled
    function stepMetricYarn() {
        const y = metricYarn;
        y.va = (y.va - 0.07 * y.a) * 0.86;
        y.a = Math.max(-4, Math.min(10, y.a + y.va));
        let moving = Math.abs(y.a) > 0.02 || Math.abs(y.va) > 0.02;
        y.notes.forEach(n => {
            n.vs = (n.vs - n.k * n.s) * n.d;
            // soft limit: eases into the maximum instead of hitting a wall
            n.s = METRIC_SWING_MAX * Math.tanh((n.s + n.vs) / METRIC_SWING_MAX);
            // the peg's pinch point drags behind along the yarn, and bobs
            n.vlx = (n.vlx - 0.09 * n.lx) * 0.82;
            n.lx = 18 * Math.tanh((n.lx + n.vlx) / 18);
            n.vdy = (n.vdy - (n.k + 0.04) * n.dy) * 0.8;
            n.dy = Math.max(-4, Math.min(7, n.dy + n.vdy));
            if ([n.s, n.vs, n.lx, n.vlx, n.dy, n.vdy].some(v => Math.abs(v) > 0.02)) moving = true;
        });
        renderMetricYarn();
        if (moving) {
            y.frame = requestAnimationFrame(stepMetricYarn);
        } else {
            y.a = y.va = 0;
            y.notes.forEach(n => { n.s = n.vs = n.lx = n.vlx = n.dy = n.vdy = 0; });
            renderMetricYarn();
            y.frame = 0;
            metricsGrid.classList.remove('is-swaying');
        }
    }

    function nudgeMetricYarn({ dx = 0, dy = 0 }) {
        const y = metricYarn;
        if (!y.rows.length) return;
        if (metricFlightReducedMotion()) { renderMetricYarn(); return; }
        // Sideways scroll: each peg drags its stretch of yarn along, the
        // pinch trailing behind the note and dipping as the yarn takes the
        // tug; the notes, hanging from it, lag behind: their bottoms trail.
        // Each note takes the tug by its own weight, so they fall out of
        // step (capped per event, so a fling doesn't pin them in lockstep).
        const pull = Math.max(-1, Math.min(1, -dx / 12));
        y.notes.forEach(n => {
            n.vlx += pull * 1.6 * n.g;
            n.vdy += Math.abs(pull) * 0.9 * n.g;
            n.vs += Math.max(-0.5, Math.min(0.5, -dx * 0.015)) * n.g;
        });
        // Page scroll: the line dips and bounces
        if (dy) {
            y.va += Math.max(-2, Math.min(2, Math.abs(dy) * 0.04));
            const tug = Math.max(-0.36, Math.min(0.36, dy * 0.006));
            y.notes.forEach(n => { n.vs += tug * n.g; });
        }
        metricsGrid.classList.add('is-swaying');
        if (!y.frame) y.frame = requestAnimationFrame(stepMetricYarn);
    }

    if (metricsGrid) {
        metricsGrid.addEventListener('scroll', () => {
            const dx = metricsGrid.scrollLeft - metricYarn.lastScrollLeft;
            metricYarn.lastScrollLeft = metricsGrid.scrollLeft;
            if (dx) nudgeMetricYarn({ dx });
            else renderMetricYarn();
        }, { passive: true });
        metricYarn.lastScrollY = window.scrollY;
        window.addEventListener('scroll', () => {
            const dy = window.scrollY - metricYarn.lastScrollY;
            metricYarn.lastScrollY = window.scrollY;
            const section = metricYarn.section;
            if (!dy || !section || !metricYarn.rows.length) return;
            const r = section.getBoundingClientRect();
            if (r.bottom < 0 || r.top > window.innerHeight) return;
            nudgeMetricYarn({ dy });
        }, { passive: true });
    }

    if (metricsGrid && typeof ResizeObserver !== 'undefined') {
        let yarnFrame = 0;
        const relayout = () => {
            cancelAnimationFrame(yarnFrame);
            yarnFrame = requestAnimationFrame(layoutMetricYarn);
        };
        new ResizeObserver(relayout).observe(metricsGrid);
        window.addEventListener('resize', relayout);
    }

    function metricFlightReducedMotion() {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    // Move a note between its peg and the modal card, in two steps:
    //   1. Off the peg: the note is drawn down out of the peg's jaws, with a
    //      little swing, until it comes free. The backdrop stays down.
    //   2. Page turn, the way book-flip effects draw it (turn.js, StPageFlip,
    //      the 20 Things I Learned page flip): the sheet is hinged on its
    //      left edge like a book page and its bottom-right corner is lifted
    //      and carried over in an arc to the far side. The fold is the line
    //      halfway between where the corner was and where it is now: the part
    //      of the note past the fold is cut away, and the same part is drawn
    //      folded over it (mirrored across the fold) showing the page's back,
    //      the card in outline. A dark crease, a light roll just past it and
    //      a shadow under the flap make the fold read as curved paper. The
    //      corner peels first, the fold sweeps diagonally across, and the
    //      sheet lands flat on the card's spot as it grows into the card's
    //      size. Neither face is re-laid-out while it grows (that reflow was
    //      what flickered): the front is the note at its own size and the
    //      back is the card outline at the card's size, each centred.
    // Closing plays it all backwards and clips the note back on its peg.
    // Returns a Promise that settles once the copy is gone; it never throws,
    // so a failed animation can't strand a dialog or a hidden note.
    const METRIC_DETACH_MS = 320;
    const METRIC_TRAVEL_MS = 900;
    const METRIC_RETURN_MS = 650;
    const METRIC_REPEG_MS = 260;
    const METRIC_DROP_PX = 28;
    const METRIC_CORNER_LIFT = 0.5; // how high the corner arcs, x page width

    // Clip a polygon to the half-plane (p - m)·n <= 0 (Sutherland–Hodgman)
    function clipPolygonToHalfPlane(points, m, n) {
        const side = (p) => (p[0] - m[0]) * n[0] + (p[1] - m[1]) * n[1];
        const out = [];
        points.forEach((p, i) => {
            const q = points[(i + 1) % points.length];
            const sp = side(p);
            const sq = side(q);
            if (sp <= 0) out.push(p);
            if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0)) {
                const t = sp / (sp - sq);
                out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
            }
        });
        return out;
    }
    const polygonCss = (pts) => (pts.length
        ? `polygon(${pts.map(p => `${p[0].toFixed(2)}px ${p[1].toFixed(2)}px`).join(', ')})`
        : 'polygon(0 0, 0 0, 0 0)');

    // The back of the flying note: the open card traced as plain bars, each at
    // the real element's place and size, so nothing shifts when the card fades
    // in over it. Read while the card is laid out (it may still be invisible).
    function metricCardOutline(card) {
        const box = card.getBoundingClientRect();
        const bars = [];
        const add = (r, height = r.height, round = '') => {
            if (r.width < 1) return;
            bars.push(`<span class="pacey-skeleton-line pacey-metric-flyer-bar${round}" style="`
                + `left:${(r.left - box.left).toFixed(1)}px;top:${(r.top - box.top + (r.height - height) / 2).toFixed(1)}px;`
                + `width:${r.width.toFixed(1)}px;height:${height.toFixed(1)}px"></span>`);
        };
        card.querySelectorAll('.pacey-metric-popup-icon, .pacey-metric-popup-zone, .pacey-gauge-bar, .pacey-gauge-legend-dot')
            .forEach(el => add(el.getBoundingClientRect(), undefined, ' pacey-metric-flyer-bar--round'));
        card.querySelectorAll('.pacey-metric-popup-title, .pacey-metric-popup-value, .pacey-metric-popup-unit, '
            + '.pacey-gauge-scale-min, .pacey-gauge-scale-max, .pacey-gauge-legend-text, .pacey-metric-popup-explanation')
            .forEach(el => {
                // One bar per line of text, as thick as the letters
                const range = document.createRange();
                range.selectNodeContents(el);
                const thick = parseFloat(getComputedStyle(el).fontSize) * 0.6;
                [...range.getClientRects()].forEach(r => add(r, thick));
            });
        return bars.join('');
    }

    function flyMetricNote(tile, cardRect, { reverse = false, outline = '', onFree = null, onLanded = null } = {}) {
        const content = document.getElementById('pacey-content') || document.body;
        // Read the note's own paper while it is still showing: a picked tile
        // has gone transparent (only its empty peg stays on the line).
        tile.classList.remove('is-picked');
        const rect = tile.getBoundingClientRect();
        const style = getComputedStyle(tile);
        const paper = style.backgroundColor;
        const padding = style.padding;
        const w = tile.offsetWidth;
        const h = tile.offsetHeight;
        const tilt = parseFloat(style.getPropertyValue('--tilt')) || 0;
        tile.classList.add('is-picked');
        const cw = Math.round(cardRect.width);
        const ch = Math.round(cardRect.height);

        const flyer = document.createElement('div');
        flyer.className = 'pacey-metric-flyer';
        flyer.setAttribute('aria-hidden', 'true');
        // Front: the note as it hung on the line, at its own size
        const front = document.createElement('div');
        front.className = 'pacey-metric-flyer-page pacey-metric-flyer-front';
        front.style.backgroundColor = paper;
        const frontFace = tile.cloneNode(true);
        frontFace.classList.remove('is-picked');
        frontFace.classList.add('pacey-metric-flyer-content');
        ['tabindex', 'role', 'aria-label', 'aria-haspopup', 'style'].forEach(a => frontFace.removeAttribute(a));
        frontFace.querySelector('.pacey-metric-peg')?.remove();
        Object.assign(frontFace.style, {
            backgroundColor: paper, padding,
            width: `${w}px`, height: `${h}px`, left: `calc(50% - ${w / 2}px)`, top: `calc(50% - ${h / 2}px)`,
        });
        front.appendChild(frontFace);
        // Flap: the folded-over part, showing the back of the page. Its own
        // box is the page; it is cut to the folded region and then mirrored
        // across the fold. The back face inside is pre-mirrored so it reads
        // the right way round once folded.
        const flapWrap = document.createElement('div');
        flapWrap.className = 'pacey-metric-flyer-flapwrap';
        const flap = document.createElement('div');
        flap.className = 'pacey-metric-flyer-page pacey-metric-flyer-flap';
        const backMirror = document.createElement('div');
        backMirror.className = 'pacey-metric-flyer-mirror';
        const backFace = document.createElement('div');
        backFace.className = 'pacey-metric-flyer-content pacey-metric-flyer-cardface';
        backFace.innerHTML = outline;
        Object.assign(backFace.style, {
            width: `${cw}px`, height: `${ch}px`, left: `calc(50% - ${cw / 2}px)`, top: `calc(50% - ${ch / 2}px)`,
        });
        backMirror.appendChild(backFace);
        // Light on the fold: crease, roll highlight, then shade to the corner
        const roll = document.createElement('span');
        roll.className = 'pacey-metric-flyer-roll';
        flap.append(backMirror, roll);
        flap.style.clipPath = polygonCss([]); // nothing folded yet
        flapWrap.appendChild(flap);
        // Shade on the front just inside the fold, where the page bends up
        const bend = document.createElement('span');
        bend.className = 'pacey-metric-flyer-bend';
        front.appendChild(bend);
        flyer.append(front, flapWrap);

        const left = rect.left + rect.width / 2 - w / 2;
        const top = rect.top + rect.height / 2 - h / 2;
        Object.assign(flyer.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` });
        content.appendChild(flyer);
        // #pacey-content is its own stacking context (isolation in pacey.css),
        // so a child could never rise above the modal backdrop. Lift that for
        // the flight.
        content.classList.add('is-note-flying');

        const drop = METRIC_DROP_PX;
        const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
        const lerp = (a, b, t) => a + (b - a) * t;
        const from = { l: left, t: top + drop, w, h };
        // The spine is the page's left edge, so the turned page lies to the
        // LEFT of its box: the box travels to just right of the card.
        const to = { l: cardRect.left + cardRect.width, t: cardRect.top, w: cardRect.width, h: cardRect.height };

        // Draw the page at progress u (0 = flat note, 1 = turned onto card)
        const pose = (u) => {
            const e = ease(u);
            const g = e * e * (3 - 2 * e);     // grows late, once the back shows
            const W = lerp(from.w, to.w, g);
            const H = lerp(from.h, to.h, g);
            Object.assign(flyer.style, {
                left: `${lerp(from.l, to.l, e)}px`, top: `${lerp(from.t, to.t, e)}px`,
                width: `${W}px`, height: `${H}px`, transform: `rotate(${lerp(-1.5, 0, e)}deg)`,
            });
            // The lifted corner arcs over the spine's foot: from (W,H) to (-W,H)
            const phi = Math.PI * e;
            const C = [W, H];
            const P = [W * Math.cos(phi), H - W * METRIC_CORNER_LIFT * Math.sin(phi)];
            const dx = C[0] - P[0];
            const dy = C[1] - P[1];
            const len = Math.hypot(dx, dy);
            const page = [[0, 0], [W, 0], [W, H], [0, H]];
            if (len < 0.5) {
                front.style.clipPath = 'none';
                flap.style.clipPath = polygonCss([]);
                return;
            }
            const n = [dx / len, dy / len];               // fold normal, towards the corner
            const M = [(C[0] + P[0]) / 2, (C[1] + P[1]) / 2]; // on the fold
            // Front keeps the side away from the corner; the flap is the rest
            front.style.clipPath = polygonCss(clipPolygonToHalfPlane(page, M, n));
            flap.style.clipPath = polygonCss(clipPolygonToHalfPlane(page, M, [-n[0], -n[1]]));
            // Mirror across the fold: X -> M + L(X - M), L = I - 2nn^T
            const a = 1 - 2 * n[0] * n[0];
            const b = -2 * n[0] * n[1];
            const d = 1 - 2 * n[1] * n[1];
            const ex = M[0] - (a * M[0] + b * M[1]);
            const fy = M[1] - (b * M[0] + d * M[1]);
            flap.style.transform = `matrix(${a}, ${b}, ${b}, ${d}, ${ex}, ${fy})`;
            // Crease and roll run along the fold, across the flap's depth
            const depth = len / 2;
            const ang = Math.atan2(n[1], n[0]) * 180 / Math.PI;
            const strength = Math.sin(Math.PI * e);
            const span = Math.hypot(W, H) * 2;
            Object.assign(roll.style, {
                left: `${M[0]}px`, top: `${M[1] - span / 2}px`, width: `${depth + 2}px`, height: `${span}px`,
                transform: `rotate(${ang}deg)`, opacity: (0.35 + 0.65 * strength).toFixed(3),
            });
            Object.assign(bend.style, {
                left: `${M[0]}px`, top: `${M[1] - span / 2}px`, width: `${Math.min(W * 0.35, depth + 24)}px`, height: `${span}px`,
                transform: `rotate(${ang + 180}deg)`, opacity: strength.toFixed(3),
            });
        };

        const all = [];
        let raf = 0;
        let settled = false;
        let resolveDone;
        const doneP = new Promise(r => { resolveDone = r; });
        const done = () => {
            if (settled) return;
            settled = true;
            cancelAnimationFrame(raf);
            all.forEach(a => { try { a.cancel(); } catch (e) { /* already gone */ } });
            flyer.remove();
            if (!content.querySelector('.pacey-metric-flyer')) content.classList.remove('is-note-flying');
            if (reverse) tile.classList.remove('is-picked');
            resolveDone();
        };
        // Step 1, off the peg: eased in (it resists, then slips free) with a
        // small swing against the jaws.
        const detachFrames = [
            { transform: `translateY(0px) rotate(${tilt}deg)`, offset: 0 },
            { transform: `translateY(${drop * 0.3}px) rotate(${tilt + 2.2}deg)`, offset: 0.45 },
            { transform: `translateY(${drop * 0.55}px) rotate(${tilt - 1}deg)`, offset: 0.7 },
            { transform: `translateY(${drop}px) rotate(-1.5deg)`, offset: 1 },
        ];
        const detach = (ms, easing, dir) => {
            const a = flyer.animate(detachFrames, { duration: ms, easing, fill: 'both', direction: dir });
            all.push(a);
            return a.finished.then(() => { a.cancel(); all.splice(all.indexOf(a), 1); });
        };
        // Step 2, frame by frame: the fold has to be recomputed each frame
        const turn = (ms, from0, to1) => new Promise(resolve => {
            const t0 = performance.now();
            const tick = (now) => {
                if (settled) return resolve();
                const k = Math.min(1, (now - t0) / ms);
                pose(lerp(from0, to1, k));
                if (k < 1) raf = requestAnimationFrame(tick); else resolve();
            };
            pose(from0);
            raf = requestAnimationFrame(tick);
        });
        try {
            if (!reverse) {
                detach(METRIC_DETACH_MS, 'cubic-bezier(0.5, 0, 0.75, 0.3)', 'normal')
                    .then(() => { if (onFree) onFree(); return turn(METRIC_TRAVEL_MS, 0, 1); })
                    // Landed flat: the real card fades in over the held sheet
                    .then(() => {
                        if (onLanded) onLanded();
                        const a = flyer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, delay: 40, fill: 'both' });
                        all.push(a);
                        return a.finished;
                    })
                    .then(done, done);
                setTimeout(() => { if (!settled && onLanded) onLanded(); done(); }, METRIC_DETACH_MS + METRIC_TRAVEL_MS + 1000);
            } else {
                // Backwards: the page turns back into the note, then it is
                // pushed up into the peg's jaws
                turn(METRIC_RETURN_MS, 1, 0)
                    .then(() => {
                        flyer.style.transform = '';
                        Object.assign(flyer.style, { left: `${left}px`, top: `${top}px` });
                        return detach(METRIC_REPEG_MS, 'cubic-bezier(0.2, 0.7, 0.3, 1)', 'reverse');
                    })
                    .then(done, done);
                setTimeout(done, METRIC_RETURN_MS + METRIC_REPEG_MS + 800);
            }
        } catch (e) {
            if (!reverse && onLanded) onLanded();
            done();
        }
        return doneP;
    }

    function metricDisplayLabel(label) {
        if (siteLang.isZh && label === 'Recovery') return tr('Recovery time');
        return tr(label === 'Readiness' ? 'Training readiness' : label);
    }

    // A zone's name as shown. In Chinese a few need a word that fits the
    // metric: a "High" resting heart rate zone is the fittest one, and "Poor"
    // sits below "Low" on the readiness and HRV scales.
    function metricZoneName(metric, zone) {
        if (siteLang.isZh) {
            if (metric === 'Resting HR' && zone === 'High') return tr('Excellent');
            if (metric === 'Recovery' && zone === 'Moderate') return tr('Medium');
            if (zone === 'Poor' && (metric === 'Readiness' || metric === 'HRV')) return tr('Very low');
        }
        return tr(zone);
    }

    let metricPopupSourceTile = null;
    let metricFlight = null; // the open flight, so a stale timer can tell it was closed

    function openMetricPopup(label, currentValue, sourceTile = null) {
        const meta = METRIC_META[label];
        if (!meta) return;

        // VO₂max uses age/gender-specific zones — override the static zones
        // with the dynamic lookup so the gauge reflects the user's demographics
        let zones = label === 'VO₂max' ? getVo2maxZones() : meta.zones;

        // HRV uses Garmin's personal baseline status (Balanced/Unbalanced/Low/Poor)
        // instead of absolute ms ranges. Replace the zones with status-based zones
        // so the popup gauge matches the card color-coding. The active zone is
        // determined by the hrv_status field, not the ms value.
        let hrvActiveZone = null;
        if (label === 'HRV' && lastHrvStatus) {
            const statusKey = lastHrvStatus.toUpperCase();
            const statusColors = meta.statusColors;
            const statusLabels = {
                'BALANCED': 'Balanced',
                'UNBALANCED': 'Unbalanced',
                'LOW': 'Low',
                'POOR': 'Poor',
            };
            // Build 4 equal-width zones for the gauge, colored by Garmin status
            zones = [
                { label: 'Poor', max: 25, color: statusColors['POOR'] },
                { label: 'Low', max: 50, color: statusColors['LOW'] },
                { label: 'Unbalanced', max: 75, color: statusColors['UNBALANCED'] },
                { label: 'Balanced', max: 100, color: statusColors['BALANCED'] },
            ];
            // Determine the active zone from the Garmin status field
            const matchedLabel = statusLabels[statusKey];
            hrvActiveZone = zones.find(z => z.label === matchedLabel) || null;
        }

        // Calculate the position of the current value marker on the gauge (0-100%)
        const range = meta.max - meta.min;
        const valuePct = currentValue !== null
            ? Math.max(0, Math.min(100, ((currentValue - meta.min) / range) * 100))
            : null;

        // Build the zone segments for the gauge bar
        // Each zone is a colored segment spanning from the previous zone's max to this zone's max
        const zoneSegments = zones.map((zone, i) => {
            const prevMax = i === 0 ? meta.min : zones[i - 1].max;
            const leftPct = ((prevMax - meta.min) / range) * 100;
            const widthPct = ((zone.max - prevMax) / range) * 100;
            return { ...zone, leftPct, widthPct };
        });

        // Determine which zone the current value falls into.
        // HRV uses the Garmin status field instead of the numeric value.
        const activeZone = hrvActiveZone || (currentValue !== null
            ? zones.find(z => currentValue <= z.max) || zones[zones.length - 1]
            : null);

        // Build the zone legend items
        const zoneLegend = zones.map(z => `
            <div class="pacey-gauge-legend-item${activeZone && activeZone.label === z.label ? ' pacey-gauge-legend-item--active' : ''}">
                <span class="pacey-gauge-legend-dot" style="background:${z.color}"></span>
                <span class="pacey-gauge-legend-text">${metricZoneName(label, z.label)}</span>
            </div>
        `).join('');

        // Build the gauge bar with zone segments and current value marker.
        // For HRV, the marker is placed at the center of the active status zone
        // since the zones represent statuses, not numeric ranges.
        const markerPct = hrvActiveZone
            ? zoneSegments.find(zs => zs.label === hrvActiveZone.label).leftPct +
              zoneSegments.find(zs => zs.label === hrvActiveZone.label).widthPct / 2
            : valuePct;
        const gaugeBar = `
            <div class="pacey-gauge-bar">
                ${zoneSegments.map(zs => `
                    <div class="pacey-gauge-segment" style="left:${zs.leftPct}%; width:${zs.widthPct}%; background:${zs.color};"></div>
                `).join('')}
                ${markerPct !== null ? `<div class="pacey-gauge-marker" style="left:${markerPct}%;"></div>` : ''}
            </div>
            <div class="pacey-gauge-scale">
                <span class="pacey-gauge-scale-min">${meta.min}</span>
                <span class="pacey-gauge-scale-max">${meta.max} ${tr(meta.unit)}</span>
            </div>
        `;

        // Assemble the full popup content
        metricPopupContent.innerHTML = `
            <div class="pacey-metric-popup-header">
                <span class="pacey-metric-popup-icon">${METRIC_ICONS[label] || ''}</span>
                <h3 class="pacey-metric-popup-title">${metricDisplayLabel(label)}</h3>
            </div>
            <div class="pacey-metric-popup-value-row">
                <span class="pacey-metric-popup-value">${currentValue !== null ? currentValue : '--'}</span>
                <span class="pacey-metric-popup-unit">${tr(meta.unit)}</span>
                ${activeZone ? `<span class="pacey-metric-popup-zone" style="background:${activeZone.color}">${metricZoneName(label, activeZone.label)}</span>` : ''}
            </div>
            <div class="pacey-gauge-section">
                ${gaugeBar}
                <div class="pacey-gauge-legend">${zoneLegend}</div>
            </div>
            <p class="pacey-metric-popup-explanation">${tr(meta.explanation)}</p>
        `;

        // Store the element that triggered this popup so we can return
        // focus to it when the popup closes
        metricPopupTrigger = document.activeElement;
        // Picked off the washing line: the overlay opens with its backdrop
        // held down and the card invisible (so the flight knows where to
        // land). The backdrop fades in once the note is free of its peg, and
        // the card fades in as the note's box reaches it.
        const fly = sourceTile && sourceTile.isConnected && !metricFlightReducedMotion()
            && typeof Element.prototype.animate === 'function';
        metricPopup.classList.remove('pacey-metric-popup--landing');
        metricPopup.classList.toggle('pacey-metric-popup--flying', !!fly);
        metricPopup.classList.toggle('pacey-metric-popup--held', !!fly);
        metricPopup.hidden = false;
        if (fly) {
            metricPopupSourceTile = sourceTile;
            const card = metricPopup.querySelector('.pacey-metric-popup-card');
            const flight = metricFlight = {};
            flyMetricNote(sourceTile, card.getBoundingClientRect(), {
                outline: metricCardOutline(card),
                onFree: () => {
                    if (metricFlight !== flight || metricPopup.hidden) return;
                    metricPopup.classList.remove('pacey-metric-popup--held');
                },
                // Tied to the page actually landing, not a timer, so the
                // card never shows early or leaves a gap after the sheet
                onLanded: () => {
                    if (metricFlight !== flight || metricPopup.hidden) return;
                    metricPopup.classList.add('pacey-metric-popup--landing');
                    metricPopup.classList.remove('pacey-metric-popup--flying');
                },
            });
        }
        // Move focus to the close button so keyboard users can dismiss
        // the popup immediately without tabbing through the full content
        metricPopupClose.focus({ preventScroll: true });
    }

    // =========================================================================
    // Scoring guide modal — explains the 0-10 AI score scale. Same open/close
    // behaviour as the metric popup: close button, overlay click, or Escape.
    // =========================================================================

    const scoreModal = $('#pacey-score-modal');
    const scoreModalClose = $('#pacey-score-modal-close');
    let scoreModalTrigger = null;

    function openScoreModal() {
        if (!scoreModal) return;
        scoreModalTrigger = document.activeElement;
        scoreModal.hidden = false;
        // Move focus to the close button so keyboard users can dismiss
        // the modal immediately without tabbing through the full content
        scoreModalClose.focus();
    }

    function closeScoreModal() {
        if (!scoreModal) return;
        scoreModal.hidden = true;
        // Return focus to the info button that opened the modal
        if (scoreModalTrigger) scoreModalTrigger.focus({ preventScroll: true });
    }

    scoreModalClose.addEventListener('click', closeScoreModal);
    // Close modal when clicking the overlay background
    scoreModal.addEventListener('click', (e) => {
        if (e.target === scoreModal) closeScoreModal();
    });
    // Close modal on Escape key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !scoreModal.hidden) closeScoreModal();
    });
    // Wire up every scoring info button (overview section + readiness page) to the modal
    document.querySelectorAll('.pacey-score-info-btn').forEach(btn => {
        btn.addEventListener('click', openScoreModal);
    });

    // Dimensions explainer modal — explains the six radar dimensions.
    // Mirrors the scoring guide modal's open/close behaviour so both info
    // modals respond to the close button, overlay click, and Escape key.
    const dimensionModal = $('#pacey-dimension-modal');
    const dimensionModalClose = $('#pacey-dimension-modal-close');
    let dimensionModalTrigger = null;

    function openDimensionModal() {
        if (!dimensionModal) return;
        dimensionModalTrigger = document.activeElement;
        dimensionModal.hidden = false;
        // Move focus to the close button so keyboard users can dismiss
        // the modal immediately without tabbing through the full content
        dimensionModalClose.focus();
    }

    function closeDimensionModal() {
        if (!dimensionModal) return;
        dimensionModal.hidden = true;
        // Return focus to the info button that opened the modal
        if (dimensionModalTrigger) dimensionModalTrigger.focus({ preventScroll: true });
    }

    dimensionModalClose.addEventListener('click', closeDimensionModal);
    // Close modal when clicking the overlay background
    dimensionModal.addEventListener('click', (e) => {
        if (e.target === dimensionModal) closeDimensionModal();
    });
    // Close modal on Escape key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !dimensionModal.hidden) closeDimensionModal();
    });
    // Wire up every dimensions info button to the modal
    document.querySelectorAll('.pacey-dimension-info-btn').forEach(btn => {
        btn.addEventListener('click', openDimensionModal);
    });

    // =========================================================================
    // Mileage column chart
    // =========================================================================

    // Helper: format a Date as YYYY-MM-DD in local time (avoids UTC shift)
    function localDateKey(d) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    // Helper: parse start_time which may use space instead of T separator
    function parseDate(s) {
        if (!s) return new Date(NaN);
        return new Date(String(s).replace(' ', 'T'));
    }

    // Monday of the week a date key ('YYYY-MM-DD') falls in, at local midnight.
    // The plan calendar is laid out in Mon-Sun blocks, so anything that snaps a
    // date to a week has to use the same origin or the blocks drift off the grid.
    function mondayOfKey(key) {
        const d = parseDate(key + 'T00:00:00');
        d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
        return d;
    }

    // Monday of "Week 1": the week training for this goal began. Not the
    // plan's own start, which moves to today at every weekly rebuild. Goals
    // saved before training_started_at existed count from the day they were
    // saved. With no race ahead there is no block to count through.
    function trainingStartMonday(plan) {
        const planStart = plan.plan_start || localDateKey(demoClockNow());
        const stamp = raceGoal && !historyOnlyPlanMode()
            && (raceGoal.training_started_at || raceGoal.saved_at);
        const started = stamp ? localDateKey(serverTime(stamp)) : planStart;
        return mondayOfKey(started < planStart ? started : planStart);
    }

    // Which Mon-Sun week of the training a date falls in; below 1 is before it.
    function trainingWeekNumber(dateKey, plan) {
        return Math.round((mondayOfKey(dateKey) - trainingStartMonday(plan)) / 86400000 / 7) + 1;
    }

    // Pinboard theme helper — charts rendered inside the overview inherit the
    // handwriting faces from the scoped theme (via CSS custom properties on the
    // canvas); charts elsewhere fall back to the app's Raleway/Lato.
    function pinboardChartFonts(canvas) {
        const style = getComputedStyle(canvas);
        return {
            heading: style.getPropertyValue('--pacey-chart-heading-font').trim() || 'Raleway',
            body: style.getPropertyValue('--pacey-chart-body-font').trim() || 'Lato',
        };
    }

    // Chart.js paints tooltips straight onto the canvas and has no divider
    // option, so draw the rule ourselves after the tooltip renders — the same
    // hairline the calendar day tooltip uses under its heading. A tooltip with
    // no title (the scatter carries the run name in the body) gets its rule
    // under the first body line instead, so the name still reads as a heading.
    // Registered globally so every chart picks it up.
    const CHART_LINE_HEIGHT = 1.2;   // Chart.js's own font line-height factor
    const paceyTooltipDivider = {
        id: 'paceyTooltipDivider',
        afterDraw(chart) {
            const t = chart.tooltip;
            if (!t || !t.opacity || !t.title) return;
            const o = t.options || {};
            const pad = typeof o.padding === 'number' ? o.padding : (o.padding && o.padding.top) || 0;
            const titleSize = (o.titleFont && o.titleFont.size) || 12;
            const bodySize = (o.bodyFont && o.bodyFont.size) || 14;
            const hasTitle = t.title.length > 0;
            const titleSpacing = o.titleSpacing == null ? 2 : o.titleSpacing;
            const titleMarginBottom = o.titleMarginBottom == null ? 6 : o.titleMarginBottom;
            const bodySpacing = o.bodySpacing == null ? 2 : o.bodySpacing;
            // Chart.js stacks title lines with titleSpacing between them, so
            // the heading block is its lines plus those gaps. The rule then
            // sits in the gap that follows.
            //
            // The heading and body fonts differ in size, so their line boxes
            // leave different leading: measured on screen the heading leaves
            // ~5px below its glyphs while the body leaves ~2px above its own.
            // Offsetting by half the margin alone therefore pushes the rule
            // high — this trims that difference so the space reads even.
            const HEADING_LEADING_DIFF = 3;
            const ruleY = hasTitle
                ? t.y + pad + t.title.length * titleSize * CHART_LINE_HEIGHT
                    + (t.title.length - 1) * titleSpacing
                    + (titleMarginBottom - HEADING_LEADING_DIFF) / 2
                : t.y + pad + bodySize * CHART_LINE_HEIGHT + bodySpacing / 2;
            const ctx = chart.ctx;
            ctx.save();
            ctx.strokeStyle = o.borderColor || 'rgba(0, 0, 0, 0.15)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            // Half-pixel offset keeps a 1px rule crisp instead of smeared
            // across two device pixels.
            const y = Math.round(ruleY) + 0.5;
            ctx.moveTo(t.x + pad, y);
            ctx.lineTo(t.x + t.width - pad, y);
            ctx.stroke();
            ctx.restore();
        },
    };
    if (window.Chart) window.Chart.register(paceyTooltipDivider);

    // Plain-language read under the Weekly Mileage chart: the last four
    // full weeks against the four before them, plus this week so far. The
    // current week is still in progress, so it never counts as a full week.
    function renderMileageNote(weeks) {
        const note = document.getElementById('pacey-mileage-note');
        if (!note) return;
        const last = weeks[weeks.length - 1];
        const weekEnd = last ? new Date(last.date.getTime() + 7 * 86400000) : null;
        const inProgress = !!(weekEnd && demoClockNow() < weekEnd);
        const full = inProgress ? weeks.slice(0, -1) : weeks;
        const avg = (list) => list.reduce((sum, w) => sum + w.total, 0) / list.length;
        // Trail km never enter the road average or its change; they are named
        // beside it ("35 km road, plus 9 km trail") only when there were any.
        const roadTrail = (road, list, average = true) => {
            const trail = list.reduce((sum, w) => sum + (w.trail || 0), 0) / (average ? list.length : 1);
            return Math.round(trail) > 0
                ? tr('{km} km road, plus {trail} km trail', { km: Math.round(road), trail: Math.round(trail) })
                : tr('{km} km', { km: Math.round(road) });
        };
        const parts = [];
        if (full.length >= 8) {
            const recent = avg(full.slice(-4));
            const before = avg(full.slice(-8, -4));
            const p = before > 0 ? Math.round(((recent - before) / before) * 100) : 0;
            const values = { distance: roadTrail(recent, full.slice(-4)), pct: Math.abs(p) };
            parts.push(before <= 0 || Math.abs(p) < 5
                ? tr('Last 4 weeks averaged {distance}, about the same as the 4 before.', values)
                : p > 0
                    ? tr('Last 4 weeks averaged {distance}, up {pct}% on the 4 before.', values)
                    : tr('Last 4 weeks averaged {distance}, down {pct}% on the 4 before.', values));
        } else if (full.length) {
            const n = Math.min(4, full.length);
            const distance = roadTrail(avg(full.slice(-n)), full.slice(-n));
            parts.push(n === 1
                ? tr('Last {n} week averaged {distance}.', { n, distance })
                : tr('Last {n} weeks averaged {distance}.', { n, distance }));
        }
        if (inProgress) parts.push(tr('This week so far: {distance}.', { distance: roadTrail(last.total, [last], false) }));
        note.textContent = parts.join(siteLang.isZh ? '' : ' ');
    }

    function renderMileageChart(weekData) {
        const canvas = document.getElementById('pacey-mileage-chart');
        if (!canvas) return;
        if (mileageChart) mileageChart.destroy();
        // Store week data for theme-change re-render
        lastMileageWeeks = weekData;
        const chartFonts = pinboardChartFonts(canvas);

        // weekData is an array of {week_start, mileage_km, run_count, trail_km} from the backend
        // Build chart values and date objects from the pre-grouped weekly data.
        // mileage_km is road only; trail_km rides beside it (absent on older
        // cached payloads, which simply draw no trail).
        const weeks = weekData.map(w => ({
            date: new Date(w.week_start + 'T00:00:00'),
            total: w.mileage_km || 0,
            runs: w.run_count || 0,
            trail: w.trail_km || 0,
        }));

        const values = weeks.map(w => Math.round(w.total));
        // Trail km stack on top of the road bar as a faint green cap. Weeks
        // without trail get null, so no empty sliver is drawn on them.
        const trailValues = weeks.map(w => (Math.round(w.trail) > 0 ? Math.round(w.trail) : null));
        const hasTrail = trailValues.some(v => v);
        renderMileageNote(weeks);
        const maxVal = Math.max(...weeks.map(w => Math.round(w.total) + Math.round(w.trail)), 10);
        const stepSize = maxVal > 60 ? 20 : maxVal > 30 ? 10 : 5;
        // Headroom above the tallest bar, so the tooltip has somewhere to sit
        // without covering the bars beneath it: round the peak up to the next
        // ten, then add one more ten. suggestedMax rather than max, so a week
        // taller than the computed value expands the scale instead of being
        // clipped by a hard ceiling.
        const suggestedMax = Math.ceil(maxVal / 10) * 10 + 10;

        // Single-row labels: month names only (no W1-W12)
        // Show one label per month — first occurrence of each month
        const monthLabels = weeks.map(w => {
            return w.date.toLocaleDateString(siteLang.locale, { month: 'short' });
        });

        // Deduplicate: keep only the first week of each month, blank out the rest
        // Only label the last week if its month hasn't already appeared — prevents
        // duplicate month labels when the current month spans multiple weeks
        const seenMonths = new Set();
        for (let i = 0; i < monthLabels.length; i++) {
            if (seenMonths.has(monthLabels[i])) {
                monthLabels[i] = '';
            } else {
                seenMonths.add(monthLabels[i]);
            }
        }

        // Read the chart colours from the canvas so they follow the surface the
        // chart actually sits on (paper) rather than the app's root theme
        const chartMuted = getComputedStyle(canvas).getPropertyValue('--pacey-muted').trim() || '#5a7184';
        const chartGridColor = getComputedStyle(canvas).getPropertyValue('--pacey-border').trim() || '#dce8f2';
        // Tooltip colors — adapt to theme
        const chartSurface = getComputedStyle(canvas).getPropertyValue('--pacey-surface').trim() || '#ffffff';
        const chartText = getComputedStyle(canvas).getPropertyValue('--pacey-text').trim() || '#1d3557';
        const chartIsDark = document.documentElement.getAttribute('data-theme') === 'dark';
        // The trail cap's colour comes from the run-type token, so it matches
        // the Trail tag. Kept light: the blue road build has to read first.
        const trailHex = getComputedStyle(canvas).getPropertyValue('--pacey-run-trail').trim() || '#5f7f3a';
        const trailRgba = (alpha) => {
            const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(trailHex);
            return m ? `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})` : trailHex;
        };

        // Flag so the stagger only plays on the initial render, not on
        // chart.update() calls (e.g. theme-driven data swaps)
        let mileageDelayed = false;
        mileageChart = new Chart(canvas, {
            type: 'bar',
            data: {
                labels: monthLabels,
                datasets: [{
                    label: tr('Road'),
                    data: values,
                    stack: 'km',
                    // Single color for all bars regardless of value
                    backgroundColor: 'rgba(69, 123, 157, 0.65)',
                    borderColor: 'rgba(69, 123, 157, 1)',
                    borderWidth: 1,
                    borderRadius: 4,
                    hoverBackgroundColor: 'rgba(69, 123, 157, 0.85)',
                }, {
                    label: tr('Trail'),
                    data: trailValues,
                    stack: 'km',
                    backgroundColor: trailRgba(0.28),
                    borderColor: trailRgba(0.7),
                    borderWidth: 1,
                    borderRadius: 4,
                    hoverBackgroundColor: trailRgba(0.45),
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                // Entrance animation: bars grow from zero at the x-axis and
                // rise one after another (left → right) in a staggered wave.
                // Chart.js animates bar height from the scale base (0) by
                // default; the per-bar delay creates the cascade effect.
                animation: {
                    duration: 700,
                    easing: 'easeOutQuart',
                    delay: (ctx) => {
                        if (ctx.type === 'data' && ctx.mode === 'default' && !mileageDelayed) {
                            return ctx.dataIndex * 45;
                        }
                        return 0;
                    },
                    onComplete: () => { mileageDelayed = true; },
                },
                // One tooltip per week, listing road and trail together
                interaction: { mode: 'index', intersect: true },
                plugins: {
                    // The Road / Trail key is Chart.js's own legend, so it is
                    // drawn on the canvas: the roughness plugin sketches its
                    // swatches like the bars, in the chart's own handwriting.
                    // Only shown once there is trail to tell apart.
                    legend: {
                        display: hasTrail,
                        position: 'bottom',
                        align: 'end',
                        onClick: null,
                        labels: {
                            boxWidth: 14,
                            boxHeight: 10,
                            padding: 12,
                            color: chartMuted,
                            font: { family: chartFonts.heading, size: 13 },
                        },
                    },
                    tooltip: {
                        // Theme-aware tooltip for mileage chart
                        backgroundColor: chartSurface,
                        titleColor: chartText,
                        bodyColor: chartText,
                        borderColor: chartIsDark ? '#4a4034' : '#ddd0b6',
                        borderWidth: 1,
                        titleFont: { family: chartFonts.heading, size: 13 },
                        bodyFont: { family: chartFonts.body, size: 14 },
                        // Standardized tooltip properties — shared across all
                        // Chart.js tooltips so they look identical regardless
                        // of chart type (bar, scatter, etc.)
                        displayColors: false,
                        padding: 8,
                        cornerRadius: 3,
                        // Looser line spacing than Chart.js's defaults (2/6/2),
                        // which crowd the divider against the text.
                        titleSpacing: 4,
                        titleMarginBottom: 10,
                        bodySpacing: 10,
                        // Index mode lists every dataset at the hovered week,
                        // including the Trail one where it is null (no trail
                        // that week). Drop those so the tooltip never reads
                        // "null km trail".
                        filter: (item) => item.raw != null,
                        callbacks: {
                            // Show the full week date range (Monday – Sunday) in the tooltip title
                            title: (ctx) => {
                                const i = ctx[0].dataIndex;
                                const weekStart = weeks[i].date;
                                const weekEnd = new Date(weekStart);
                                weekEnd.setDate(weekEnd.getDate() + 6);
                                const startStr = weekStart.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
                                const endStr = weekEnd.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
                                return `${startStr} – ${endStr}`;
                            },
                            // Show mileage + run count in tooltip, with trail
                            // km on their own line when the week had any
                            label: (ctx) => {
                                const w = weeks[ctx.dataIndex];
                                if (ctx.datasetIndex === 1) return tr('{km} km trail', { km: ctx.raw });
                                const values = { km: ctx.raw, n: w.runs };
                                if (hasTrail) return w.runs === 1 ? tr('{km} km road · {n} run', values) : tr('{km} km road · {n} runs', values);
                                return w.runs === 1 ? tr('{km} km · {n} run', values) : tr('{km} km · {n} runs', values);
                            },
                        }
                    }
                },
                scales: {
                    y: {
                        stacked: true,
                        beginAtZero: true,
                        suggestedMax,
                        title: { display: true, text: 'km', font: { family: chartFonts.heading, size: 13 }, color: chartMuted },
                        ticks: { stepSize, font: { family: chartFonts.heading, size: 13 }, color: chartMuted, callback: v => Math.round(v) },
                        grid: { color: chartGridColor }
                    },
                    x: {
                        stacked: true,
                        // autoSkip: false ensures all month labels are always shown,
                        // even when the chart container is narrow on certain screen sizes
                        ticks: { font: { family: chartFonts.heading, size: 13 }, color: chartMuted, maxRotation: 0, autoSkip: false },
                        grid: { display: false }
                    }
                }
            }
        });
    }

    // =========================================================================
    // Activity calendar
    // =========================================================================

    // ---- Hand-drawn calendar dots ---------------------------------------
    // A day marker is drawn as an inline SVG so it reads like a circle
    // someone sketched and then coloured in with a pencil: a wobbly outline
    // plus a few hatch strokes. Wobble, hatch angle and stroke spacing are
    // seeded from the date, so every dot looks hand-made while a given day
    // keeps the same drawing across re-renders — a refresh must not make the
    // whole calendar twitch into a new arrangement.
    function mulberry32(seed) {
        let a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    // Geometry lives in a 24x24 box so the SVG scales to any dot size, and
    // stays inside the box so nothing spills past the dot's own footprint.
    // `hollow` draws just a faint sketched ring, for days with no run.
    function calendarDotSvg(colors, seed, hollow) {
        const rand = mulberry32(seed);
        const C = 12;      // centre
        const R = 8.3;     // nominal radius
        const uid = 'pcd' + seed;

        // Hand-drawn outline. Few points, each nudged radially and slightly
        // off-angle, plus a small centre offset — that gives a low-frequency
        // wobble like a real freehand circle, rather than high-frequency
        // bumpiness. The points are then smoothed into a closed curve
        // (Catmull-Rom), because straight segments read as a polygon.
        const steps = 9;
        const ox = (rand() - 0.5) * 0.7, oy = (rand() - 0.5) * 0.7;
        const pts = [];
        for (let i = 0; i < steps; i++) {
            const a = (i / steps) * Math.PI * 2 - Math.PI / 2 + (rand() - 0.5) * 0.11;
            const rr = R + (rand() - 0.5) * 1.0;
            pts.push([C + ox + Math.cos(a) * rr, C + oy + Math.sin(a) * rr]);
        }
        const at = (i) => pts[((i % steps) + steps) % steps];
        let outline = `M ${at(0)[0].toFixed(2)} ${at(0)[1].toFixed(2)}`;
        for (let i = 0; i < steps; i++) {
            const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
            outline += ` C ${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(2)} ${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(2)},`
                + ` ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(2)} ${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(2)},`
                + ` ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
        }
        outline += ' Z';

        // Pencil hatching: near-parallel strokes across the circle at an angle
        // that varies per dot, with per-stroke width and opacity jitter. All
        // of it is clipped to the outline, so the colour stays inside the line.
        const hatch = (color) => {
            const angle = (-34 + (rand() - 0.5) * 26) * Math.PI / 180;
            const nx = -Math.sin(angle), ny = Math.cos(angle);
            const tx = Math.cos(angle) * R, ty = Math.sin(angle) * R;
            const gap = (R * 2) / 4.2;
            let out = '';
            for (let i = 0; i < 4; i++) {
                const off = -R + gap * (i + 0.5) + (rand() - 0.5) * 0.7;
                const cx = C + nx * off, cy = C + ny * off;
                out += `<line x1="${(cx - tx).toFixed(2)}" y1="${(cy - ty).toFixed(2)}"`
                    + ` x2="${(cx + tx).toFixed(2)}" y2="${(cy + ty).toFixed(2)}"`
                    + ` stroke="${color}" stroke-width="${(1.5 + rand() * 0.7).toFixed(2)}"`
                    + ` stroke-linecap="round" opacity="${(0.5 + rand() * 0.25).toFixed(2)}"/>`;
            }
            return out;
        };

        const split = colors.length > 1;
        let defs = '', body = '';
        if (!hollow) {
            defs = `<clipPath id="${uid}"><path d="${outline}"/></clipPath>`
                + (split
                    ? `<clipPath id="${uid}L"><rect x="0" y="0" width="${C}" height="24"/></clipPath>`
                      + `<clipPath id="${uid}R"><rect x="${C}" y="0" width="${C}" height="24"/></clipPath>`
                    : '');
            // Two run types: left half in one colour, right half in the other.
            // The outer clip keeps everything inside the drawn circle; the
            // inner clips divide it, and nested clips intersect.
            body = split
                ? `<g clip-path="url(#${uid})">`
                    + `<rect x="0" y="0" width="${C}" height="24" fill="${colors[0]}" opacity="0.26"/>`
                    + `<rect x="${C}" y="0" width="${C}" height="24" fill="${colors[1]}" opacity="0.26"/>`
                    + `<g clip-path="url(#${uid}L)">${hatch(colors[0])}</g>`
                    + `<g clip-path="url(#${uid}R)">${hatch(colors[1])}</g>`
                  + `</g>`
                : `<g clip-path="url(#${uid})">`
                    + `<path d="${outline}" fill="${colors[0]}" opacity="0.26"/>`
                    + hatch(colors[0])
                  + `</g>`;
        }

        // The drawn line itself. A filled dot takes its own run colour as an
        // attribute; a hollow one gets a class so the stylesheet can supply a
        // theme-aware colour (presentation attributes can't hold var()).
        const line = hollow
            ? `<path d="${outline}" class="pacey-calendar-dot-stroke" fill="none"`
                + ` stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/>`
            : `<path d="${outline}" fill="none" stroke="${colors[0]}" stroke-width="1.5"`
                + ` stroke-linejoin="round" stroke-linecap="round" opacity="0.9"/>`;

        return `<svg class="pacey-calendar-dot-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">`
            + (defs ? `<defs>${defs}</defs>` : '') + body + line + '</svg>';
    }

    function renderCalendar(activities) {
        const now = demoClockNow();
        const year = now.getFullYear();
        const month = now.getMonth();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const today = now.getDate();

        // Update card title
        const monthName = now.toLocaleDateString(siteLang.locale, { month: 'long', year: 'numeric' });
        const cardTitle = calendarEl.closest('.pacey-chart-card')?.querySelector('.pacey-card-title');
        if (cardTitle) cardTitle.textContent = monthName;

        // Collect every run for each day of the current month, keeping each
        // run's tag so dots can be coloured by run type. A day with two
        // different run types gets a split (left/right halves) dot.
        const dayRuns = {}; // day -> [{ name, tag, distance, pace, hr }]
        activities.forEach(a => {
            if (!isRunningActivity(a)) return;
            const d = parseDate(a.start_time);
            if (isNaN(d.getTime())) return;
            if (d.getMonth() === month && d.getFullYear() === year) {
                const day = d.getDate();
                const tag = a.run_tag || 'Run';
                (dayRuns[day] = dayRuns[day] || []).push({
                    name: a.name || tr('Run'),
                    tag,
                    distance: a.distance || 0,
                    pace: a.avg_pace ? formatPace(a.avg_pace) : '--',
                    hr: Math.round(a.avg_hr) || null,
                });
            }
        });

        // Header row
        const dayNames = siteLang.isZh ? ['日', '一', '二', '三', '四', '五', '六'] : ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
        let html = '<div class="pacey-calendar-header">';
        dayNames.forEach(d => { html += `<span>${d}</span>`; });
        html += '</div><div class="pacey-calendar-grid">';

        // First day offset (0 = Sunday)
        const firstDay = new Date(year, month, 1).getDay();

        // Empty cells before 1st
        for (let i = 0; i < firstDay; i++) {
            html += '<span class="pacey-calendar-dot empty"></span>';
        }

        // Day dots — drawn as hand-sketched, pencil-coloured circles rather
        // than flat fills, so the calendar reads like a page someone marked
        // up. A day with two different run types is coloured in two halves.
        // data-day lets the click handler look up the day's runs for the
        // tooltip.
        for (let day = 1; day <= daysInMonth; day++) {
            const runs = dayRuns[day];
            const isToday = day === today;

            let cls = 'pacey-calendar-dot has-sketch';
            let inner = '';
            // One seed per date, so a day's plain ring and its coloured-in
            // version are the same drawn circle.
            const seed = year * 10000 + (month + 1) * 100 + day;
            if (runs) {
                cls += ' has-runs';
                // Distinct run types on this day (preserve first-seen order)
                const tags = [];
                runs.forEach(r => { if (!tags.includes(r.tag)) tags.push(r.tag); });
                const colors = tags.map(t => RUN_TAG_COLOR[t] || RUN_TAG_COLOR['Easy']);
                inner = calendarDotSvg(colors.slice(0, 2), seed, false);
            } else {
                // No run — a faint sketched ring, so the whole month reads as
                // hand-marked instead of a grid of stamped circles.
                inner = calendarDotSvg([], seed, true);
            }
            if (isToday) cls += ' today';

            const dataAttr = runs ? `data-day="${day}"` : '';
            html += `<span class="${cls}" ${dataAttr}>${inner}</span>`;
        }

        html += '</div>';
        calendarEl.innerHTML = html;

        // Plain-language read under the calendar: active days so far this
        // month and the distance they add up to.
        const calendarNote = document.getElementById('pacey-calendar-note');
        if (calendarNote) {
            const activeDays = Object.keys(dayRuns).length;
            const runCount = Object.values(dayRuns).reduce((n, runs) => n + runs.length, 0);
            const km = Object.values(dayRuns).flat().reduce((sum, r) => sum + (Number(r.distance) || 0), 0);
            const values = { active: activeDays, days: today, n: runCount, km: Math.round(km) };
            calendarNote.textContent = !activeDays ? tr('No runs yet this month.')
                : today === 1
                    ? runCount === 1
                        ? tr('Ran on {active} of {days} day so far this month: {n} run, {km} km.', values)
                        : tr('Ran on {active} of {days} day so far this month: {n} runs, {km} km.', values)
                    : runCount === 1
                        ? tr('Ran on {active} of {days} days so far this month: {n} run, {km} km.', values)
                        : tr('Ran on {active} of {days} days so far this month: {n} runs, {km} km.', values);
        }

        // Wire click handlers on dots that have runs — show a tooltip
        // listing the day's runs (display-only, standardized styling).
        calendarEl.querySelectorAll('.pacey-calendar-dot.has-runs').forEach(dot => {
            dot.addEventListener('click', (e) => {
                e.stopPropagation();
                showCalendarTooltip(e.currentTarget, dayRuns, monthName);
            });
        });
    }

    // Calendar day tooltip — shown when a dot is clicked. Lists the runs
    // on that day (display-only, no navigation). Reuses a single DOM
    // element and the shared .pacey-chart-tooltip styling so it matches the
    // radar chart tooltip design.
    let calendarTooltipEl = null;
    let calendarTooltipDismissBound = false;
    function showCalendarTooltip(dot, dayRuns, monthName) {
        const day = parseInt(dot.getAttribute('data-day'), 10);
        const runs = dayRuns[day] || [];
        if (!runs.length) return;

        // Reuse a single tooltip element across clicks
        if (!calendarTooltipEl) {
            calendarTooltipEl = document.createElement('div');
            calendarTooltipEl.className = 'pacey-chart-tooltip pacey-calendar-tooltip';
            document.body.appendChild(calendarTooltipEl);
        }

        // Bind dismiss handlers once — close when clicking outside, on
        // scroll, or on Escape so the tooltip never lingers stale.
        if (!calendarTooltipDismissBound) {
            calendarTooltipDismissBound = true;
            document.addEventListener('click', (e) => {
                if (!calendarTooltipEl) return;
                if (calendarTooltipEl.contains(e.target)) return;
                if (e.target && e.target.classList && e.target.classList.contains('pacey-calendar-dot')) return;
                calendarTooltipEl.style.opacity = 0;
            }, true);
            window.addEventListener('scroll', () => {
                if (calendarTooltipEl) calendarTooltipEl.style.opacity = 0;
            }, { passive: true });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && calendarTooltipEl) calendarTooltipEl.style.opacity = 0;
            });
        }

        const dateLabel = siteLang.isZh
            ? `${monthName.replace(/^\d+年/, '')}${day}日`
            : `${monthName.split(' ')[0]} ${day}`;
        calendarTooltipEl.innerHTML = `
            <div class="pacey-calendar-tooltip-date">${dateLabel}</div>
            ${runs.map(r => {
                const color = RUN_TAG_COLOR[r.tag] || RUN_TAG_COLOR['Easy'];
                const meta = `${r.distance} km · ${r.pace}/km${r.hr ? ' · ' + r.hr + ' bpm' : ''}`;
                return `
                    <div class="pacey-calendar-tooltip-run">
                        <span class="pacey-calendar-tooltip-run-dot" style="background:${color}"></span>
                        <span class="pacey-calendar-tooltip-run-text">
                            <span class="pacey-calendar-tooltip-run-name">${escapeHtml(r.name)}</span>
                            <span class="pacey-calendar-tooltip-run-meta">${meta}</span>
                        </span>
                    </div>
                `;
            }).join('')}
        `;

        // Position below the dot, clamped to the viewport horizontally.
        // Measure after content is set so width is accurate.
        const rect = dot.getBoundingClientRect();
        const tw = calendarTooltipEl.offsetWidth || 160;
        let left = rect.left + rect.width / 2 - tw / 2;
        left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
        const top = rect.bottom + window.scrollY + 8;
        calendarTooltipEl.style.left = `${left}px`;
        calendarTooltipEl.style.top = `${top}px`;
        calendarTooltipEl.style.opacity = 1;
    }

    // =========================================================================
    // Activities list
    // =========================================================================

    // Render a list of activities grouped by month with month separator headers.
    // showMonthTotal: when true (activities page), shows total km per month; hidden on overview
    // showMonthHeader: when true, renders the month name header above each group;
    //   false on the overview so the 5 activities appear as a flat list
    function buildActivityListHtml(activities, showMonthTotal = false, showMonthHeader = true) {
        if (!activities.length) return `<p class="pacey-metric-label">${tr('No activities found.')}</p>`;

        // Group activities by month (YYYY-MM key) preserving original order
        const groups = [];
        activities.forEach((a, idx) => {
            const d = a.start_time ? parseDate(a.start_time) : null;
            const key = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : 'unknown';
            if (!groups.length || groups[groups.length - 1].key !== key) {
                groups.push({ key, month: d ? d.toLocaleDateString(siteLang.locale, { month: 'long', year: 'numeric' }) : tr('Unknown'), activities: [], totalKm: 0, trailKm: 0 });
            }
            const group = groups[groups.length - 1];
            group.activities.push({ activity: a, originalIndex: idx });
            // Trail km are totalled apart, so the month figure stays road km
            // like the Weekly Mileage chart.
            if (isTrailActivity(a)) group.trailKm += a.distance || 0;
            else group.totalKm += a.distance || 0;
        });

        // Build HTML with optional month headers between groups.
        // Month headers + totals only shown on the full activities page.
        return groups.map(group => `
            ${showMonthHeader ? `<div class="pacey-activity-month-header">
                <span class="pacey-activity-month-name">${group.month}</span>
                ${showMonthTotal ? `<span class="pacey-activity-month-total">${group.totalKm || !group.trailKm ? (group.trailKm ? tr('{road}, plus {trail} km trail', { road: tr('{km} km road', { km: Math.round(group.totalKm) }), trail: Math.round(group.trailKm) }) : `${Math.round(group.totalKm)} km`) : tr('{km} km trail', { km: Math.round(group.trailKm) })}</span>` : ''}
            </div>` : ''}
            ${group.activities.map(({ activity, originalIndex }) => buildActivityItem(activity, originalIndex)).join('')}
        `).join('');
    }

    function renderActivities(activities) {
        // Filter out non-running activities (hiking, cycling, etc.) — only show
        // runs. Trail runs are listed too; the charts still use isRunningActivity.
        const runningOnly = activities.filter(isListedActivity);
        if (!runningOnly.length) {
            activitiesList.innerHTML = `<p class="pacey-metric-label">${tr('No recent activities found.')}</p>`;
            if (activitiesFull) activitiesFull.innerHTML = `<p class="pacey-metric-label">${tr('No activities found.')}</p>`;
            return;
        }

        // Always recompute race goal pace for run classification — the goal
        // may have changed since the last render (e.g. after onboarding)
        raceGoalPaceMs = raceGoal ? computeGoalPaceMs(raceGoal) : 0;

        // Overview: 5 latest as a flat list — no month headers or totals
        activitiesList.innerHTML = runningOnly.slice(0, 5).map((a, i) => buildActivityItem(a, i, true)).join('');
        activitiesList.querySelectorAll('a').forEach(link => link.addEventListener('click', () => {
            recentRunReturn = { link, y: window.scrollY };
        }));
        // Full page: all activities, grouped by month — show month totals
        if (activitiesFull) activitiesFull.innerHTML = buildActivityListHtml(runningOnly, true);

        // Wire up expand/collapse handlers on all activity headers.
        // Replaces the old inline onclick approach — now supports keyboard
        // (Enter/Space) and updates aria-expanded for screen readers.

        if (activitiesFull) attachActivityHeaderHandlers(activitiesFull);
        revealLinkedActivity();
    }

    // Attach click + keyboard handlers to all activity headers within a container.
    // Toggles the .open class on the parent .pacey-activity-item and updates
    // aria-expanded so screen readers announce the expanded/collapsed state.
    function attachActivityHeaderHandlers(container) {
        container.querySelectorAll('.pacey-activity-header').forEach(header => {
            const toggleActivity = () => {
                const item = header.parentElement;
                const isOpen = item.classList.toggle('open');
                header.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
                setDisclosureExpanded(
                    item.querySelector('.pacey-activity-detail'), isOpen, header);
            };
            header.addEventListener('click', toggleActivity);
            header.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleActivity();
                }
            });
        });
    }

    // Activity icons — all from Tabler Icons (MIT-licensed, 24×24 grid, 2px
    // stroke). Only activity types in the allowed set have icons; unmapped
    // types fall back to the running icon.
    // Sources: https://tabler.io/icons

    // Running — Tabler "run" icon
    const RUNNING_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M4 17l5 1l.75 -1.5"/><path d="M15 21l0 -4l-4 -3l1 -6"/><path d="M7 12l0 -3l5 -1l3 3l3 1"/></svg>';

    // Trail running — Tabler "run" + "mountain" ridge line at 50% opacity
    const TRAIL_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M4 17l5 1l.75 -1.5"/><path d="M15 21l0 -4l-4 -3l1 -6"/><path d="M7 12l0 -3l5 -1l3 3l3 1"/><path d="M3 20h18l-6.921 -14.612a2.3 2.3 0 0 0 -4.158 0l-6.921 14.612" stroke-width="1.5" opacity="0.5"/></svg>';

    // Strength training — Tabler "barbell" icon
    const STRENGTH_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h1"/><path d="M6 8h-2a1 1 0 0 0 -1 1v6a1 1 0 0 0 1 1h2"/><path d="M6 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1 -1v-10a1 1 0 0 0 -1 -1h-1a1 1 0 0 0 -1 1"/><path d="M9 12h6"/><path d="M15 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1 -1v-10a1 1 0 0 0 -1 -1h-1a1 1 0 0 0 -1 1"/><path d="M18 8h2a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-2"/><path d="M22 12h-1"/></svg>';

    // Hiking / walking — Tabler "walk" icon
    const HIKING_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M7 21l3 -4"/><path d="M16 21l-2 -4l-3 -3l1 -6"/><path d="M6 12l2 -3l4 -1l3 3l3 1"/></svg>';

    // Map Garmin typeKey → icon. Only allowed activity types are listed;
    // unmapped types fall back to the running icon.
    const ACTIVITY_ICONS = {
        'running': RUNNING_ICON_SVG,
        'trail_running': TRAIL_ICON_SVG,
        'track_running': RUNNING_ICON_SVG,
        'treadmill_running': RUNNING_ICON_SVG,
        'virtual_run': RUNNING_ICON_SVG,
        'strength_training': STRENGTH_ICON_SVG,
        'hiit': STRENGTH_ICON_SVG,
        'indoor_cardio': STRENGTH_ICON_SVG,
        'fitness_equipment': STRENGTH_ICON_SVG,
        'hiking': HIKING_ICON_SVG,
        'rucking': HIKING_ICON_SVG,
        'walking': HIKING_ICON_SVG,
    };

    function getActivityIcon(type) {
        const t = (type || 'running').toLowerCase();
        return ACTIVITY_ICONS[t] || RUNNING_ICON_SVG;
    }

    // Classify a run into a training type tag using pace + HR heuristics.
    // Compares each run's pace, HR, and distance to the runner's median values
    // to determine the workout type. Returns { label, className } for the tag.
    //
    // Heuristic logic:
    // - Interval: fast pace (below 85% of median pace in m/s = faster), short distance
    // - Tempo: fast pace, sustained (medium distance), high HR
    // - LSD: slow pace (above median), long distance (>130% of median)
    // - Easy: slow pace, short distance, low HR
    // Compute race goal pace in m/s from the race goal data
    function computeGoalPaceMs(goal) {
        if (!goal || !goal.time_target) return 0;
        const distKm = goalDistanceKm(goal);
        if (!distKm) return 0;
        // Parse H:MM:SS or MM:SS
        const parts = goal.time_target.split(':').map(Number);
        let totalSec = 0;
        if (parts.length === 3) totalSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
        else if (parts.length === 2) totalSec = parts[0] * 60 + parts[1];
        if (totalSec <= 0) return 0;
        // m/s = (km * 1000) / seconds
        return (distKm * 1000) / totalSec;
    }

    // Classify a run using race-goal-based heuristics:
    // Check if an activity is a running workout (not hiking, cycling, etc.)
    function isRunningActivity(a) {
        const type = (a.type || '').toLowerCase();
        if (!type) return true; // if no type, assume running
        // Filter out known non-running types
        if (type === 'trail_running') return false;
        const nonRunning = ['hiking', 'cycling', 'swimming', 'walking', 'other', 'uncategorized'];
        return !nonRunning.some(t => type.includes(t));
    }

    // Garmin-tagged trail runs. They are listed with a Trail tag but kept out
    // of every chart and pace baseline: terrain slows the pace and would skew
    // the road picture (see TRAIL_TYPES in api/lib/_shared.py).
    function isTrailActivity(a) {
        return (a.type || '').toLowerCase() === 'trail_running';
    }

    // What the activities list shows: every run the charts use, plus trail
    // runs. Hikes and walks stay out of the list.
    function isListedActivity(a) {
        return isRunningActivity(a) || isTrailActivity(a);
    }

    // Run tag styling lookup — the classifier itself lives server-side
    // (single source of truth, shared with the AI lap-selection); the backend
    // sends run_tag with every activity and we only map the label to CSS.
    // Run type → CSS class. Non-running tags use a neutral grey style so
    // they're visually distinct from run-specific tags.
    function runTagName(tag) {
        const names = {
            'Long Run': 'Long run', 'LSD': 'Long run', 'Race Pace Long': 'Race-pace long run',
            'Tempo Long': 'Long tempo', 'Speedwork': 'Intervals',
            'Race Pace': 'Race pace', 'Warmup': 'Warm-up',
        };
        return tr(names[tag] || tag || 'Run');
    }

    const RUN_TAG_CLASS = {
        'Run': 'pacey-run-tag--easy',
        'Warmup': 'pacey-run-tag--warmup',
        'Tempo Long': 'pacey-run-tag--tempo-long',
        'Tempo': 'pacey-run-tag--tempo-long',
        'Race Pace': 'pacey-run-tag--race-pace-long',
        'Race Pace Long': 'pacey-run-tag--race-pace-long',
        'Long Run': 'pacey-run-tag--lsd',
        'LSD': 'pacey-run-tag--lsd',
        'Speedwork': 'pacey-run-tag--speedwork',
        'Easy': 'pacey-run-tag--easy',
        'Trail': 'pacey-run-tag--trail',
        'Strength': 'pacey-run-tag--cross-train',
        'HIIT': 'pacey-run-tag--cross-train',
        'Cardio': 'pacey-run-tag--cross-train',
        'Hike': 'pacey-run-tag--cross-train',
        'Walk': 'pacey-run-tag--cross-train',
        'Ruck': 'pacey-run-tag--cross-train',
    };

    // Run type → dot fill colour. Reads the tokenised CSS custom properties
    // (--pacey-run-*) so calendar dots match the run-tag colours and respect
    // dark mode automatically. Falls back to hardcoded hex if the token is
    // missing (e.g. older browsers without CSS variable support).
    // Resolve against #pacey-content (the pinboard scope) so the paper-context
    // token values are picked up on the dashboard.
    const cssVar = (name, fallback) =>
        getComputedStyle(document.getElementById('pacey-content') || document.documentElement).getPropertyValue(name).trim() || fallback;
    const RUN_TAG_COLOR = {
        'Run': cssVar('--pacey-run-easy', '#388e8e'),
        'Easy': cssVar('--pacey-run-easy', '#388e8e'),
        'Warmup': cssVar('--pacey-run-warmup', '#7a7a7a'),
        'Tempo Long': cssVar('--pacey-run-tempo', '#8a6313'),
        'Tempo': cssVar('--pacey-run-tempo', '#8a6313'),
        'Race Pace': cssVar('--pacey-run-race-pace', '#2f6fb0'),
        'Race Pace Long': cssVar('--pacey-run-race-pace', '#2f6fb0'),
        'Long Run': cssVar('--pacey-run-lsd', '#5d6db0'),
        'LSD': cssVar('--pacey-run-lsd', '#5d6db0'),
        'Speedwork': cssVar('--pacey-run-speedwork', '#c44b4b'),
        // Non-running activities share a neutral colour
        'Strength': cssVar('--pacey-run-cross-train', '#8a8a8a'),
        'HIIT': cssVar('--pacey-run-cross-train', '#8a8a8a'),
        'Cardio': cssVar('--pacey-run-cross-train', '#8a8a8a'),
        'Hike': cssVar('--pacey-run-cross-train', '#8a8a8a'),
        'Walk': cssVar('--pacey-run-cross-train', '#8a8a8a'),
        'Ruck': cssVar('--pacey-run-cross-train', '#8a8a8a'),
    };

    // Metric zone colours — the vivid scale that the metric values, the popup
    // gauges and the zone chips all read in.
    //
    // Deliberately NOT the app's --pacey-accent-* tokens. Those are mixed to sit
    // quietly on paper, which is the opposite of what a score wants: at 48-62%
    // saturation they read as drab, and on the metric post-its two of them were
    // barely legible at all — amber came out at 1.6:1 and grey at 1.9:1. These
    // are the same hues pushed to 80-94% saturation, so a score reads at a
    // glance rather than needing to be picked out.
    //
    // Fixed hexes rather than theme-resolved: the metric post-its stay light in
    // both themes, so these marks are always dark-on-light and never need to
    // adapt. Every one of them clears 3:1 against the darkest post-it variant,
    // which is the AA bar for text at display size.
    const METRIC_ZONE_COLORS = {
        '--pacey-accent-red': '#c81e11',
        '--pacey-accent-amber': '#c2410c',
        '--pacey-accent-green': '#1a7f37',
        '--pacey-accent-purple': '#c026d3',
        '--pacey-accent-grey': '#6b7280',
        '--pacey-blue': '#0b74c4',
    };

    // One zone's token name to its colour. Idempotent — a colour that is already
    // a hex passes straight through, so this is safe to re-run.
    const metricZoneColor = (token) =>
        (typeof token === 'string' && token.startsWith('--'))
            ? (METRIC_ZONE_COLORS[token] || token)
            : token;

    const resolveMetricZoneColors = () => {
        Object.values(METRIC_META).forEach(meta => {
            (meta.zones || []).forEach(zone => { zone.color = metricZoneColor(zone.color); });
            if (meta.statusColors) {
                Object.keys(meta.statusColors).forEach(key => {
                    meta.statusColors[key] = metricZoneColor(meta.statusColors[key]);
                });
            }
        });
    };
    resolveMetricZoneColors();

    function buildActivityItem(a, i, preview = false) {
        // Remember the full record by id so the insight button can hand it to
        // the API without re-querying the DOM (the rendered row keeps only the
        // figures it displays).
        if (a.id != null) activityById.set(String(a.id), a);
        const date = a.start_time ? parseDate(a.start_time).toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' }) : '--';
        const pace = a.avg_pace ? formatPace(a.avg_pace) : '--';
        const iconSvg = getActivityIcon(a.type);
        const ascent = a.elevation_gain ? `${a.elevation_gain}m` : '--';
        const cadence = a.avg_cadence ? `${Math.round(a.avg_cadence)} spm` : '--';
        const duration = formatExactDuration(a.duration_sec, a.duration);
        const elapsed = a.elapsed_duration ? formatExactDuration(a.elapsed_sec, a.elapsed_duration) : duration;
        // Render the tag computed server-side by the single classifier
        const runTagLabel = a.run_tag || 'Run';
        const runTag = {
            label: runTagName(runTagLabel),
            className: RUN_TAG_CLASS[runTagLabel] || 'pacey-run-tag--easy',
        };

        const activityId = a.id != null ? String(a.id) : '';
        const href = /^\d+$/.test(activityId) ? '#activities/' + activityId : '#activities';
        const name = escapeHtml(a.name);
        const described = { name, date, km: a.distance, pace };
        const header = preview
            ? `<a class="pacey-activity-header" href="${href}" aria-label="${tr('{name} on {date}, {km} km at {pace} per km. View in Activities.', described)}">`
            : `<div class="pacey-activity-header" role="button" tabindex="0" aria-expanded="false" aria-label="${tr('{name} on {date}, {km} km at {pace} per km. Select to expand details.', described)}">`;
        // Label above, unit beside the number, the same order as the expanded
        // detail. A missing reading is a bare "--", with no unit after it.
        const stat = (label, value, unit) => `<div class="pacey-activity-stat">
                            <span class="pacey-activity-stat-label">${label}</span>
                            <span class="pacey-activity-stat-value">${value}${value === '--' ? '' : ` <span class="pacey-activity-stat-unit">${unit}</span>`}</span>
                        </div>`;
        const summary = `
                    <div class="pacey-activity-summary">
                        <div class="pacey-activity-icon">${iconSvg}</div>
                        <span class="pacey-activity-name">${name}</span>
                        <span class="pacey-activity-date">${date}</span>
                        <span class="pacey-run-tag ${runTag.className}">${escapeHtml(runTag.label)}</span>
                    </div>
                    <div class="pacey-activity-meta">
                        ${stat(tr('Distance'), a.distance, 'km')}
                        ${stat(tr('Pace'), pace, '/km')}
                        ${stat(tr('Avg HR'), Math.round(a.avg_hr) || '--', 'bpm')}
                    </div>
                    <svg class="pacey-activity-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="${preview ? '9 6 15 12 9 18' : '6 9 12 15 18 9'}"/></svg>`;
        const item = `<div class="pacey-activity-item" data-index="${i}" data-activity-id="${escapeHtml(activityId)}">`;
        if (preview) return `${item}${header}${summary}</a></div>`;
        return `${item}${header}${summary}</div>
                <div class="pacey-activity-detail pacey-disclosure" inert aria-hidden="true">
                    <div class="pacey-disclosure-inner">
                    <div class="pacey-activity-detail-inner">
                    <div class="pacey-activity-detail-grid">
                        <div class="pacey-activity-detail-item">
                            <span class="pacey-activity-detail-label">${tr('Duration')}</span>
                            <span class="pacey-activity-detail-value">${duration}</span>
                        </div>
                        <div class="pacey-activity-detail-item">
                            <span class="pacey-activity-detail-label">${tr('Elapsed')}</span>
                            <span class="pacey-activity-detail-value">${elapsed}</span>
                        </div>
                        <div class="pacey-activity-detail-item">
                            <span class="pacey-activity-detail-label">${tr('Calories')}</span>
                            <span class="pacey-activity-detail-value">${a.calories || '--'}</span>
                        </div>
                        <div class="pacey-activity-detail-item">
                            <span class="pacey-activity-detail-label">${tr('Max HR')}</span>
                            <span class="pacey-activity-detail-value">${a.max_hr ? Math.round(a.max_hr) + ' bpm' : '--'}</span>
                        </div>
                        <div class="pacey-activity-detail-item">
                            <span class="pacey-activity-detail-label">${tr('Cadence')}</span>
                            <span class="pacey-activity-detail-value">${cadence}</span>
                        </div>
                        <div class="pacey-activity-detail-item">
                            <span class="pacey-activity-detail-label">${tr('Ascent')}</span>
                            <span class="pacey-activity-detail-value">${ascent}</span>
                        </div>
                    </div>
                    <!-- Coach's read on this run, filled on demand. The slot
                         holds the button until it is asked for, then the
                         skeleton, then the read itself with "Ask more". -->
                    <div class="pacey-activity-insight" data-insight-slot="${a.id != null ? a.id : ''}">${activityInsightSlotHtml(a)}</div>
                    </div>
                    </div>
                </div>
            </div>`;
    }

    // =========================================================================
    // Coach's read on a single activity
    // =========================================================================
    //
    // Asked for rather than generated with the list: the AI call is the
    // expensive part, and most expanded runs do not warrant one. Results are
    // cached in memory per activity, so collapsing and re-opening a run — or a
    // re-render of the list — does not spend another call.

    const activityInsights = new Map();   // activity id -> {status, data}
    const activityById = new Map();       // activity id -> the activity record

    function activityInsightSlotHtml(a) {
        const id = a.id != null ? String(a.id) : '';
        const entry = activityInsights.get(id);
        if (!entry) {
            return `<button class="pacey-btn pacey-btn-secondary pacey-activity-insight-btn" type="button" data-activity-insight="${id}">${tr("Coach's insight")}</button>`;
        }
        if (entry.status === 'loading') return activityInsightSkeletonHtml(a);
        if (entry.status === 'error') {
            return `<p class="pacey-activity-insight-error">${escapeHtml(entry.message ? coach(entry.message) : tr('Could not write your insight right now. Try again later.'))}</p>`;
        }
        // The one way on from the read: into the coach chat, with this run.
        return `<p class="pacey-activity-insight-text">${escapeHtml(window.__demoMode ? entry.text : coach(entry.text))}</p>`
            + `<button class="pacey-btn pacey-btn-secondary pacey-activity-ask-btn" type="button" data-ask-coach="${escapeHtml(id)}"><svg class="pacey-icon" width="20" height="20" aria-hidden="true"><use href="#pacey-icon-chat"/></svg>${tr('Ask more')}</button>`;
    }

    // The read's own paragraph with bars for words, so the block does not jump
    // when the text lands.
    function activityInsightSkeletonHtml(a) {
        return `<p class="pacey-activity-insight-text pacey-activity-insight-loading pacey-ai-insight-loading">${skeletonCopy(window.__demoMode ? getMockActivityInsight(a) : 440)}</p>`;
    }

    // Ask for the read on one run. The activity travels with the request; the
    // laps are fetched server-side, where the Garmin client lives, and the
    // result is cached there per run — so this only costs an AI call the first
    // time a run is asked about, on any device.
    async function loadActivityInsight(id) {
        const key = String(id);
        const entry = activityInsights.get(key);
        if (entry && entry.status === 'loading') return;
        const activity = activityById.get(key);
        if (!activity) return;

        activityInsights.set(key, { status: 'loading' });
        renderActivityInsightSlots(key);

        if (window.__demoMode) {
            setTimeout(() => {
                activityInsights.set(key, { status: 'ok', text: getMockActivityInsight(activity) });
                renderActivityInsightSlots(key);
            }, DEMO_CHART_LOADING_MS);
            return;
        }

        try {
            const resp = await apiCall('POST', 'activities', { activity });
            const data = await resp.json();
            if (resp.ok && data.insight) await coachReady([data.insight]);
            activityInsights.set(key, resp.ok && data.insight
                ? { status: 'ok', text: data.insight }
                : { status: 'error', message: limitMessage(resp, data) });
        } catch (err) {
            activityInsights.set(key, { status: 'error' });
        }
        renderActivityInsightSlots(key);
    }

    // One activity can be rendered twice — the overview's short list and the
    // full page — so every slot for this id is refreshed together.
    function renderActivityInsightSlots(id) {
        const activity = activityById.get(String(id));
        if (!activity) return;
        document.querySelectorAll(`[data-insight-slot="${String(id)}"]`).forEach(slot => {
            const wasLoading = !!slot.querySelector('.pacey-activity-insight-loading');
            slot.innerHTML = activityInsightSlotHtml(activity);
            if (wasLoading) fadeInContent(slot);
        });
    }

    // The insight button is re-rendered with the list, so it is handled by
    // delegation rather than bound per render.
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-activity-insight]');
        if (btn) loadActivityInsight(btn.getAttribute('data-activity-insight'));
    });

    // Canned read for demo mode — there is no server to run the coach, and the
    // mock runs carry no laps to read.
    function getMockActivityInsight(a) {
        const pace = a.avg_pace ? formatPace(a.avg_pace) : '--';
        return tr('{name} — {km} km at {pace}/km, and it held together from start to finish rather than drifting late. '
            + 'Sessions like this are the ones that quietly build the race: you are teaching your legs to hold a steady effort for longer, '
            + 'which is exactly what the half marathon asks for in its closing kilometres. '
            + 'The number worth noticing is your average heart rate of {hr} bpm — low for the pace you were running, '
            + 'which says the aerobic work is landing and this pace is getting cheaper to hold.',
            { name: a.name, km: a.distance, pace, hr: a.avg_hr || '--' });
    }

    function formatPace(speedMs) {
        if (!speedMs || speedMs <= 0) return '--';
        const secPerKm = 1000 / speedMs;
        const mins = Math.floor(secPerKm / 60);
        const secs = Math.floor(secPerKm % 60);
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    }

    function formatDuration(minutes) {
        if (!minutes) return '--';
        const hrs = Math.floor(minutes / 60);
        const mins = Math.floor(minutes % 60);
        return hrs > 0 ? tr('{hrs}h {mins}m', { hrs, mins }) : tr('{mins}m', { mins });
    }

    // To the second. Lists saved before the seconds were carry only minutes
    // rounded to a tenth, so those show without seconds rather than a guess.
    function formatExactDuration(totalSec, minutes) {
        if (!totalSec) return formatDuration(minutes);
        const hrs = Math.floor(totalSec / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        const secs = totalSec % 60;
        return hrs > 0 ? tr('{hrs}h {mins}m {secs}s', { hrs, mins, secs }) : tr('{mins}m {secs}s', { mins, secs });
    }

    function escapeHtml(str) {
        return (str == null ? '' : String(str))
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // =========================================================================
    // Shared disclosure state — every expanding/collapsing panel goes through
    // this one helper so the logical state can never drift from what CSS shows
    // or what screen readers announce.
    //
    // The panel is a .pacey-disclosure grid that animates rows 0fr→1fr on its
    // .is-open class; never the [hidden] attribute — display:none would kill
    // the transition. inert + aria-hidden keep a closed panel out of the tab
    // order and the accessibility tree, while aria-expanded on the trigger
    // stays the authoritative announced state.
    // =========================================================================
    function setDisclosureExpanded(panel, open, trigger) {
        if (!panel) return;
        panel.classList.toggle('is-open', !!open);
        if (open) {
            panel.removeAttribute('inert');
            panel.removeAttribute('aria-hidden');
        } else {
            // Focus can never sit inside inert content — hand it back to the
            // trigger before the panel closes.
            const active = document.activeElement;
            if (trigger && active && panel.contains(active)) trigger.focus();
            panel.setAttribute('inert', '');
            panel.setAttribute('aria-hidden', 'true');
        }
    }

    // The mobile vitals drawer only collapses where the metrics grid actually
    // renders it as the 0fr collapse grid — the pinboard carousel flattens the
    // wrapper into display:contents so the extra tiles are always visible, and
    // inert there would wrongly cut them from focus and screen readers. Check
    // the computed display rather than the viewport width alone.
    function syncVitalsDisclosure() {
        const extra = metricsGrid && metricsGrid.querySelector('.pacey-metrics-extra');
        if (!extra) return;
        let drawerActive = false;
        try {
            drawerActive = typeof getComputedStyle === 'function'
                && getComputedStyle(extra).display === 'grid';
        } catch (e) { drawerActive = false; }
        const expanded = metricsGrid.classList.contains('pacey-metrics-grid--expanded');
        // Focus inside the extra tiles goes back to the More-vitals trigger
        // before inert lands — including on renders and breakpoint resyncs.
        setDisclosureExpanded(
            extra, expanded || !drawerActive, $('#pacey-vitals-show-more'));
    }

    // Crossing the collapse breakpoint changes whether the drawer exists at
    // all — resync so a stale inert can never survive onto visible tiles.
    const vitalsDrawerMq = typeof window.matchMedia === 'function'
        ? window.matchMedia('(max-width: 30rem)') : null;
    if (vitalsDrawerMq && typeof vitalsDrawerMq.addEventListener === 'function') {
        vitalsDrawerMq.addEventListener('change', syncVitalsDisclosure);
    }

    // =========================================================================
    // Collapsible overview sections (legibility refresh) — Race Course,
    // Training Trends, Body & Recovery and Training Log are each a full-width
    // header button that opens a shared .pacey-disclosure panel, so the
    // overview is a short list of rows on a phone instead of nine screens.
    // Collapsed by default below 64rem (1024px), open from there up. At 90rem
    // and above the three chart-board sections are laid out as one grid (see
    // .pacey-chart-board in pacey.css), so they are forced open and their
    // headers stop being controls. The sections' own [hidden] logic (no course,
    // no body trends yet) is untouched — it hides the whole <section>.
    // =========================================================================
    function resizeOverviewPanelContents(panel) {
        if (!panel) return;
        // A canvas that sat in a closed panel (or was hidden when it was
        // built) must re-measure now that the panel has its real height.
        panel.querySelectorAll('canvas').forEach(c => {
            const chart = typeof Chart !== 'undefined' && Chart.getChart ? Chart.getChart(c) : null;
            if (chart) chart.resize();
        });
        // MapLibre: resizeCourseMap() guards on a real size and re-applies the
        // original framing the first time the map has a box.
        if (panel.querySelector('#pacey-course-map')) resizeCourseMap();
    }

    function setOverviewSectionOpen(trigger, open) {
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        if (!panel) return;
        const was = panel.classList.contains('is-open');
        trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        setDisclosureExpanded(panel, open, trigger);
        if (open && !was) {
            // Resize once the row transition has finished; the timeout covers
            // reduced motion (no transition event) and interrupted transitions.
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                panel.removeEventListener('transitionend', onEnd);
                resizeOverviewPanelContents(panel);
            };
            const onEnd = (e) => { if (e.target === panel) finish(); };
            panel.addEventListener('transitionend', onEnd);
            setTimeout(finish, 360);
        }
    }

    // Open one overview section by its <section> id (used when something
    // elsewhere scrolls to it, e.g. the goal card's course preview).
    function openOverviewSection(sectionId) {
        const section = document.getElementById(sectionId);
        const trigger = section && section.querySelector('.pacey-collapse-trigger');
        if (trigger && trigger.getAttribute('aria-expanded') !== 'true') {
            setOverviewSectionOpen(trigger, true);
        }
    }

    function initOverviewCollapsibles() {
        const triggers = Array.from(document.querySelectorAll('.pacey-collapse-trigger'));
        if (!triggers.length) return;
        const hasMq = typeof window.matchMedia === 'function';
        const wideMq = hasMq ? window.matchMedia('(min-width: 64rem)') : null;
        const boardMq = hasMq ? window.matchMedia('(min-width: 90rem)') : null;
        const inBoard = (t) => !!t.closest('#pacey-chart-board');
        const boardLocked = () => !!(boardMq && boardMq.matches);

        triggers.forEach(trigger => {
            setOverviewSectionOpen(trigger, !!(wideMq && wideMq.matches));
            trigger.addEventListener('click', () => {
                if (inBoard(trigger) && boardLocked()) return;
                setOverviewSectionOpen(trigger, trigger.getAttribute('aria-expanded') !== 'true');
            });
        });

        const syncBoardLock = () => {
            triggers.forEach(trigger => {
                if (!inBoard(trigger)) return;
                if (boardLocked()) {
                    trigger.setAttribute('aria-disabled', 'true');
                    setOverviewSectionOpen(trigger, true);
                } else {
                    trigger.removeAttribute('aria-disabled');
                }
            });
        };
        syncBoardLock();
        if (boardMq && typeof boardMq.addEventListener === 'function') {
            boardMq.addEventListener('change', syncBoardLock);
        }
        // Growing past 1024px opens whatever is still closed; shrinking never
        // closes anything the runner opened.
        if (wideMq && typeof wideMq.addEventListener === 'function') {
            wideMq.addEventListener('change', (e) => {
                if (e.matches) triggers.forEach(t => setOverviewSectionOpen(t, true));
            });
        }
    }
    initOverviewCollapsibles();

    // =========================================================================
    // Pace Distribution vs Goal Pace — histogram of recent run paces
    // overlaid with a vertical goal pace line
    // =========================================================================

    // Format a decimal minute value as a pace label "M:SS" (e.g. 5.5 → "5:30")
    // Used by the dynamic pace distribution bucket labels
    function formatPaceLabel(decimalMin) {
        if (decimalMin <= 0) return '0:00';
        const mins = Math.floor(decimalMin);
        const secs = Math.round((decimalMin - mins) * 60);
        // Handle rounding up to 60 (e.g. 5:59.8 → 6:00)
        if (secs === 60) return `${mins + 1}:00`;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    }

    function renderPaceDistribution(activities) {
        const canvas = document.getElementById('pacey-pace-distribution-chart');
        if (!canvas) return;
        // Tear the previous draw down once, up front — every early return
        // below leaves a cleared canvas and no dangling chart pointer.
        if (paceDistChart) { paceDistChart.destroy(); paceDistChart = null; }
        // Store activities for theme-change re-render
        lastPaceDistActivities = activities;
        if (!activities.length) return;
        const chartFonts = pinboardChartFonts(canvas);

        // Filter: only running activities, exclude warmup (<2km) and non-running types
        const runs = activities.filter(a => isRunningActivity(a) && (a.distance || 0) >= 2);
        if (!runs.length) return;

        // The baseline the buckets centre on, in priority order: the active
        // goal's target pace; with no goal, the latest completed race's
        // ACTUAL finish pace (the account-supplied reference — never its
        // typed target); and with neither, the median pace of the loaded
        // runs so the histogram still has a sensible middle.
        let baselineSecPerKm = 0;
        let baselineLabel = [];
        if (raceGoalPaceMs > 0) {
            baselineSecPerKm = 1000 / raceGoalPaceMs;
            baselineLabel = [tr('Race')];
        } else if (paceReference && Number.isFinite(paceReference.pace_ms) && paceReference.pace_ms > 0) {
            baselineSecPerKm = 1000 / paceReference.pace_ms;
            baselineLabel = tr('Last race').split(' ');
        } else {
            const runSecs = runs
                .filter(a => Number.isFinite(a.avg_pace) && a.avg_pace > 0)
                .map(a => 1000 / a.avg_pace)
                .sort((x, y) => x - y);
            if (runSecs.length) {
                // Even-length medians average the middle two, matching the
                // backend's statistics.median semantics.
                const mid = Math.floor(runSecs.length / 2);
                baselineSecPerKm = runSecs.length % 2
                    ? runSecs[mid]
                    : (runSecs[mid - 1] + runSecs[mid]) / 2;
                baselineLabel = tr('Usual pace').split(' ');
            }
        }
        // No baseline at all — no goal, no finished race, no usable paces —
        // means there is nothing meaningful to centre the chart on; the
        // teardown above already cleared whatever was drawn.
        if (!(baselineSecPerKm > 0)) return;

        // Dynamic 30-second pace buckets — 5 columns total, centered on the
        // baseline pace so it always falls in the 3rd bucket (index 2,
        // green). The baseline bucket spans ±15 seconds around it (30 sec
        // total), placing it dead-center in the green bar. Two faster
        // buckets step down in 30-second increments below it, two slower
        // buckets step up above it. All calculations are done in seconds
        // for precision, then converted to decimal minutes.
        const bucketWidthSec = 30; // 30 seconds per bucket
        const goalBucketIndex = 2; // 3rd bucket — always green
        // Baseline bucket: ±15 seconds around the centre pace. Edges are
        // floored at 1s so an unusually fast baseline can never produce a
        // zero or negative bound.
        const edge = (s) => Math.max(1, s);
        const goalBucketMinSec = edge(baselineSecPerKm - 15);
        const goalBucketMaxSec = baselineSecPerKm + 15;
        // Convert seconds to decimal minutes for bucket ranges
        const secToMin = (s) => s / 60;
        const buckets = [
            { label: `<${formatPaceLabel(secToMin(edge(goalBucketMinSec - bucketWidthSec)))}`, min: -Infinity, max: secToMin(edge(goalBucketMinSec - bucketWidthSec)) },
            { label: [`${formatPaceLabel(secToMin(edge(goalBucketMinSec - bucketWidthSec)))}–`, formatPaceLabel(secToMin(goalBucketMinSec))], min: secToMin(edge(goalBucketMinSec - bucketWidthSec)), max: secToMin(goalBucketMinSec) },
            // Baseline bucket — its caption is part of the label itself (as
            // extra lines via Chart.js multi-line array) so it renders
            // naturally under the pace range without a custom plugin. The
            // ranges break after the dash so they fit without tilting.
            { label: [`${formatPaceLabel(secToMin(goalBucketMinSec))}–`, formatPaceLabel(secToMin(goalBucketMaxSec)), ...baselineLabel], min: secToMin(goalBucketMinSec), max: secToMin(goalBucketMaxSec) },
            { label: [`${formatPaceLabel(secToMin(goalBucketMaxSec))}–`, formatPaceLabel(secToMin(edge(goalBucketMaxSec + bucketWidthSec)))], min: secToMin(goalBucketMaxSec), max: secToMin(edge(goalBucketMaxSec + bucketWidthSec)) },
            { label: `>${formatPaceLabel(secToMin(edge(goalBucketMaxSec + bucketWidthSec)))}`, min: secToMin(edge(goalBucketMaxSec + bucketWidthSec)), max: Infinity },
        ];

        // Compute total distance and average HR per bucket
        const bucketData = buckets.map(b => ({ label: b.label, distance: 0, hrSum: 0, count: 0 }));
        runs.forEach(a => {
            if (!Number.isFinite(a.avg_pace) || a.avg_pace <= 0) return;
            const paceMinPerKm = (1000 / a.avg_pace) / 60; // convert m/s → min/km
            for (let i = 0; i < buckets.length; i++) {
                if (paceMinPerKm >= buckets[i].min && paceMinPerKm < buckets[i].max) {
                    bucketData[i].distance += a.distance || 0;
                    if (a.avg_hr) bucketData[i].hrSum += a.avg_hr;
                    bucketData[i].count++;
                    break;
                }
            }
        });

        const distances = bucketData.map(b => Math.round(b.distance * 10) / 10);

        // Pace-based colour scheme — 5 buckets, goal pace always index 2
        // (3rd column, green). Hot-to-cold gradient: red (too fast) → yellow
        // (slightly fast) → green (goal) → teal (slightly slow) → blue (slow).
        const barColors = [
            'rgba(196, 75, 75, 0.8)',    // 1st — fastest, red
            'rgba(204, 182, 42, 0.8)',   // 2nd — slightly faster, yellow
            'rgba(63, 123, 79, 0.8)',    // 3rd — goal pace, green
            'rgba(38, 139, 139, 0.8)',   // 4th — slightly slower, teal
            'rgba(69, 123, 157, 0.8)',   // 5th — slowest, blue
        ];

        // Read colours from the canvas so labels follow the paper surface
        const chartMuted = getComputedStyle(canvas).getPropertyValue('--pacey-muted').trim() || '#5a7184';
        const chartGridColor = getComputedStyle(canvas).getPropertyValue('--pacey-border').trim() || '#dce8f2';
        // Standardized theme-aware tooltip colours — shared with the weekly
        // mileage, HR vs pace, and calendar tooltips so all charts match.
        const chartSurface = getComputedStyle(canvas).getPropertyValue('--pacey-surface').trim() || '#ffffff';
        const chartText = getComputedStyle(canvas).getPropertyValue('--pacey-text').trim() || '#1d3557';
        const chartIsDark = document.documentElement.getAttribute('data-theme') === 'dark';

        // Update the card title to reflect the number of activities analysed
        const paceTitleEl = canvas.closest('.pacey-chart-card')?.querySelector('.pacey-card-title');
        if (paceTitleEl) paceTitleEl.textContent = tr('Pace Breakdown, last {n} runs', { n: runs.length });

        paceDistChart = new Chart(canvas, {
            type: 'bar',
            data: {
                labels: buckets.map(b => b.label),
                datasets: [{
                    label: tr('Total Distance (km)'),
                    data: distances,
                    backgroundColor: barColors,
                    borderColor: barColors.map(c => c.replace('0.8', '1')),
                    borderWidth: 1,
                    borderRadius: 4,
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        // Standardized theme-aware tooltip styling
                        backgroundColor: chartSurface,
                        titleColor: chartText,
                        bodyColor: chartText,
                        borderColor: chartIsDark ? '#4a4034' : '#ddd0b6',
                        borderWidth: 1,
                        titleFont: { family: chartFonts.heading, size: 13 },
                        bodyFont: { family: chartFonts.body, size: 14 },
                        displayColors: false,
                        padding: 8,
                        cornerRadius: 3,
                        // Looser line spacing than Chart.js's defaults (2/6/2),
                        // which crowd the divider against the text.
                        titleSpacing: 4,
                        titleMarginBottom: 10,
                        bodySpacing: 10,
                        callbacks: {
                            title: (items) => [].concat(bucketData[items[0].dataIndex].label).join(' ').replace('– ', '–'),
                            label: (ctx) => {
                                const b = bucketData[ctx.dataIndex];
                                return b.count === 1
                                    ? tr('{km} km · {n} run', { km: ctx.raw, n: b.count })
                                    : tr('{km} km · {n} runs', { km: ctx.raw, n: b.count });
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        title: { display: true, text: tr('Pace (min/km)'), font: { family: chartFonts.heading, size: 13 }, color: chartMuted },
                        ticks: { font: { family: chartFonts.heading, size: 13 }, color: chartMuted }
                    },
                    y: {
                        beginAtZero: true,
                        title: { display: true, text: tr('Total Distance (km)'), font: { family: chartFonts.heading, size: 13 }, color: chartMuted },
                        ticks: { font: { family: chartFonts.heading, size: 13 }, color: chartMuted, callback: v => Math.round(v) },
                        grid: { color: chartGridColor }
                    }
                }
            }
        });
    }

    // =========================================================================
    // HR vs Pace Scatter — each dot is a run from the last 12 weeks
    // X = pace (min/km), Y = average HR (bpm), colour = recency
    // =========================================================================

    function renderHrPaceScatter(activities) {
        const canvas = document.getElementById('pacey-hr-pace-scatter');
        if (!canvas || !activities.length) return;
        if (hrPaceScatter) hrPaceScatter.destroy();
        // Store activities for theme-change re-render
        lastHrPaceActivities = activities;
        const chartFonts = pinboardChartFonts(canvas);

        // Filter to runs only: exclude non-running types (hiking etc.), warmup runs (<2km),
        // and require both pace + HR data, within the last 12 weeks
        const now = demoClockNow();
        const twelveWeeksAgo = new Date(now.getTime() - 12 * 7 * 24 * 60 * 60 * 1000);
        const validRuns = activities
            .filter(a => isRunningActivity(a) && (a.distance || 0) >= 2)
            .filter(a => a.avg_pace && a.avg_pace > 0 && a.avg_hr && a.avg_hr > 0 && a.start_time)
            .map(a => ({
                pace: (1000 / a.avg_pace) / 60, // m/s → min/km
                hr: Math.round(a.avg_hr),
                date: parseDate(a.start_time),
                distance: a.distance || 0,
                name: a.name || '',
            }))
            .filter(r => r.date && r.date >= twelveWeeksAgo)
            .sort((a, b) => a.date - b.date); // oldest first

        if (!validRuns.length) return;

        // Map each run to a recency colour: dark green (oldest) → light green (newest)
        const minDate = validRuns[0].date.getTime();
        const maxDate = validRuns[validRuns.length - 1].date.getTime();
        const dateRange = maxDate - minDate || 1;

        // Build point data + per-point colours in parallel arrays for Chart.js scatter
        const scatterData = [];
        const pointColors = [];
        const pointBorders = [];

        validRuns.forEach(r => {
            const t = (r.date.getTime() - minDate) / dateRange; // 0 = oldest, 1 = newest
            // Dark green (#1a472a) → light green (#7ddf90) based on recency
            const r_col = Math.round(26 + t * 99);
            const g_col = Math.round(71 + t * 152);
            const b_col = Math.round(42 + t * 102);
            scatterData.push({
                x: Math.round(r.pace * 100) / 100,
                y: r.hr,
                distance: r.distance,
                date: r.date,
                name: r.name,
            });
            pointColors.push(`rgba(${r_col}, ${g_col}, ${b_col}, 0.7)`);
            pointBorders.push(`rgba(${r_col}, ${g_col}, ${b_col}, 1)`);
        });

        // Read colours from the canvas so labels follow the paper surface
        const chartMuted = getComputedStyle(canvas).getPropertyValue('--pacey-muted').trim() || '#5a7184';
        const chartGridColor = getComputedStyle(canvas).getPropertyValue('--pacey-border').trim() || '#dce8f2';
        // Standardized theme-aware tooltip colours — shared across all charts
        const chartSurface = getComputedStyle(canvas).getPropertyValue('--pacey-surface').trim() || '#ffffff';
        const chartText = getComputedStyle(canvas).getPropertyValue('--pacey-text').trim() || '#1d3557';
        const chartIsDark = document.documentElement.getAttribute('data-theme') === 'dark';

        hrPaceScatter = new Chart(canvas, {
            type: 'scatter',
            data: {
                datasets: [{
                    label: tr('Runs'),
                    data: scatterData,
                    pointBackgroundColor: pointColors,
                    pointBorderColor: pointBorders,
                    pointRadius: 6,
                    pointHoverRadius: 9,
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        // Standardized theme-aware tooltip styling
                        backgroundColor: chartSurface,
                        titleColor: chartText,
                        bodyColor: chartText,
                        borderColor: chartIsDark ? '#4a4034' : '#ddd0b6',
                        borderWidth: 1,
                        titleFont: { family: chartFonts.heading, size: 13 },
                        bodyFont: { family: chartFonts.body, size: 14 },
                        displayColors: false,
                        padding: 8,
                        cornerRadius: 3,
                        // Looser line spacing than Chart.js's defaults (2/6/2),
                        // which crowd the divider against the text. The scatter
                        // has no title, so bodySpacing does the work there.
                        titleSpacing: 4,
                        titleMarginBottom: 10,
                        bodySpacing: 10,
                        callbacks: {
                            // Returning an array puts the run name on its own
                            // line, with the numbers beneath it.
                            label: (ctx) => {
                                const p = scatterData[ctx.dataIndex];
                                const paceStr = `${Math.floor(p.x)}:${String(Math.round((p.x % 1) * 60)).padStart(2, '0')}/km`;
                                const dateStr = p.date.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
                                return [
                                    p.name || tr('Run'),
                                    `${paceStr} · ${p.y} bpm · ${p.distance}km · ${dateStr}`,
                                ];
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        // Multi-line axis title: the main label plus
                        // directional hints at each end. Chart.js renders
                        // the title array as stacked lines, and align:
                        // 'center' keeps it centered under the axis.
                        title: { display: true, text: tr('Pace (min/km)'), font: { family: chartFonts.heading, size: 13 }, color: chartMuted },
                        ticks: { font: { family: chartFonts.heading, size: 13 }, color: chartMuted },
                        grid: { color: chartGridColor },
                        // Reverse so faster paces (lower min/km) are on the left
                        reverse: true,
                    },
                    y: {
                        title: { display: true, text: tr('Avg Heart Rate (bpm)'), font: { family: chartFonts.heading, size: 13 }, color: chartMuted },
                        ticks: { font: { family: chartFonts.heading, size: 13 }, color: chartMuted },
                        grid: { color: chartGridColor }
                    }
                }
            }
        });
    }

    // =========================================================================
    // Body & Recovery — Garmin's 60-day body signals (metrics.trends)
    // =========================================================================

    // Each series arrives as date-sorted [YYYY-MM-DD, value] pairs. HRV,
    // resting HR and sleep share one chart by plotting each as a % against its
    // own 60-day average, so three different units sit on one axis. Resting HR
    // is flipped (lower is better) so "up" means "more recovered" for all three.
    const RECOVERY_SERIES = [
        // Orangey yellow, not purple: purple sat too close to sleep's blue on a small screen
        { key: 'hrv', label: 'HRV', unit: 'ms', invert: false, token: '--pacey-trend-hrv', fallback: '#f0a81c' },
        { key: 'resting_hr', label: 'Resting HR', unit: 'bpm', invert: true, token: '--pacey-accent-red', fallback: '#c44b4b' },
        { key: 'sleep_score', label: 'Sleep', unit: '', invert: false, token: '--pinboard-pin-blue', fallback: '#2f6fb0' },
    ];
    const FITNESS_SERIES = [
        { key: 'vo2max', label: 'VO2 max', decimals: 1, token: '--pacey-accent-purple', fallback: '#9b6dd0' },
        // Purple and green, so neither shares a colour with the Recovery lines beside it
        { key: 'endurance_score', label: 'Endurance score', decimals: 0, token: '--pacey-accent-green', fallback: '#3f7b4f' },
    ];

    function clearBodyTrends() {
        if (recoveryChart) { recoveryChart.destroy(); recoveryChart = null; }
        fitnessCharts.forEach(c => c.destroy());
        fitnessCharts = [];
        lastBodyTrends = null;
        const section = document.getElementById('pacey-body-trends');
        if (section) section.hidden = true;
    }

    // Shared look for the trend charts: the standard tooltip and quiet axes.
    function bodyTrendChartStyle(canvas) {
        const style = getComputedStyle(canvas);
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        return {
            style,
            fonts: pinboardChartFonts(canvas),
            muted: style.getPropertyValue('--pacey-muted').trim() || '#5a7184',
            grid: style.getPropertyValue('--pacey-border').trim() || '#dce8f2',
            surface: style.getPropertyValue('--pacey-surface').trim() || '#ffffff',
            text: style.getPropertyValue('--pacey-text').trim() || '#1d3557',
            tooltipBorder: isDark ? '#4a4034' : '#ddd0b6',
        };
    }

    function bodyTrendTooltip(c, callbacks) {
        return {
            backgroundColor: c.surface,
            titleColor: c.text,
            bodyColor: c.text,
            borderColor: c.tooltipBorder,
            borderWidth: 1,
            titleFont: { family: c.fonts.heading, size: 13 },
            bodyFont: { family: c.fonts.body, size: 14 },
            padding: 8,
            cornerRadius: 3,
            titleSpacing: 4,
            titleMarginBottom: 10,
            bodySpacing: 10,
            callbacks,
        };
    }

    function trendDayLabel(iso) {
        const d = new Date(`${iso}T00:00:00`);
        return d.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
    }

    function renderBodyTrends(trends) {
        const section = document.getElementById('pacey-body-trends');
        if (!section || !trends || typeof Chart === 'undefined') return;
        lastBodyTrends = trends;
        const hasRecovery = RECOVERY_SERIES.some(s => (trends[s.key] || []).length >= 2);
        const hasFitness = FITNESS_SERIES.some(s => (trends[s.key] || []).length >= 2);
        const recoveryCard = document.getElementById('pacey-recovery-card');
        const fitnessCard = document.getElementById('pacey-fitness-card');
        if (recoveryCard) recoveryCard.hidden = !hasRecovery;
        if (fitnessCard) fitnessCard.hidden = !hasFitness;
        section.hidden = !hasRecovery && !hasFitness;
        if (hasRecovery) renderRecoveryChart(trends);
        if (hasFitness) renderFitnessRows(trends);
    }

    function renderRecoveryChart(trends) {
        const canvas = document.getElementById('pacey-recovery-chart');
        if (!canvas) return;
        if (recoveryChart) { recoveryChart.destroy(); recoveryChart = null; }
        const c = bodyTrendChartStyle(canvas);

        // One shared day axis covering every date any series reports
        const allDays = [...new Set(RECOVERY_SERIES.flatMap(s => (trends[s.key] || []).map(p => p[0])))].sort();
        const series = RECOVERY_SERIES
            .map(s => {
                const pairs = (trends[s.key] || []).filter(p => Number.isFinite(p[1]) && p[1] > 0);
                if (pairs.length < 2) return null;
                const byDay = new Map(pairs);
                const avg = pairs.reduce((sum, p) => sum + p[1], 0) / pairs.length;
                const pct = (v) => ((v - avg) / avg) * 100 * (s.invert ? -1 : 1);
                // 3-day trailing average so one bad night doesn't spike the line
                const raw = allDays.map(d => (byDay.has(d) ? byDay.get(d) : null));
                const smooth = raw.map((v, i) => {
                    if (v == null) return null;
                    const win = raw.slice(Math.max(0, i - 2), i + 1).filter(x => x != null);
                    return Math.round(pct(win.reduce((a, b) => a + b, 0) / win.length) * 10) / 10;
                });
                const latest = pairs[pairs.length - 1][1];
                const recent = pairs.slice(-7).map(p => p[1]);
                const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length;
                const color = c.style.getPropertyValue(s.token).trim() || s.fallback;
                return { ...s, raw, smooth, avg, latest, recentAvg, color };
            })
            .filter(Boolean);

        // Legend: today's real value for each line, in its line colour
        const legend = document.getElementById('pacey-recovery-legend');
        if (legend) {
            legend.innerHTML = series.map(s => `
                <li class="pacey-trend-legend-item" style="--pacey-trend-color: ${s.color}">
                    <span class="pacey-trend-legend-swatch" aria-hidden="true"></span>
                    <span class="pacey-trend-legend-label">${tr(s.label)}</span>
                    <span class="pacey-trend-legend-value">${Math.round(s.latest)}${s.unit ? ` ${s.unit}` : ''}</span>
                </li>`).join('');
        }

        // Plain-language read of the last 7 days against the 60-day normal
        const note = document.getElementById('pacey-recovery-note');
        if (note) {
            const phrase = (s) => {
                const diff = s.recentAvg - s.avg;
                if (s.key === 'resting_hr') {
                    const bpm = Math.round(Math.abs(diff));
                    if (bpm < 1) return tr('resting HR steady');
                    return diff < 0 ? tr('resting HR {bpm} bpm lower', { bpm }) : tr('resting HR {bpm} bpm higher', { bpm });
                }
                const p = Math.round((diff / s.avg) * 100);
                const pct = Math.abs(p);
                if (s.label === 'HRV') {
                    if (pct < 3) return tr('HRV about normal');
                    return p > 0 ? tr('HRV up {pct}%', { pct }) : tr('HRV down {pct}%', { pct });
                }
                if (pct < 3) return tr('sleep about normal');
                return p > 0 ? tr('sleep up {pct}%', { pct }) : tr('sleep down {pct}%', { pct });
            };
            note.textContent = series.length
                ? tr('Last 7 days vs normal: {list}.', { list: series.map(phrase).join(siteLang.isZh ? '，' : ', ') })
                : '';
        }

        // Symmetric y range so the "normal" line sits in the middle
        const extent = Math.max(10, ...series.flatMap(s => s.smooth.filter(v => v != null).map(Math.abs)));
        const yMax = Math.ceil(extent / 5) * 5;

        recoveryChart = new Chart(canvas, {
            type: 'line',
            data: {
                labels: allDays.map(trendDayLabel),
                datasets: series.map(s => ({
                    label: tr(s.label),
                    data: s.smooth,
                    borderColor: s.color,
                    backgroundColor: s.color,
                    borderWidth: 2,
                    pointRadius: 0,
                    pointHoverRadius: 4,
                    pointHitRadius: 10,
                    tension: 0.35,
                    spanGaps: true,
                    fill: false,
                })),
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: { duration: 600, easing: 'easeOutQuart' },
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { display: false },
                    tooltip: bodyTrendTooltip(c, {
                        // Real values in the tooltip; the % is only for drawing
                        label: (ctx) => {
                            const s = series[ctx.datasetIndex];
                            const v = s.raw[ctx.dataIndex];
                            if (v == null) return null;
                            return `${tr(s.label)}: ${Math.round(v)}${s.unit ? ` ${s.unit}` : ''}`;
                        },
                    }),
                },
                scales: {
                    x: {
                        ticks: { font: { family: c.fonts.heading, size: 13 }, color: c.muted, maxTicksLimit: 5, maxRotation: 0 },
                        grid: { display: false },
                    },
                    y: {
                        min: -yMax,
                        max: yMax,
                        ticks: {
                            font: { family: c.fonts.heading, size: 13 },
                            color: c.muted,
                            stepSize: yMax,
                            callback: (v) => (v === 0 ? tr('normal') : v > 0 ? tr('better') : tr('worse')),
                        },
                        // Only the "normal" line gets a rule, drawn stronger
                        grid: {
                            color: (ctx) => (ctx.tick && ctx.tick.value === 0 ? c.muted : 'transparent'),
                            lineWidth: 1,
                        },
                    },
                },
            },
        });
    }

    function renderFitnessRows(trends) {
        const host = document.getElementById('pacey-fitness-rows');
        if (!host) return;
        fitnessCharts.forEach(ch => ch.destroy());
        fitnessCharts = [];
        const c = bodyTrendChartStyle(host);
        const rows = FITNESS_SERIES
            .map(s => ({ ...s, pairs: (trends[s.key] || []).filter(p => Number.isFinite(p[1]) && p[1] > 0) }))
            .filter(s => s.pairs.length >= 2);

        const fmt = (v, d) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
        host.innerHTML = rows.map(s => {
            const first = s.pairs[0][1];
            const latest = s.pairs[s.pairs.length - 1][1];
            const delta = latest - first;
            const step = s.decimals ? 0.1 : 1;
            const trend = Math.abs(delta) < step ? tr('steady')
                : tr('{change} in 60 days', { change: `${delta > 0 ? '▲' : '▼'} ${fmt(Math.abs(delta), s.decimals)}` });
            const cls = Math.abs(delta) < step ? '' : delta > 0 ? ' is-up' : ' is-down';
            return `
                <div class="pacey-fitness-row">
                    <div class="pacey-fitness-head">
                        <span class="pacey-fitness-label">${tr(s.label)}</span>
                        <span class="pacey-fitness-value">${fmt(latest, s.decimals)}</span>
                        <span class="pacey-fitness-delta${cls}">${trend}</span>
                    </div>
                    <div class="pacey-fitness-chart"><canvas id="pacey-fitness-${s.key}"></canvas></div>
                </div>`;
        }).join('');

        // Plain-language read of the 60-day direction, same idea as the
        // Recovery note: computed here from the numbers, not written by the AI.
        const note = document.getElementById('pacey-fitness-note');
        if (note) {
            const dirs = rows.map(s => {
                const d = s.pairs[s.pairs.length - 1][1] - s.pairs[0][1];
                return Math.abs(d) < (s.decimals ? 0.5 : 50) ? 0 : Math.sign(d);
            });
            const up = dirs.filter(d => d > 0).length;
            const down = dirs.filter(d => d < 0).length;
            let text = '';
            if (rows.length && up === rows.length) text = tr('Both climbing over 60 days. Your aerobic base is building.');
            else if (rows.length === 1 && up) text = tr('Climbing over 60 days. Your aerobic base is building.');
            else if (down && !up) text = tr('Drifting down over 60 days. Worth checking recovery and easy volume.');
            else if (up && down) text = tr('Mixed over 60 days: one is climbing while the other slips.');
            else text = tr('Holding steady over 60 days. Fitness is being maintained.');
            note.textContent = text;
        }

        rows.forEach(s => {
            const canvas = document.getElementById(`pacey-fitness-${s.key}`);
            if (!canvas) return;
            const color = c.style.getPropertyValue(s.token).trim() || s.fallback;
            const values = s.pairs.map(p => p[1]);
            const lo = Math.min(...values);
            const hi = Math.max(...values);
            const pad = Math.max((hi - lo) * 0.25, s.decimals ? 0.5 : 20);
            fitnessCharts.push(new Chart(canvas, {
                type: 'line',
                data: {
                    labels: s.pairs.map(p => trendDayLabel(p[0])),
                    datasets: [{
                        data: values,
                        borderColor: color,
                        backgroundColor: color,
                        borderWidth: 2,
                        // VO2 max changes in steps, so draw it as steps
                        stepped: s.key === 'vo2max' ? 'before' : false,
                        tension: s.key === 'vo2max' ? 0 : 0.3,
                        pointRadius: (ctx) => (ctx.dataIndex === values.length - 1 ? 3.5 : 0),
                        pointHoverRadius: 4,
                        pointHitRadius: 10,
                        fill: false,
                    }],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: { duration: 600, easing: 'easeOutQuart' },
                    interaction: { mode: 'index', intersect: false },
                    plugins: {
                        legend: { display: false },
                        tooltip: bodyTrendTooltip(c, {
                            label: (ctx) => `${tr(s.label)}: ${fmt(ctx.parsed.y, s.decimals)}`,
                        }),
                    },
                    scales: {
                        x: { display: false },
                        y: {
                            // Round the ends so the edge ticks read as clean
                            // numbers (50, not 48.8) rather than padded extremes
                            min: Math.floor((lo - pad) / (s.decimals ? 1 : 100)) * (s.decimals ? 1 : 100),
                            max: Math.ceil((hi + pad) / (s.decimals ? 1 : 100)) * (s.decimals ? 1 : 100),
                            ticks: {
                                font: { family: c.fonts.heading, size: 13 },
                                color: c.muted,
                                maxTicksLimit: 3,
                                callback: (v) => fmt(v, 0),
                            },
                            grid: { color: c.grid },
                            border: { display: false },
                        },
                    },
                },
            }));
        });
    }

    // =========================================================================
    // Radar chart — non-AI, uses /race-goal/radar (calculated from metrics)
    // =========================================================================

    // Radar presentation is shared with the landing's sample preview via
    // pacey-radar.js — dimension names, label splitting and the point
    // palette all come from the helper so the surfaces cannot drift.
    const RADAR_DIMENSIONS = window.PaceyRadar.DIMENSIONS;
    const RADAR_COLORS = window.PaceyRadar.dimensionColors();
    const RADAR_KEYS = [
        'lactate_threshold', 'aerobic_endurance', 'running_economy',
        'strength_durability', 'vo2max_speed', 'fatigue_resistance'
    ];

    // Scroll to the pillar card matching a radar dimension. The chart decides
    // the scope: the review modal's cards live in its own grid, while on the
    // pages they live in the visible page's pillars container — the container
    // qualifier matters there because the overview's summary cards share
    // data-pillar-index. Same scroll-and-highlight either way.
    function scrollToPillarCard(chart, idx) {
        const modal = chart.canvas.closest('#pacey-readiness-review-modal');
        if (window.__demoMode && chart.canvas.closest('#pacey-page-overview')) {
            goToPage('readiness', () => {
                const card = document.querySelector(`#pacey-page-readiness [data-pillar-index="${idx}"]`);
                if (card) highlightPillarCard(card);
            });
            return;
        }
        const scope = modal || document.querySelector('.pacey-page:not([hidden])');
        if (!scope) return;
        const selector = modal
            ? `.pacey-pillar-card[data-pillar-index="${idx}"]`
            : `.pacey-pillars-content .pacey-pillar-card[data-pillar-index="${idx}"]`;
        const pillar = scope.querySelector(selector);
        if (pillar) highlightPillarCard(pillar);
    }

    function highlightPillarCard(pillar) {
        pillar.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        pillar.classList.add('pacey-pillar-highlight');
        setTimeout(() => pillar.classList.remove('pacey-pillar-highlight'), 2000);
    }

    // Directly show the HTML tooltip at a given canvas-relative position.
    // Used by the label-click handler since chart.tooltip.setActiveElements()
    // doesn't reliably trigger the external tooltip handler when enabled:false.
    // dimIndex is the radar dimension index to show in the tooltip.
    function showRadarHtmlTooltip(chart, canvasX, canvasY, dimIndex) {
        let tooltipEl = document.getElementById('pacey-radar-tooltip');
        if (!tooltipEl) {
            tooltipEl = document.createElement('div');
            tooltipEl.id = 'pacey-radar-tooltip';
            tooltipEl.className = 'pacey-radar-tooltip';
            document.body.appendChild(tooltipEl);
        }

        const dimName = tr(RADAR_DIMENSIONS[dimIndex] || 'Unknown');
        // Read the score from the chart's own dataset, not the global —
        // radarValues10 holds the live analysis, which is stale or empty
        // when this tooltip is opened from the readiness-review modal.
        const chartScore = chart.data && chart.data.datasets[0]
            ? chart.data.datasets[0].data[dimIndex] : undefined;
        const score = chartScore !== undefined ? chartScore : '--';

        tooltipEl.innerHTML = `
            <a class="pacey-radar-tooltip-link" href="#" data-pillar-index="${dimIndex}">
                ${escapeHtml(dimName)}${window.__demoMode && chart.canvas.closest('#pacey-page-overview') ? ` · ${tr('View details')}` : ''}
            </a>
            <span class="pacey-radar-tooltip-score">${escapeHtml(score)}/10</span>
        `;

        // Wire up the link click — same as in the external handler
        const link = tooltipEl.querySelector('.pacey-radar-tooltip-link');
        if (link) {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                scrollToPillarCard(chart, parseInt(link.getAttribute('data-pillar-index')));
                tooltipEl.style.opacity = 0;
            });
        }

        // Position relative to the canvas on the page
        const canvasRect = chart.canvas.getBoundingClientRect();
        const tooltipWidth = tooltipEl.offsetWidth;
        const tooltipHeight = tooltipEl.offsetHeight;

        let left = canvasRect.left + window.scrollX + canvasX - tooltipWidth / 2;
        let top = canvasRect.top + window.scrollY + canvasY - tooltipHeight - 10;

        if (left < 8) left = 8;
        if (left + tooltipWidth > window.innerWidth - 8) {
            left = window.innerWidth - tooltipWidth - 8;
        }
        if (top < window.scrollY + 8) {
            top = canvasRect.top + window.scrollY + canvasY + 10;
        }

        tooltipEl.style.left = `${left}px`;
        tooltipEl.style.top = `${top}px`;
        tooltipEl.style.opacity = 1;
    }

    // External HTML tooltip for the radar chart — renders a real DOM element
    // instead of drawing on the canvas, so we can include a clickable link
    // that jumps to the corresponding pillar in the readiness section.
    // The tooltip shows the dimension name as a link and the score below it.
    // Flag: when true, the tooltip is "pinned" by the user's mouse hovering
    // over it — prevents the external handler from hiding it when the mouse
    // leaves the radar dot. Cleared when the mouse leaves the tooltip element.
    let radarTooltipPinned = false;

    function radarExternalTooltipHandler(context) {
        const { chart, tooltip } = context;
        // Tooltip element — shared across all radar canvases, created once
        let tooltipEl = document.getElementById('pacey-radar-tooltip');

        // Create the tooltip container on first use
        if (!tooltipEl) {
            tooltipEl = document.createElement('div');
            tooltipEl.id = 'pacey-radar-tooltip';
            tooltipEl.className = 'pacey-radar-tooltip';
            document.body.appendChild(tooltipEl);

            // Pin the tooltip when the mouse enters it — this prevents
            // the external handler from hiding it when the mouse leaves
            // the radar dot, giving the user time to click the link inside
            tooltipEl.addEventListener('mouseenter', () => {
                radarTooltipPinned = true;
            });
            tooltipEl.addEventListener('mouseleave', () => {
                radarTooltipPinned = false;
                tooltipEl.style.opacity = 0;
            });
        }

        // Hide if no tooltip data or opacity is 0 — but not if the user
        // is hovering over the tooltip itself (pinned state)
        if (tooltip.opacity === 0) {
            if (!radarTooltipPinned) {
                tooltipEl.style.opacity = 0;
            }
            return;
        }

        // Build the tooltip content from the active tooltip data points
        if (tooltip.body) {
            const dp = tooltip.dataPoints[0];
            const dimIndex = dp.dataIndex;
            const dimName = tr(RADAR_DIMENSIONS[dimIndex] || dp.label || 'Unknown');
            const score = dp.raw;

            tooltipEl.innerHTML = `
                <a class="pacey-radar-tooltip-link" href="#readiness" data-pillar-index="${dimIndex}">
                    ${escapeHtml(dimName)}${window.__demoMode && chart.canvas.closest('#pacey-page-overview') ? ` · ${tr('View details')}` : ''}
                </a>
                <span class="pacey-radar-tooltip-score">${escapeHtml(score)}/10</span>
            `;

            // Wire up the link click — scroll to the corresponding pillar card.
            // Uses data-pillar-index attribute to find the right card; the
            // chart's location decides the scope (page or review modal).
            const link = tooltipEl.querySelector('.pacey-radar-tooltip-link');
            if (link) {
                link.addEventListener('click', (e) => {
                    e.preventDefault();
                    scrollToPillarCard(chart, parseInt(link.getAttribute('data-pillar-index')));
                    // Hide the tooltip after clicking the link
                    tooltipEl.style.opacity = 0;
                });
            }
        }

        // Position the tooltip relative to the canvas — account for the
        // canvas's position on the page plus Chart.js's internal offset
        const canvasRect = chart.canvas.getBoundingClientRect();
        const tooltipWidth = tooltipEl.offsetWidth;
        const tooltipHeight = tooltipEl.offsetHeight;

        // Center horizontally on the tooltip position, place above the point
        let left = canvasRect.left + window.scrollX + tooltip.caretX - tooltipWidth / 2;
        let top = canvasRect.top + window.scrollY + tooltip.caretY - tooltipHeight - 10;

        // Clamp within viewport — don't let it overflow off-screen
        if (left < 8) left = 8;
        if (left + tooltipWidth > window.innerWidth - 8) {
            left = window.innerWidth - tooltipWidth - 8;
        }
        // If it would go above the viewport, flip it below the point
        if (top < window.scrollY + 8) {
            top = canvasRect.top + window.scrollY + tooltip.caretY + 10;
        }

        tooltipEl.style.left = `${left}px`;
        tooltipEl.style.top = `${top}px`;
        tooltipEl.style.opacity = 1;
    }

    // Radar canvases that are actually laid out. A canvas inside a hidden page
    // measures 0x0, and a chart drawn at that size produces NaN coordinates —
    // rough.js then throws on every frame trying to parse the path.
    function radarCanvasesToRender() {
        return Array.from(document.querySelectorAll('.pacey-radar-chart'))
            .filter(canvas => canvas.clientWidth > 0);
    }

    // Normalize a dimension name for fuzzy matching:
    // lowercase, remove special chars (subscripts, slashes, spaces, hyphens)
    function normalizeRadarName(s) {
        return s.toLowerCase().replace(/[₂₃₁₀]/g, m => ({'₂':'2','₃':'3','₁':'1','₀':'0'}[m])).replace(/[^a-z0-9]/g, '');
    }

    // Build values in RADAR_DIMENSIONS order, using normalized lookup so
    // "VO₂max / Speed" matches "VO2max / Speed" etc. Scores are integers 0–10
    // (the AI prompt disallows decimals) — round to whole numbers so no
    // fractional scores ever render on the chart. Shared by the page radars and
    // the readiness-review modal so both plot the same data.
    function radarValuesFromData(aiData) {
        // AI radar returns dimensions as [{name, score, note}] with 0-10 scores
        // and may use slightly different names (e.g. "VO2max" vs "VO₂max"), so
        // the lookup is normalized rather than exact.
        const dims = aiData.dimensions || [];
        // Build a normalized score map so "VO₂max / Speed" matches "VO2max / Speed" etc.
        const scoreMap = {};
        dims.forEach(d => {
            scoreMap[normalizeRadarName(d.name)] = d.score;
        });
        return RADAR_DIMENSIONS.map(name => {
            const score = scoreMap[normalizeRadarName(name)];
            return score !== undefined ? Math.round(score) : 0;
        });
    }

    function renderRadarChart(aiData) {        // Store last radar data so charts can be re-rendered on theme change
        lastRadarData = aiData;
        // Map the AI dimension names to the chart's expected order (see
        // radarValuesFromData).
        const values10 = radarValuesFromData(aiData);
        // Stand-in scores must never reach the tooltip, or it would report a
        // made-up number as the runner's reading.
        if (!radarLoading) radarValues10 = values10;
        radarLabels = RADAR_DIMENSIONS;

        // Destroy any existing chart instances before re-creating
        radarCharts.forEach(c => c.destroy());
        radarCharts = [];

        // Create a Chart instance for each radar canvas (overview + readiness).
        // Only canvases that have been laid out get one: the readiness radar
        // sits inside a display:none page at load, so its canvas measures 0x0,
        // and drawing a chart at zero size yields NaN coordinates. Canvas
        // silently ignored those; rough.js does not — it throws on every frame,
        // which is how this surfaced. navigateTo() calls back in once a page is
        // shown, so the hidden radar still gets its chart on first visit.
        radarCanvasesToRender().forEach(canvas => {
            radarCharts.push(buildRadarChart(canvas, values10));
        });
    }

    // Build one radar chart on a laid-out canvas. Extracted from renderRadarChart
    // so the readiness-review modal can draw its own radar without joining
    // radarCharts — a chart on that page list would be torn down by any
    // re-render of the pages, which the modal is not part of.
    function buildRadarChart(canvas, values10) {
        // Reset the loaded class so the canvas starts at opacity 0,
        // then add it after the chart is created to trigger the fade-in
        canvas.classList.remove('pacey-radar-loaded');
        // Shared radar presentation comes from pacey-radar.js (labels,
        // palette, config). The app keeps its interactive callbacks —
        // label-click tooltip and the external HTML tooltip — and the
        // desaturated loading stand-in style app-side.
        const cssNavy = getComputedStyle(canvas).getPropertyValue('--pacey-navy').trim() || '#1d3557';
        const chartFonts = pinboardChartFonts(canvas);

        // Reduced motion drops the grow-out entrance — the radar lands
        // already drawn, same as every other animated surface.
        const reduceMotion = window.matchMedia
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const chart = window.PaceyRadar.create(canvas, {
            labels: RADAR_DIMENSIONS.map(name => tr(name)),
            values: values10,
            animate: !reduceMotion,
            headingFont: chartFonts.heading,
            labelColor: cssNavy,
            loading: radarLoading,
            loadingFill: RADAR_LOADING_FILL,
            loadingLine: RADAR_LOADING_LINE,
            loadingPoint: RADAR_LOADING_POINT,
            pointColors: RADAR_COLORS,
            // External HTML tooltip so the score can link to the matching
            // insight pillar — the built-in canvas tooltip can't render
            // interactive HTML.
            externalTooltip: radarExternalTooltipHandler,
            // Click handler: clicking a point label area shows the tooltip.
            // Since the external HTML tooltip is used (enabled: false),
            // chart.tooltip.setActiveElements() doesn't trigger the
            // external handler reliably. Instead, we directly show the
            // HTML tooltip at the label's position.
            onClick: (e, elements, chart) => {
                // If a point (dot) was clicked, the external tooltip
                // handler fires via normal interaction — don't interfere.
                if (elements.length > 0) return;
                const dims = RADAR_DIMENSIONS;
                const scales = chart.scales.r;
                const pos = Chart.helpers.getRelativePosition(e, chart);
                // Check each label position — approximate by angle
                const centerX = scales.xCenter;
                const centerY = scales.yCenter;
                const radius = scales.drawingArea;
                const angleStep = (2 * Math.PI) / dims.length;
                for (let i = 0; i < dims.length; i++) {
                    const angle = -Math.PI / 2 + i * angleStep;
                    // Label position is just outside the chart at the same angle
                    // — slightly further out since two-line labels are taller
                    const labelX = centerX + Math.cos(angle) * (radius + 20);
                    const labelY = centerY + Math.sin(angle) * (radius + 20);
                    const dist = Math.hypot(pos.x - labelX, pos.y - labelY);
                    if (dist < 40) {
                        // Directly show the HTML tooltip at the label position
                        showRadarHtmlTooltip(chart, labelX, labelY, i);
                        return;
                    }
                }
            },
        });

        // Trigger the canvas fade-in after Chart.js has rendered.
        // requestAnimationFrame ensures the initial paint at opacity 0
        // happens before we add the loaded class, so the transition fires.
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                canvas.classList.add('pacey-radar-loaded');
            });
        });
        return chart;
    }

    // =========================================================================
    // Stale-while-revalidate cache for metrics + weekly mileage
    // Renders cached data instantly on page load, then fetches fresh data
    // from the API in the background and re-renders if it changed. Cache
    // is scoped by session token so different users never cross-pollute.
    // =========================================================================

    const METRICS_CACHE_KEY = 'pacey_metrics_cache_v3';
    const MILEAGE_CACHE_KEY = 'pacey_mileage_cache_v3';
    // 1-hour TTL — Garmin data changes on watch sync, not in real time, so
    // an hour of reuse is safe. After TTL, the cache is still shown (stale)
    // while a fresh fetch is triggered (revalidate).
    const SWR_TTL_MS = 60 * 60 * 1000; // 1 hour

    // Read a stale-while-revalidate cache entry. Returns { data, isStale }
    // — data is the cached payload (or null), isStale is true if the TTL
    // has elapsed (caller should fetch fresh data in the background).
    function readSWRCache(key) {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return { data: null, isStale: true };
            const entry = JSON.parse(raw);
            // Invalidate cache if the session token changed
            const scopeKey = sessionToken || 'demo';
            if (entry.scope !== scopeKey) return { data: null, isStale: true };
            const isStale = Date.now() - entry.timestamp > SWR_TTL_MS;
            return { data: entry.data, isStale };
        } catch (e) {
            return { data: null, isStale: true };
        }
    }

    // Write a stale-while-revalidate cache entry, scoped by session token.
    // A single slot serves whichever account is active, so an ephemeral demo
    // must not overwrite it.
    function writeSWRCache(key, data) {
        if (demoEphemeral) return;
        try {
            localStorage.setItem(key, JSON.stringify({
                scope: sessionToken || 'demo',
                timestamp: Date.now(),
                data: data,
            }));
        } catch (e) {
            // localStorage full or unavailable — silently skip
        }
    }

    // Clear all SWR caches (called on logout)
    function clearSWRCaches() {
        if (demoEphemeral) return;
        localStorage.removeItem(METRICS_CACHE_KEY);
        localStorage.removeItem(MILEAGE_CACHE_KEY);
    }

    // =========================================================================
    // 6-Pillar AI Summary — uses /race-goal/ai-radar with localStorage cache
    // Cache keyed by session token + race goal hash, 24-hour TTL
    // =========================================================================

    const AI_CACHE_KEY = 'pacey_ai_radar_cache_v3';
    const AI_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

    // Build a deterministic cache key from the session token and race goal
    function getAICacheKey() {
        const goalFingerprint = raceGoal ? `${raceGoal.purpose || ''}|${raceGoal.distance || ''}|${raceGoal.time_target || ''}|${raceGoal.race_date || ''}` : 'no-goal';
        return `${sessionToken || 'demo'}::${goalFingerprint}`;
    }

    // Try to read cached AI radar data from localStorage; returns null if expired or missing
    function readAICache() {
        try {
            const raw = localStorage.getItem(AI_CACHE_KEY);
            if (!raw) return null;
            const entry = JSON.parse(raw);
            // Check that the cache matches the current session + goal
            if (entry.key !== getAICacheKey()) return null;
            // Check TTL expiry
            if (Date.now() - entry.timestamp > AI_CACHE_TTL_MS) return null;
            return entry.data;
        } catch (e) {
            return null;
        }
    }

    // Write AI radar data to localStorage cache
    function writeAICache(data) {
        if (demoEphemeral) return; // Ephemeral demo never stores insights.
        try {
            localStorage.setItem(AI_CACHE_KEY, JSON.stringify({
                key: getAICacheKey(),
                timestamp: Date.now(),
                data: data,
            }));
        } catch (e) {
            // localStorage full or unavailable — silently skip caching
        }
    }

    // The AI cache entry's own timestamp (ms). Fallback for the readiness
    // "last updated" line when the cached payload predates generated_at being
    // surfaced from the server.
    function readAICacheTimestamp() {
        try {
            const raw = localStorage.getItem(AI_CACHE_KEY);
            if (!raw) return null;
            const entry = JSON.parse(raw);
            if (entry.key !== getAICacheKey()) return null;
            return entry.timestamp || null;
        } catch (e) {
            return null;
        }
    }

    // Clear the AI cache (called when user clicks "Regenerate Insights")
    function clearAICache() {
        if (demoEphemeral) return; // Not the demo's cache to evict.
        localStorage.removeItem(AI_CACHE_KEY);
    }

    // Format the readiness "last updated" line from the AI cache's
    // generated_at timestamp. Mirrors the "Last Garmin sync" wording so the two
    // read consistently. Hidden when the timestamp is missing (e.g. an old
    // cached payload written before generated_at was surfaced).
    function renderReadinessUpdated(iso) {
        if (!readinessUpdatedEl) return;
        const d = iso ? serverTime(iso) : null;
        if (!d || isNaN(d.getTime())) { readinessUpdatedEl.hidden = true; return; }
        const today = demoClockNow();
        today.setHours(0, 0, 0, 0);
        const that = new Date(d);
        that.setHours(0, 0, 0, 0);
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        const isToday = that.getTime() === today.getTime();
        const isYesterday = that.getTime() === yesterday.getTime();
        const timeStr = d.toLocaleTimeString(siteLang.locale, { hour: 'numeric', minute: '2-digit' });
        const dateStr = isToday ? tr('today')
            : isYesterday ? tr('yesterday')
            : d.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
        readinessUpdatedEl.textContent = tr('Last updated: {day}, {time}', { day: dateStr, time: timeStr });
        readinessUpdatedEl.hidden = false;
    }

    // Paint a stored insights payload — radar, pillars and The Big Picture.
    function renderAISummary(cached) {
        showRadarSkeleton(false);
        renderRadarChart(cached);
        renderPillars(cached, normalizeOverallInsight(cached.overall, cached));
        renderReadinessUpdated(cached.generated_at || readAICacheTimestamp());
        // Use the AI-provided overall insight if present; fall back to
        // deriveOverallInsight for cached responses from before the
        // overall field was added to the API response, or when the
        // cached overall object is missing topStrength/topGap.
        renderOverallInsight(normalizeOverallInsight(cached.overall, cached));
        // Hide the regenerate button in demo mode — there's no real AI
        // call to refresh, so the action is meaningless for demo users.
        refreshAnalysisBtn.hidden = window.__demoMode;
    }

    // A failed load offers its own way back. A rate limit does not: trying
    // again cannot help, and the server's message already says when it can.
    function showLoadError(el, message, retry, limited) {
        el.textContent = limited ? coach(limited) : message;
        el.hidden = false;
        if (limited || !retry) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pacey-btn pacey-btn-secondary pacey-btn-inline pacey-load-retry';
        button.textContent = tr('Try again');
        button.addEventListener('click', retry, { once: true });
        el.appendChild(button);
    }

    // The stand-in scores drawn while loading must never be left on screen as if
    // they were a reading, so a failed load takes the chart down.
    function setReadinessFailed(failed) {
        if (failed) {
            radarCharts.forEach(c => c.destroy());
            radarCharts = [];
        }
        $$('.pacey-readiness-card .pacey-radar-wrap').forEach(el => { el.hidden = failed; });
        const bigPicture = $('#pacey-big-picture-section');
        if (bigPicture) bigPicture.hidden = failed;
    }

    // One note above every page when Garmin data did not load, with the way out.
    function showDataLoadNote(message, label, action) {
        const el = $('#pacey-load-note');
        if (!el) return;
        el.textContent = message;
        el.hidden = !message;
        if (!message) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pacey-btn pacey-btn-secondary pacey-btn-inline pacey-load-retry';
        button.textContent = label;
        button.addEventListener('click', () => action());
        el.appendChild(button);
    }

    // A truncated reply (one pillar) must not replace or be stored over a whole one.
    function isCompleteReadiness(data) {
        return ((data && data.dimensions) || []).filter(d => d && d.summary).length >= 6;
    }

    // Every coach sentence the readiness cards show, for coachReady().
    function readinessTexts(data) {
        const overall = normalizeOverallInsight(data && data.overall, data || {});
        const firstSentence = String(overall.topGap.note).match(/^\s*(.+?[.!?])(?:\s|$)/);
        return [overall.verdict, overall.summary, overall.topStrength.label, overall.topStrength.note,
            overall.topGap.label, overall.topGap.note, firstSentence && firstSentence[1], overall.focus,
            ...((data && data.dimensions) || []).flatMap(d => [d.summary, d.strengths, d.gaps]),
        ].filter(Boolean);
    }

    let readinessLoading = false;   // a visible load is under way
    let readinessCheck = 0;         // bumped to drop an older background check

    // Bring readiness up to date behind what is already on screen. The server
    // hands back its saved copy when there is no newer run, and writes a new one
    // only when there is, so this rarely costs anything. A failure is silent: the
    // runner keeps what they were reading.
    async function checkReadiness() {
        if (window.__demoMode || readinessLoading || isNoGoalMode()) return;
        if (postRaceState(raceGoal, fullActivitiesLoaded).isPostRace) return;
        const check = ++readinessCheck;
        // The account and goal this answer will belong to.
        const owner = getAICacheKey();
        try {
            const resp = await apiCall('GET', 'ai-radar');
            const data = await resp.json();
            if (siteLang.isZh && resp.ok) await coachReady(readinessTexts(data));
            if (check !== readinessCheck || owner !== getAICacheKey()) return;
            if (!resp.ok || !isCompleteReadiness(data)) return;
            const shown = readAICache();
            if (shown && shown.generated_at === data.generated_at) return;
            writeAICache(data);
            renderAISummary(data);
        } catch (err) {
            console.warn('Readiness check failed:', err);
        }
    }

    // `syncGarmin` fetches the runner's latest Garmin data first, so a Refresh
    // covers a run that landed after the page was opened.
    async function loadAISummary(forceRefresh = false, syncGarmin = false) {
        // Post-race the six-area analysis has nothing left to measure: it scores
        // fitness toward a race that has already happened. The recap takes its
        // place and the AI call is skipped entirely. This is the single place the
        // decision is made, so pressing Refresh cannot resurrect the analysis —
        // and it runs before any cache read, so a cached pre-race payload cannot
        // repaint the radar either.
        // No-goal mode: no race means nothing to analyse — the radar, pillars
        // and verdict all stay down, and no AI request is made at all.
        if (isNoGoalMode()) {
            applyGoalModeChrome();
            return;
        }
        setReadinessFailed(false);
        summaryErrors.forEach(el => el.hidden = true);
        const postRace = postRaceState(raceGoal, fullActivitiesLoaded);
        applyRaceRecapMode(postRace, raceGoal);
        if (postRace.isPostRace) {
            showRadarSkeleton(false);
            pillarsContents.forEach(el => el.hidden = true);
            loadRaceRecapProse(postRace, raceGoal);
            return;
        }

        // Kept so a Refresh the server declines can put it back.
        const previous = forceRefresh ? readAICache() : null;
        if (forceRefresh) clearAICache();

        // Check cache first — if valid, render immediately without API call
        const cached = !forceRefresh ? readAICache() : null;
        if (cached) {
            try {
                renderAISummary(cached);
                checkReadiness();
                return;
            } catch (err) {
                console.error('Failed to render cached insights:', err);
                clearAICache();
            }
        }

        // No valid cache — show radar + pillars skeletons and fetch from API
        showRadarSkeleton(true);
        showPillarsSkeleton();
        showOverallInsightSkeleton(true);
        refreshAnalysisBtn.hidden = true;
        readinessLoading = true;
        readinessCheck++;

        try {
            if (syncGarmin) await refreshGarminData();
            // Pass force=1 when forceRefresh is true so the server skips its
            // persistent email-keyed cache and regenerates from scratch.
            const url = forceRefresh ? 'ai-radar?force=1' : 'ai-radar';
            const resp = await apiCall('GET', url);
            const data = await resp.json();
            if (!resp.ok) {
                showRadarSkeleton(false);
                // Show the coach-language fallback, not the raw server error
                // (which can contain implementation details like API keys).
                console.warn('Insights request failed:', data.error || resp.status);
                const limited = limitMessage(resp, data);
                const keep = limited ? previous : null;
                if (keep) {
                    writeAICache(keep);
                    renderAISummary(keep);
                } else {
                    if (overallInsightSkeleton) overallInsightSkeleton.hidden = true;
                    setReadinessFailed(true);
                }
                summaryErrors.forEach(el => showLoadError(el, tr('Failed to load insights.'),
                    () => loadAISummary(forceRefresh, syncGarmin), limited));
                pillarsContents.forEach(el => el.hidden = !keep);
                refreshAnalysisBtn.hidden = window.__demoMode;
                return;
            }
            if (siteLang.isZh) await coachReady(readinessTexts(data));
            // Cache complete responses only — a truncated payload (one
            // pillar) would otherwise stick in localStorage for 24 hours.
            if (isCompleteReadiness(data)) writeAICache(data);
            // Render both the radar chart and the insight text from the same AI data
            showRadarSkeleton(false);
            renderRadarChart(data);
            renderPillars(data, normalizeOverallInsight(data.overall, data));
            renderReadinessUpdated(data.generated_at);
            // Use the AI-provided overall insight; fall back to client-side
            // derivation if the API response doesn't include it or is incomplete.
            renderOverallInsight(normalizeOverallInsight(data.overall, data));
        } catch (err) {
            showRadarSkeleton(false);
            if (overallInsightSkeleton) overallInsightSkeleton.hidden = true;
            setReadinessFailed(true);
            summaryErrors.forEach(el => showLoadError(el, tr('Network error. Check your connection.'),
                () => loadAISummary(forceRefresh, syncGarmin)));
            pillarsContents.forEach(el => el.hidden = true);
            refreshAnalysisBtn.hidden = window.__demoMode;
        } finally {
            readinessLoading = false;
        }
    }

    // Show/hide all radar skeleton overlays (overview + readiness page).
    // When hiding, fades the skeleton out via CSS opacity transition before
    // setting hidden=true — this creates a smooth crossfade with the chart
    // canvas which fades in simultaneously.
    // When showing, destroys any existing radar chart instances so the old
    // chart numbers and labels don't overlap with the skeleton overlay.
    function showRadarSkeleton(show) {
        // Toggle the skeleton overlays FIRST so a failure in the chart
        // teardown below can never leave the radar area blank.
        document.querySelectorAll('.pacey-radar-skeleton').forEach(el => {
            // A previous hide may never have completed its transition — the
            // skeleton sat inside a display:none page (e.g. the readiness
            // page during the initial overview load), so transitionend never
            // fired and its listener + fade-out class are still attached.
            // Remove that stale handler now, or it would fire at the end of
            // this show's fade-in and re-hide the skeleton.
            if (el._paceyFadeHandler) {
                el.removeEventListener('transitionend', el._paceyFadeHandler);
                el._paceyFadeHandler = null;
            }
            if (show) {
                el.classList.remove('pacey-fade-out');
                el.hidden = false;
            } else {
                el.classList.add('pacey-fade-out');
                const onFadeEnd = () => {
                    el.hidden = true;
                    el.classList.remove('pacey-fade-out');
                    el.removeEventListener('transitionend', onFadeEnd);
                    el._paceyFadeHandler = null;
                    clearTimeout(fadeTimer);
                };
                el._paceyFadeHandler = onFadeEnd;
                // Fallback: transitionend may never fire inside a hidden
                // container — force-hide after the fade window either way,
                // so no stale fade-out state survives for the next show.
                const fadeTimer = setTimeout(onFadeEnd, 500);
                el.addEventListener('transitionend', onFadeEnd);
            }
        });
        if (show) {
            // Best-effort teardown — the label is already visible, so a
            // failure here cannot leave a blank radar area.
            try {
                radarCharts.forEach(c => c.destroy());
                radarCharts = [];
                // Reset the canvas opacity so it can fade in again when the
                // placeholder chart is created
                document.querySelectorAll('.pacey-radar-chart').forEach(canvas => {
                    canvas.classList.remove('pacey-radar-loaded');
                });
                startRadarLoading();
            } catch (err) {
                console.error('Radar teardown error during refresh:', err);
                radarCharts = [];
            }
        } else {
            stopRadarLoading();
        }
    }

    // Radar loading placeholder. Rather than a separate SVG skeleton, the real
    // radar is rendered early with stand-in scores and handed new ones on a
    // timer. Chart.js tweens between data sets, so the polygon warps using the
    // library's own animation — no per-frame loop — and it is drawn by the same
    // rough.js pass as the finished chart, so placeholder and result are the
    // same object rather than two things that have to look alike.
    //
    // Two things keep it honest: the styling runs desaturated while loading,
    // and the "Analysing your readiness…" label stays up. A glance should never
    // mistake a placeholder polygon for a real reading.
    let radarLoading = false;
    let radarLoadingTimer = null;
    // Longer than the chart's 1.2s tween so each shape settles before the next,
    // and so rough.js isn't recomputing hatch geometry every frame for the whole
    // wait — it only runs while a tween is in flight.
    const RADAR_LOADING_STEP_MS = 1500;
    const RADAR_LOADING_LINE = 'rgba(122, 134, 142, 0.5)';
    const RADAR_LOADING_FILL = 'rgba(122, 134, 142, 0.07)';
    const RADAR_LOADING_POINT = 'rgba(122, 134, 142, 0.55)';

    // Plausible scores. Never an empty or a perfect radar — either would read
    // as a real result rather than a placeholder.
    function radarLoadingScores() {
        return RADAR_DIMENSIONS.map(() => 3 + Math.floor(Math.random() * 7));
    }

    function radarLoadingData() {
        const scores = radarLoadingScores();
        return { dimensions: RADAR_DIMENSIONS.map((name, i) => ({ name, score: scores[i] })) };
    }

    function startRadarLoading() {
        stopRadarLoading();
        radarLoading = true;
        // Blur the WHOLE radar (plot, grid and its axis labels) while the
        // placeholder is up, so the "Analysing your readiness…" label reads
        // clearly on top of it.
        document.querySelectorAll('.pacey-radar-chart').forEach(c => c.classList.add('pacey-radar-loading'));
        renderRadarChart(radarLoadingData());
        radarLoadingTimer = setInterval(() => {
            if (!radarCharts.length) return;
            const values = radarLoadingScores();
            radarCharts.forEach(c => {
                c.data.datasets[0].data = values;
                c.update();
            });
        }, RADAR_LOADING_STEP_MS);
    }

    function stopRadarLoading() {
        radarLoading = false;
        if (radarLoadingTimer) { clearInterval(radarLoadingTimer); radarLoadingTimer = null; }
        // Lift the blur so the real radar snaps back to sharp
        document.querySelectorAll('.pacey-radar-chart').forEach(c => c.classList.remove('pacey-radar-loading'));
    }

    // Simulated fetch duration for demo mode — charts show a loading state
    // for this long before their mock values render
    const DEMO_CHART_LOADING_MS = 3000;
    // Loading chart instances — created with randomised data, morphed in
    // place, then destroyed and replaced with real data after the delay
    let loadingCharts = [];
    let chartMorphRaf = null;
    // Morph state per chart: { chart, type, current[], targets[], holds[] }
    let chartMorphStates = [];
    const CHART_MORPH_EASE = 0.12;
    const CHART_MORPH_HOLD_MIN = 60;
    const CHART_MORPH_HOLD_MAX = 120;

    // Demo-mode chart loading: creates actual Chart.js instances with
    // randomised data that morphs in place (same easing + hold pattern as
    // the radar skeleton), then destroys them and renders the real charts
    // when the 3s simulated fetch completes.
    function setDemoChartsLoading(show) {
        // Radar uses its existing SVG skeleton
        showRadarSkeleton(show);

        if (!show) {
            stopChartMorph();
            loadingCharts.forEach(c => c.destroy());
            loadingCharts = [];
            return;
        }

        // Read colours from the mileage canvas so the loading charts match the
        // paper surface they render on (falls back to root if it is missing)
        const loadingSource = document.getElementById('pacey-mileage-chart') || document.documentElement;
        const chartMuted = getComputedStyle(loadingSource).getPropertyValue('--pacey-muted').trim() || '#5a7184';
        const chartGridColor = getComputedStyle(loadingSource).getPropertyValue('--pacey-border').trim() || '#dce8f2';

        // The same axis titles, fonts and tick sizes as the real charts, so the
        // plot area does not move when the real one is drawn.
        const axisFont = { family: pinboardChartFonts(loadingSource).heading, size: 13 };
        const axisTitle = (text) => ({ display: true, text, font: axisFont, color: chartMuted });
        const mileageNote = document.getElementById('pacey-mileage-note');
        if (mileageNote) mileageNote.innerHTML = skeletonCopy(125);

        // --- Mileage chart: 12 randomised bars ---
        const mileageCanvas = document.getElementById('pacey-mileage-chart');
        if (mileageCanvas) {
            if (mileageChart) { mileageChart.destroy(); mileageChart = null; }
            const mileageLabels = Array.from({ length: 12 }, (_, i) => {
                const d = demoClockNow();
                d.setDate(d.getDate() - (11 - i) * 7);
                return d.toLocaleDateString(siteLang.locale, { month: 'short' });
            });
            // Deduplicate month labels like the real chart does
            const seen = new Set();
            for (let i = 0; i < mileageLabels.length; i++) {
                if (seen.has(mileageLabels[i])) mileageLabels[i] = '';
                else seen.add(mileageLabels[i]);
            }
            const mileageData = Array.from({ length: 12 }, () => Math.random() * 40 + 5);
            const mChart = new Chart(mileageCanvas, {
                type: 'bar',
                data: {
                    labels: mileageLabels,
                    datasets: [{
                        data: mileageData,
                        backgroundColor: 'rgba(69, 123, 157, 0.35)',
                        borderColor: 'rgba(69, 123, 157, 0.5)',
                        borderWidth: 1,
                        borderRadius: 4,
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    plugins: { legend: { display: false }, tooltip: { enabled: false } },
                    scales: {
                        x: { ticks: { font: axisFont, color: chartMuted, maxRotation: 0, autoSkip: false }, grid: { display: false } },
                        y: { beginAtZero: true, max: 50, title: axisTitle('km'), ticks: { stepSize: 10, font: axisFont, color: 'transparent' }, grid: { color: chartGridColor } }
                    }
                }
            });
            loadingCharts.push(mChart);
            chartMorphStates.push({
                chart: mChart, type: 'bar',
                current: mileageData.slice(),
                targets: Array.from({ length: 12 }, () => Math.random() * 40 + 5),
                holds: Array(12).fill(0),
                min: 5, max: 45,
            });
        }

        // --- Pace distribution chart: 5 randomised bars ---
        const paceCanvas = document.getElementById('pacey-pace-distribution-chart');
        if (paceCanvas) {
            if (paceDistChart) { paceDistChart.destroy(); paceDistChart = null; }
            // Drawn see-through: they only hold the room the real labels need
            const paceLabels = ['<4:45', ['4:45–', '5:15'], ['5:15–', '5:45', tr('Race')], ['5:45–', '6:15'], '>6:15'];
            const paceData = Array.from({ length: 5 }, () => Math.random() * 30 + 2);
            const barColors = [
                'rgba(196, 75, 75, 0.35)', 'rgba(204, 182, 42, 0.35)',
                'rgba(63, 123, 79, 0.35)', 'rgba(38, 139, 139, 0.35)',
                'rgba(69, 123, 157, 0.35)',
            ];
            const pChart = new Chart(paceCanvas, {
                type: 'bar',
                data: {
                    labels: paceLabels,
                    datasets: [{
                        data: paceData,
                        backgroundColor: barColors,
                        borderColor: barColors.map(c => c.replace('0.35', '0.5')),
                        borderWidth: 1,
                        borderRadius: 4,
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    plugins: { legend: { display: false }, tooltip: { enabled: false } },
                    scales: {
                        x: { title: axisTitle(tr('Pace (min/km)')), ticks: { font: axisFont, color: 'transparent' } },
                        y: { beginAtZero: true, max: 40, title: axisTitle(tr('Total Distance (km)')), ticks: { font: axisFont, color: 'transparent' }, grid: { color: chartGridColor } }
                    }
                }
            });
            loadingCharts.push(pChart);
            chartMorphStates.push({
                chart: pChart, type: 'bar',
                current: paceData.slice(),
                targets: Array.from({ length: 5 }, () => Math.random() * 30 + 2),
                holds: Array(5).fill(0),
                min: 2, max: 35,
            });
        }

        // --- HR vs pace scatter: 15 randomised dots ---
        const hrCanvas = document.getElementById('pacey-hr-pace-scatter');
        if (hrCanvas) {
            if (hrPaceScatter) { hrPaceScatter.destroy(); hrPaceScatter = null; }
            const scatterData = Array.from({ length: 15 }, () => ({
                x: Math.random() * 3 + 4,
                y: Math.random() * 60 + 100,
            }));
            const dotColors = Array.from({ length: 15 }, () => 'rgba(61, 122, 175, 0.25)');
            const hChart = new Chart(hrCanvas, {
                type: 'scatter',
                data: {
                    datasets: [{
                        data: scatterData,
                        pointBackgroundColor: dotColors,
                        pointBorderColor: dotColors,
                        pointRadius: 6,
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    plugins: { legend: { display: false }, tooltip: { enabled: false } },
                    scales: {
                        x: {
                            title: axisTitle(tr('Pace (min/km)')),
                            ticks: { font: axisFont, color: chartMuted },
                            grid: { color: chartGridColor },
                            reverse: true,
                            min: 4, max: 7,
                        },
                        y: {
                            title: axisTitle(tr('Avg Heart Rate (bpm)')),
                            ticks: { font: axisFont, color: chartMuted },
                            grid: { color: chartGridColor },
                            min: 100, max: 180,
                        }
                    }
                }
            });
            loadingCharts.push(hChart);
            chartMorphStates.push({
                chart: hChart, type: 'scatter',
                current: scatterData.map(p => ({ x: p.x, y: p.y })),
                targets: scatterData.map(() => ({ x: Math.random() * 3 + 4, y: Math.random() * 60 + 100 })),
                holds: Array(15).fill(0),
                xMin: 4, xMax: 7, yMin: 100, yMax: 180,
            });
        }

        addBodyTrendsLoading(chartGridColor);

        startChartMorph();
    }

    // Body & Recovery loading state: the section shows straight away with its
    // real titles, the legend/values/notes as shimmer lines, and loose lines
    // that wander on the same morph loop as the other loading charts. Line
    // colours are the real series colours, faded, so nothing jumps when the
    // data lands.
    function addBodyTrendsLoading(chartGridColor) {
        const section = document.getElementById('pacey-body-trends');
        if (!section || typeof Chart === 'undefined') return;
        section.hidden = false;
        ['pacey-recovery-card', 'pacey-fitness-card'].forEach(id => {
            const card = document.getElementById(id);
            if (card) card.hidden = false;
        });
        if (recoveryChart) { recoveryChart.destroy(); recoveryChart = null; }
        fitnessCharts.forEach(c => c.destroy());
        fitnessCharts = [];

        const POINTS = 12;
        const fade = (hex) => (/^#[0-9a-f]{6}$/i.test(hex) ? `${hex}66` : hex);
        const wander = (min, max) => Array.from({ length: POINTS }, () => min + Math.random() * (max - min));
        // Room the real axes take, so the plot area does not move
        const lineOptions = (yMin, yMax, padding) => ({
            layout: { padding },
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: { legend: { display: false }, tooltip: { enabled: false } },
            scales: {
                x: { display: false },
                y: { min: yMin, max: yMax, ticks: { display: false }, grid: { color: chartGridColor }, border: { display: false } },
            },
        });
        const lineDataset = (data, color) => ({
            data, borderColor: color, borderWidth: 2, pointRadius: 0, tension: 0.4, fill: false,
        });
        const legend = document.getElementById('pacey-recovery-legend');
        if (legend) legend.innerHTML = RECOVERY_SERIES.map(s => `
                <li class="pacey-trend-legend-item" style="--pacey-trend-color: var(${s.token}, ${s.fallback})">
                    <span class="pacey-trend-legend-swatch" aria-hidden="true"></span>
                    <span class="pacey-trend-legend-label">${tr(s.label)}</span>
                    <span class="pacey-trend-legend-value">${skeletonWord(s.unit ? 5 : 2)}</span>
                </li>`).join('');
        const recoveryNote = document.getElementById('pacey-recovery-note');
        if (recoveryNote) recoveryNote.innerHTML = skeletonCopy(70);
        const fitnessNote = document.getElementById('pacey-fitness-note');
        if (fitnessNote) fitnessNote.innerHTML = skeletonCopy(56);

        const recoveryCanvas = document.getElementById('pacey-recovery-chart');
        if (recoveryCanvas) {
            const style = getComputedStyle(recoveryCanvas);
            const series = RECOVERY_SERIES.map(s => ({
                color: fade(style.getPropertyValue(s.token).trim() || s.fallback),
                data: wander(-12, 12),
            }));
            const chart = new Chart(recoveryCanvas, {
                type: 'line',
                data: { labels: Array(POINTS).fill(''), datasets: series.map(s => lineDataset(s.data.slice(), s.color)) },
                options: lineOptions(-20, 20, { left: 48, top: 9, bottom: 27 }),
            });
            loadingCharts.push(chart);
            series.forEach((s, i) => chartMorphStates.push({
                chart, type: 'line', dataset: i,
                current: s.data.slice(), targets: wander(-12, 12),
                holds: Array(POINTS).fill(0), min: -15, max: 15,
            }));
        }

        const rowsHost = document.getElementById('pacey-fitness-rows');
        if (rowsHost) {
            rowsHost.innerHTML = FITNESS_SERIES.map(s => `
                <div class="pacey-fitness-row">
                    <div class="pacey-fitness-head">
                        <span class="pacey-fitness-label">${tr(s.label)}</span>
                        <span class="pacey-fitness-value">${skeletonWord(4)}</span>
                        <span class="pacey-fitness-delta">${skeletonWord(s.decimals ? 10 : 15)}</span>
                    </div>
                    <div class="pacey-fitness-chart"><canvas id="pacey-fitness-loading-${s.key}"></canvas></div>
                </div>`).join('');
            FITNESS_SERIES.forEach(s => {
                const canvas = document.getElementById(`pacey-fitness-loading-${s.key}`);
                if (!canvas) return;
                const color = fade(getComputedStyle(canvas).getPropertyValue(s.token).trim() || s.fallback);
                const data = wander(30, 70);
                const chart = new Chart(canvas, {
                    type: 'line',
                    data: { labels: Array(POINTS).fill(''), datasets: [lineDataset(data.slice(), color)] },
                    options: lineOptions(0, 100, { left: s.decimals ? 21 : 41, top: 9, right: 5, bottom: 9 }),
                });
                loadingCharts.push(chart);
                chartMorphStates.push({
                    chart, type: 'line',
                    current: data.slice(), targets: wander(30, 70),
                    holds: Array(POINTS).fill(0), min: 20, max: 80,
                });
            });
        }
    }

    // Morph loop — eases each chart's data values toward random targets,
    // holds for 1-2s, then picks new targets. Same pattern as the radar morph.
    function startChartMorph() {
        if (chartMorphRaf !== null) return;
        const tick = () => {
            chartMorphStates.forEach(state => {
                let changed = false;
                for (let i = 0; i < state.current.length; i++) {
                    if (state.holds[i] > 0) {
                        state.holds[i]--;
                        if (state.holds[i] === 0) {
                            if (state.type !== 'scatter') {
                                state.targets[i] = state.min + Math.random() * (state.max - state.min);
                            } else {
                                state.targets[i] = {
                                    x: state.xMin + Math.random() * (state.xMax - state.xMin),
                                    y: state.yMin + Math.random() * (state.yMax - state.yMin),
                                };
                            }
                        }
                    } else {
                        if (state.type !== 'scatter') {
                            const diff = state.targets[i] - state.current[i];
                            state.current[i] += diff * CHART_MORPH_EASE;
                            if (Math.abs(diff) < 0.5) {
                                state.holds[i] = CHART_MORPH_HOLD_MIN + Math.floor(Math.random() * (CHART_MORPH_HOLD_MAX - CHART_MORPH_HOLD_MIN));
                            }
                        } else {
                            const dx = state.targets[i].x - state.current[i].x;
                            const dy = state.targets[i].y - state.current[i].y;
                            state.current[i].x += dx * CHART_MORPH_EASE;
                            state.current[i].y += dy * CHART_MORPH_EASE;
                            if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.5) {
                                state.holds[i] = CHART_MORPH_HOLD_MIN + Math.floor(Math.random() * (CHART_MORPH_HOLD_MAX - CHART_MORPH_HOLD_MIN));
                            }
                        }
                        changed = true;
                    }
                }
                if (changed) {
                    // Update chart data in place — 'none' skips Chart.js animation
                    // so the morph loop controls all motion via requestAnimationFrame
                    // `dataset` picks the line on multi-line loading charts
                    // (the Recovery skeleton morphs three lines on one chart)
                    state.chart.data.datasets[state.dataset || 0].data = state.current.map(c =>
                        state.type !== 'scatter' ? c : { x: c.x, y: c.y }
                    );
                    state.chart.update('none');
                }
            });
            chartMorphRaf = requestAnimationFrame(tick);
        };
        tick();
    }

    function stopChartMorph() {
        if (chartMorphRaf !== null) cancelAnimationFrame(chartMorphRaf);
        chartMorphRaf = null;
        chartMorphStates = [];
    }

    // Skeleton building blocks. A placeholder is built from the real content's
    // own markup and classes, so its padding, line heights and wrapping are the
    // real ones at every width; only the words are swapped for bars.
    //
    // A paragraph: see-through filler of about the expected length takes the
    // space the real text will, and one bar is drawn per line of it.
    const SKELETON_FILLER = 'steady miles build a strong race day ';
    // Pass the text itself where it is already known (the demo).
    function skeletonCopy(textOrChars) {
        const known = typeof textOrChars === 'string';
        const chars = known ? textOrChars.length : textOrChars;
        const filler = known ? escapeHtml(textOrChars)
            : SKELETON_FILLER.repeat(Math.ceil(chars / SKELETON_FILLER.length)).slice(0, chars).trim();
        const rows = '<span class="pacey-skeleton-line"></span>'.repeat(Math.ceil(chars / 14) + 1);
        return `<span class="pacey-skeleton-copy" aria-hidden="true"><span class="pacey-skeleton-filler">${filler}</span>`
            + `<span class="pacey-skeleton-rows">${rows}</span></span>`;
    }

    // A few words on one line, `ch` characters wide.
    function skeletonWord(ch) {
        return `<span class="pacey-skeleton-line pacey-skeleton-word" style="--skeleton-w: ${ch}ch" aria-hidden="true"></span>`;
    }

    // Skeleton placeholder cards shown while AI is generating insights.
    // Each card shows animated skeleton lines for the summary text.
    // No loading text label — the skeleton cards themselves are the
    // visual feedback, and a text label would push the first real
    // card down when it loads.
    // Skeleton for the six pillar cards. It takes the shape the real card
    // arrives in (strengths and gaps start folded), so nothing jumps when the
    // text lands. Only the prose is a placeholder: the dimension names are
    // static, so they render for real. The cards are decorative while they
    // load, so they're hidden from screen readers. One card always carries the
    // pencilled "Work on this first", so the first one keeps room for it.
    function showPillarsSkeleton() {
        const demoDims = window.__demoMode ? getMockPillars().dimensions : null;
        const cardHtml = (name, i, action, extraClass = '') => `
            <div class="pacey-pillar-card pacey-pillar-card--skeleton${extraClass}" aria-hidden="true">
                <div class="pacey-pillar-header">
                    <span class="pacey-pillar-dot" style="background:${RADAR_COLORS[i] || RADAR_COLORS[0]}"></span>
                    <span class="pacey-pillar-name">${tr(name)}</span>
                    <span class="pacey-pillar-score">${skeletonWord(3)}</span>
                </div>
                ${i === 0 ? `<p class="pacey-pencil-note pacey-skeleton-filler">${tr('Work on this first')}</p>` : ''}
                <p class="pacey-pillar-summary">${skeletonCopy(demoDims && demoDims[i] ? coach(demoDims[i].summary) : 190)}</p>
                <span class="${action}">${skeletonWord(11)}</span>
            </div>`;
        const overviewHtml = RADAR_DIMENSIONS.map((name, i) =>
            cardHtml(name, i, 'pacey-pillar-view-details', ' pacey-pillar-card--summary')).join('');
        const insightsHtml = RADAR_DIMENSIONS.map((name, i) =>
            cardHtml(name, i, 'pacey-pillar-details-toggle')).join('');

        const overviewPage = document.getElementById('pacey-page-overview');
        pillarsContents.forEach(el => {
            el.hidden = false;
            el.innerHTML = (overviewPage && overviewPage.contains(el)) ? overviewHtml : insightsHtml;
            setupPillarCarousel(el); // holds the room for the dots on phones
        });
    }

    // =========================================================================
    // The Big Picture — the coach's top-level synthesized assessment
    // =========================================================================

    const overallInsightEl = $('#pacey-overall-insight');
    const overallInsightSkeleton = $('#pacey-overall-insight-skeleton');
    const overviewRadarInsightEl = $('#pacey-overview-radar-insight');

    // Keep the overview's one-line read tied to the same Big Picture payload
    // as the full assessment. No separate derivation or request is needed.
    function renderOverviewRadarInsight(data) {
        if (!overviewRadarInsightEl) return;
        const gap = data && data.topGap;
        const label = gap && typeof gap.label === 'string' ? gap.label.trim() : '';
        if (!gap || (!label && !gap.note && !data.focus)) {
            overviewRadarInsightEl.textContent = '';
            overviewRadarInsightEl.hidden = true;
            return;
        }

        // Prefer the first complete coach-written sentence; notes that are
        // fragments or empty fall back to a direct focus on the gap label.
        const note = typeof gap.note === 'string' ? gap.note.trim() : '';
        const firstSentence = note.match(/^(.+?[.!?])(?:\s|$)/);
        const focus = typeof data.focus === 'string' ? data.focus.trim() : '';
        const text = firstSentence
            ? coach(firstSentence[1].trim())
            : label
                ? tr('Focus next on {label}.', { label: coach(label) })
                : coach(focus);
        if (!text) {
            overviewRadarInsightEl.textContent = '';
            overviewRadarInsightEl.hidden = true;
            return;
        }
        overviewRadarInsightEl.textContent = text;
        overviewRadarInsightEl.hidden = false;
    }

    // Derive an overall insight from pillars data when a dedicated overall
    // insight isn't available from the API. Computes the average score,
    // picks the highest-scoring dimension as top strength and the lowest
    // as top gap, and generates a summary from the dimension summaries.
    function deriveOverallInsight(pillarsData) {
        const dims = (pillarsData.dimensions || []).filter(d => typeof d.score === 'number');
        if (dims.length === 0) return null;

        const scores = dims.map(d => d.score);
        const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
        const sorted = [...dims].sort((a, b) => b.score - a.score);
        const top = sorted[0];
        const bottom = sorted[sorted.length - 1];

        // Verdict based on average score — matches the 0-10 AI score scale
        let verdict;
        if (avgScore >= 8) verdict = 'Ahead of schedule';
        else if (avgScore >= 7) verdict = 'On track';
        else if (avgScore >= 6) verdict = 'On track, with work to do';
        else if (avgScore >= 5) verdict = 'Slightly behind';
        else verdict = 'Significant gap to close';

        return {
            verdict,
            score: avgScore,
            summary: dims.map(d => d.summary).join(' '),
            topStrength: {
                label: top.name,
                note: top.strengths || top.summary || '',
            },
            topGap: {
                label: bottom.name,
                note: bottom.gaps || bottom.summary || '',
            },
            focus: bottom.gaps || bottom.summary || '',
        };
    }

    // Normalize an overall-insight object from the API or cache. The model
    // sometimes returns snake_case keys, a string instead of {label, note},
    // or omits topStrength/topGap entirely — any of which used to crash
    // renderOverallInsight on `.label`.
    function takeawayFrom(value, fallback) {
        const fb = fallback || { label: '', note: '' };
        if (value && typeof value === 'object') {
            const label = value.label || value.name || '';
            const note = value.note || value.summary || value.text || '';
            return { label: label || fb.label || '', note: note || fb.note || '' };
        }
        if (typeof value === 'string' && value.trim()) {
            return { label: value.trim(), note: fb.note || '' };
        }
        return { label: fb.label || '', note: fb.note || '' };
    }

    function normalizeOverallInsight(overall, pillarsData) {
        const derived = deriveOverallInsight(pillarsData) || {
            verdict: '',
            score: 0,
            summary: '',
            topStrength: { label: '', note: '' },
            topGap: { label: '', note: '' },
            focus: '',
        };
        if (!overall || typeof overall !== 'object') return derived;
        return {
            verdict: overall.verdict || derived.verdict,
            score: typeof overall.score === 'number' ? overall.score : derived.score,
            summary: overall.summary || derived.summary,
            topStrength: takeawayFrom(overall.topStrength || overall.top_strength, derived.topStrength),
            topGap: takeawayFrom(overall.topGap || overall.top_gap, derived.topGap),
            focus: overall.focus || derived.focus,
        };
    }

    // Show/hide the overall insight skeleton loading state
    function showOverallInsightSkeleton(show) {
        if (overallInsightSkeleton) {
            if (show) overallInsightSkeleton.innerHTML = overallInsightSkeletonHtml();
            overallInsightSkeleton.hidden = !show;
        }
        if (overallInsightEl) overallInsightEl.hidden = show;
        if (show) renderOverviewRadarInsight(null);
    }

    // The Big Picture while it is written: the card below with bars for words.
    // Lengths follow what the prompt asks for (long enough to reach the clamps,
    // so "More" is there too); the demo's text is short and known.
    function overallInsightSkeletonHtml() {
        const demo = window.__demoMode ? getMockOverallInsight() : null;
        const size = demo
            ? { summary: coach(demo.summary), strength: coach(demo.topStrength.note), gap: coach(demo.topGap.note), focus: coach(demo.focus) }
            : { summary: 380, strength: 230, gap: 230, focus: 230 };
        const takeaway = (kind, label, chars) => `
                <div class="pacey-overall-insight-takeaway pacey-overall-insight-takeaway--${kind}">
                    <span class="pacey-overall-insight-takeaway-label">${label}</span>
                    <span class="pacey-overall-insight-takeaway-name">${skeletonWord(16)}</span>
                    <p class="pacey-overall-insight-takeaway-note">${skeletonCopy(chars)}</p>
                </div>`;
        return `
            <div class="pacey-overall-insight-header">
                <div class="pacey-overall-insight-verdict">${skeletonWord(20)}</div>
                <div class="pacey-overall-insight-score">${skeletonWord(3)}</div>
            </div>
            <p class="pacey-overall-insight-summary">${skeletonCopy(size.summary)}</p>
            <div class="pacey-overall-insight-takeaways">
                ${takeaway('strength', tr('Top strength'), size.strength)}
                ${takeaway('gap', tr('Biggest gap'), size.gap)}
            </div>
            <div class="pacey-overall-insight-focus">
                <span class="pacey-overall-insight-focus-label">${tr('What to focus on next')}</span>
                <p class="pacey-overall-insight-focus-text">${skeletonCopy(size.focus)}</p>
            </div>
            ${demo ? '' : `<span class="pacey-insight-more pacey-skeleton-row">${skeletonWord(4)}</span>`}
            <span class="pacey-overall-insight-cta pacey-skeleton-solid">${tr('See race readiness')}<svg viewBox="0 0 24 24" aria-hidden="true"></svg></span>`;
    }

    // The Big Picture card — verdict, summary, top strength/gap and focus.
    // Shared by the overview page and the readiness-review modal so the two read
    // identically. The modal passes includeCta=false: the CTA points at the
    // readiness page, which post-race shows the recap rather than the analysis.
    function overallInsightHtml(data, includeCta = true) {
        const strength = data.topStrength || { label: '', note: '' };
        const gap = data.topGap || { label: '', note: '' };

        // Score color — matches the AI score scale used in the dimension modal
        const scoreColor = data.score >= 8 ? 'var(--pacey-accent-green)'
            : data.score >= 7 ? 'var(--pacey-accent-green)'
            : data.score >= 6 ? 'var(--pacey-accent-amber)'
            : data.score >= 5 ? 'var(--pacey-accent-amber)'
            : 'var(--pacey-accent-red)';

        // The summary, the two takeaway notes and the focus line are clamped in
        // CSS (4 / 3 / 3 lines). The "More" button is only emitted when some of
        // that text can overflow — a rough character count at phone width, since
        // the card may be hidden (no layout) when it is rendered.
        const isLong = String(data.summary || '').length > 150
            || String(strength.note || '').length > 110
            || String(gap.note || '').length > 110
            || String(data.focus || '').length > 110;

        return `
            <div class="pacey-overall-insight-header">
                <div class="pacey-overall-insight-verdict">${escapeHtml(coach(data.verdict))}</div>
                <div class="pacey-overall-insight-score" style="color: ${scoreColor};">${escapeHtml(data.score)}<span class="pacey-overall-insight-score-max">/10</span></div>
            </div>
            <p class="pacey-overall-insight-summary">${escapeHtml(coach(data.summary))}</p>
            <div class="pacey-overall-insight-takeaways">
                <div class="pacey-overall-insight-takeaway pacey-overall-insight-takeaway--strength">
                    <span class="pacey-overall-insight-takeaway-label">${tr('Top strength')}</span>
                    <span class="pacey-overall-insight-takeaway-name">${escapeHtml(coach(strength.label))}</span>
                    <p class="pacey-overall-insight-takeaway-note">${escapeHtml(coach(strength.note))}</p>
                </div>
                <div class="pacey-overall-insight-takeaway pacey-overall-insight-takeaway--gap">
                    <span class="pacey-overall-insight-takeaway-label">${tr('Biggest gap')}</span>
                    <span class="pacey-overall-insight-takeaway-name">${escapeHtml(coach(gap.label))}</span>
                    <p class="pacey-overall-insight-takeaway-note">${escapeHtml(coach(gap.note))}</p>
                </div>
            </div>
            <div class="pacey-overall-insight-focus">
                <span class="pacey-overall-insight-focus-label">${tr('What to focus on next')}</span>
                <p class="pacey-overall-insight-focus-text">${escapeHtml(coach(data.focus))}</p>
            </div>
            ${isLong ? `<button type="button" class="pacey-insight-more" aria-expanded="false" data-insight-more>${tr('More')}</button>` : ''}
            ${includeCta ? `
            <!-- CTA — takes the runner to the full race-readiness chart page -->
            <a class="pacey-overall-insight-cta" href="#readiness">
                ${tr('See race readiness')}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>
            </a>` : ''}
        `;
    }

    function renderOverallInsight(data) {
        if (!overallInsightEl) return;
        renderOverviewRadarInsight(data);
        if (!data) return;
        const wasLoading = !!overallInsightSkeleton && !overallInsightSkeleton.hidden;
        showOverallInsightSkeleton(false);
        // A fresh render starts collapsed (the "More" button is re-emitted).
        overallInsightEl.classList.remove('is-insight-expanded');
        overallInsightEl.innerHTML = overallInsightHtml(data);
        watchScores(overallInsightEl);
        if (wasLoading) fadeInContent(overallInsightEl);
    }

    // =========================================================================
    // Motion helpers — soft content arrival, height disclosures, score reveal
    // =========================================================================
    function reducedMotionPreferred() {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    // Content that replaces a skeleton arrives softly instead of popping. Only
    // call where a skeleton was really on screen, never for cached renders.
    function fadeInContent(el) {
        if (!el || typeof el.animate !== 'function' || reducedMotionPreferred()) return;
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease' });
    }

    // Line clamps cannot transition, so measure both states and animate the
    // height between them. A second tap starts from wherever the first got to.
    const heightAnimations = new WeakMap();
    function animateHeight(el, change) {
        const from = el.offsetHeight;
        const running = heightAnimations.get(el);
        if (running) running.cancel();
        el.classList.remove('pacey-height-animating');
        change();
        if (typeof el.animate !== 'function' || reducedMotionPreferred()) return;
        const to = el.offsetHeight;
        if (from === to) return;
        el.classList.add('pacey-height-animating');
        const animation = el.animate(
            [{ height: `${from}px`, boxSizing: 'border-box' }, { height: `${to}px`, boxSizing: 'border-box' }],
            { duration: 280, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
        heightAnimations.set(el, animation);
        animation.onfinish = () => el.classList.remove('pacey-height-animating');
    }

    // One frame of a score counting up. The last frame is the input itself, so
    // it matches the rendered string exactly; non-numbers pass straight through.
    function countUpText(final, progress) {
        if (progress >= 1 || !Number.isFinite(parseFloat(final))) return final;
        const decimals = (String(final).split('.')[1] || '').length;
        const eased = 1 - Math.pow(1 - Math.max(0, progress), 3);
        return (Number(final) * eased).toFixed(decimals);
    }

    function countUpScore(el) {
        const node = el.firstChild;
        const final = node && node.nodeType === 3 ? node.nodeValue : '';
        if (!Number.isFinite(parseFloat(final))) return;
        // The final number stays in place, see-through: it is what screen
        // readers hear and it holds the width, so nothing shifts.
        const box = document.createElement('span');
        box.className = 'pacey-count';
        const hold = document.createElement('span');
        hold.className = 'pacey-count-final';
        hold.textContent = final;
        const live = document.createElement('span');
        live.className = 'pacey-count-live';
        live.setAttribute('aria-hidden', 'true');
        live.textContent = countUpText(final, 0);
        box.append(hold, live);
        el.replaceChild(box, node);
        let start = null;
        const step = (now) => {
            if (start === null) start = now;
            const progress = (now - start) / 600;
            if (progress < 1) {
                live.textContent = countUpText(final, progress);
                requestAnimationFrame(step);
            } else if (box.parentNode === el) {
                el.replaceChild(node, box);
            }
        };
        requestAnimationFrame(step);
    }

    // The one orchestrated moment: the first real score to come on screen
    // counts them all up together, once per visit.
    let scoresRevealed = false;
    let scoreObserver = null;
    const SCORE_SELECTOR = '.pacey-overall-insight-score, .pacey-pillar-score';
    function watchScores(root) {
        if (scoresRevealed || !root || typeof IntersectionObserver !== 'function') return;
        if (reducedMotionPreferred()) return;
        if (!scoreObserver) {
            scoreObserver = new IntersectionObserver((entries) => {
                if (scoresRevealed || !entries.some(entry => entry.isIntersecting)) return;
                scoresRevealed = true;
                scoreObserver.disconnect();
                document.getElementById('pacey-content')
                    .querySelectorAll(SCORE_SELECTOR).forEach(countUpScore);
            });
        }
        root.querySelectorAll(SCORE_SELECTOR).forEach(score => scoreObserver.observe(score));
    }

    // Safari on iPhone only applies :active (the press feedback) once a
    // touch listener exists.
    document.addEventListener('touchstart', () => {}, { passive: true });

    // =========================================================================
    // The coach's red pencil — hand-drawn marks (see HAND-DRAWN MARKS in
    // pinboard-theme.css). A mark draws itself the first time it comes on
    // screen and is simply there on every later render, so re-rendering the
    // calendar or the cards never replays it.
    // =========================================================================
    const PENCIL_RING_PATH = 'M62 6 C 82 7, 96 20, 95 36 C 93 56, 70 66, 44 65 C 20 64, 4 52, 5 34 C 6 16, 28 4, 54 5 C 64 5, 72 8, 78 12';

    function pencilRingHtml(key) {
        return `<svg class="pacey-pencil pacey-pencil--ring" data-pencil="${key}" viewBox="0 0 100 70" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path pathLength="100" d="${PENCIL_RING_PATH}"/></svg>`;
    }

    const pencilDrawn = new Set();
    let pencilObserver = null;

    function watchPencilMarks(root) {
        if (!root || typeof IntersectionObserver !== 'function') return;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        if (!pencilObserver) {
            pencilObserver = new IntersectionObserver((entries) => {
                entries.forEach(entry => {
                    if (!entry.isIntersecting) return;
                    pencilObserver.unobserve(entry.target);
                    pencilDrawn.add(entry.target.getAttribute('data-pencil'));
                    entry.target.classList.remove('is-waiting');
                });
            }, { threshold: 0.5 });
        }
        root.querySelectorAll('[data-pencil]').forEach(mark => {
            if (pencilDrawn.has(mark.getAttribute('data-pencil'))) return;
            mark.classList.add('is-waiting');
            pencilObserver.observe(mark);
        });
    }

    // Which area gets the "work on this first" mark: the one the coach named as
    // the biggest gap, so the mark never disagrees with the Big Picture card.
    // Falls back to the lowest score when the names do not match.
    function weakestPillarIndex(dims, overall) {
        const clean = (v) => String(v || '').trim().toLowerCase();
        const named = clean(overall && overall.topGap && overall.topGap.label);
        const match = named ? dims.findIndex(d => clean(d.name) === named) : -1;
        if (match !== -1) return match;
        return dims.reduce((low, d, i) => (
            typeof d.score === 'number' && (low === -1 || d.score < dims[low].score) ? i : low
        ), -1);
    }

    // The note under the circled score, with its arrow pointing up at it.
    function pencilNoteHtml(key) {
        return `<p class="pacey-pencil-note">${tr('Work on this first')}<svg class="pacey-pencil pacey-pencil--arrow" data-pencil="${key}" viewBox="0 0 30 26" aria-hidden="true" focusable="false"><path pathLength="100" d="M2 21 C 13 23, 22 17, 23 4 L 16 11 M 23 4 L 28 12" style="stroke-width:2.6"/></svg></p>`;
    }

    // Score colour — one six-band scale shared by both pages, so a score reads
    // identically wherever it appears. Tokens, so each theme stays readable.
    function pillarScoreColor(score) {
        if (score >= 10) return 'var(--pacey-score-full)';
        if (score >= 8) return 'var(--pacey-score-high)';
        if (score >= 7) return 'var(--pacey-score-good)';
        if (score >= 5) return 'var(--pacey-score-fair)';
        if (score >= 3) return 'var(--pacey-score-low)';
        return 'var(--pacey-score-poor)';
    }

    // The full six-dimension cards — score, strengths and gaps — as shown on the
    // readiness page. Shared with the readiness-review modal so a card reads the
    // same wherever it appears.
    // markedIndex is the area to circle; past-race reviews pass none.
    function pillarInsightsHtml(dims, markedIndex = -1) {
        return dims.map((d, i) => `
            <div class="pacey-pillar-card" data-pillar-index="${i}">
                <div class="pacey-pillar-header">
                    <span class="pacey-pillar-dot" style="background:${RADAR_COLORS[i] || RADAR_COLORS[0]}"></span>
                    <span class="pacey-pillar-name">${escapeHtml(tr(d.name))}</span>
                    <span class="pacey-pillar-score${i === markedIndex ? ' pacey-pillar-score--marked' : ''}" style="color:${pillarScoreColor(d.score)}">${escapeHtml(d.score)}<span class="pacey-pillar-score-max">/10</span>${i === markedIndex ? pencilRingHtml('gap-ring-readiness') : ''}</span>
                </div>
                ${i === markedIndex ? pencilNoteHtml('gap-arrow-readiness') : ''}
                <p class="pacey-pillar-summary">${escapeHtml(coach(d.summary || d.strengths || ''))}</p>
                <button type="button" class="pacey-pillar-details-toggle" aria-expanded="false" data-pillar-details-toggle>
                    <span class="pacey-pillar-details-toggle-label">${tr('View details')}</span>
                    <svg class="pacey-pillar-details-toggle-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
                </button>
                <div class="pacey-pillar-details pacey-disclosure" inert aria-hidden="true">
                    <div class="pacey-disclosure-inner">
                        <div class="pacey-pillar-details-body">
                            <div class="pacey-pillar-section pacey-pillar-section--strengths">
                                <span class="pacey-pillar-section-label pacey-pillar-section-label--strengths">${tr('Strengths')}</span>
                                <p class="pacey-pillar-note">${escapeHtml(coach(d.strengths || ''))}</p>
                            </div>
                            <div class="pacey-pillar-section pacey-pillar-section--gaps">
                                <span class="pacey-pillar-section-label pacey-pillar-section-label--gaps">${tr('Gaps')}</span>
                                <p class="pacey-pillar-note">${escapeHtml(coach(d.gaps || ''))}</p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `).join('');
    }

    // One delegated handler for the two readiness disclosures — the pillar
    // cards' "View details" and the Big Picture's "More". Delegated on the
    // document because the same markup is rendered on the readiness page, the
    // overview and the readiness-review modal, and re-rendered on every refresh.
    document.addEventListener('click', (e) => {
        const toggle = e.target.closest('[data-pillar-details-toggle]');
        if (toggle) {
            const details = toggle.nextElementSibling;
            const open = toggle.getAttribute('aria-expanded') !== 'true';
            toggle.setAttribute('aria-expanded', String(open));
            setDisclosureExpanded(details, open, toggle);
            const label = toggle.querySelector('.pacey-pillar-details-toggle-label');
            if (label) label.textContent = tr(open ? 'Hide details' : 'View details');
            return;
        }
        const more = e.target.closest('[data-insight-more]');
        if (more) {
            const root = more.parentElement;
            const open = !root.classList.contains('is-insight-expanded');
            animateHeight(root, () => root.classList.toggle('is-insight-expanded', open));
            more.setAttribute('aria-expanded', String(open));
            more.textContent = tr(open ? 'Less' : 'More');
        }
    });

    // Phone layout for the six pillars: a horizontal snap deck rather than six
    // stacked cards, so the section stays one card tall however long the text
    // runs. The dots below earn their place twice over — they say where you are,
    // and they say there is somewhere to go. A lone card reads as the whole
    // section otherwise, which is the trap a carousel falls into.
    //
    // Desktop keeps the grid; the dots are hidden above the phone breakpoint.
    function setupPillarCarousel(grid) {
        if (!grid) return;
        const cards = Array.from(grid.querySelectorAll('.pacey-pillar-card'));
        if (!cards.length) return;

        // Built here rather than in the markup so the overview and readiness
        // instances cannot drift apart.
        let dots = grid.nextElementSibling;
        if (!dots || !dots.classList.contains('pacey-pillar-dots')) {
            dots = document.createElement('div');
            dots.className = 'pacey-pillar-dots';
            dots.setAttribute('role', 'group');
            dots.setAttribute('aria-label', tr('Areas of fitness — jump to one'));
            grid.insertAdjacentElement('afterend', dots);
        }
        dots.innerHTML = cards.map((card, i) => {
            const name = card.querySelector('.pacey-pillar-name');
            const label = name ? name.textContent.trim() : tr('Area {n}', { n: i + 1 });
            return `<button type="button" class="pacey-pillar-dot-btn"`
                + ` aria-label="${escapeHtml(label)}" data-pillar-go="${i}"></button>`;
        }).join('');

        const buttons = Array.from(dots.children);
        const setActive = (active) => buttons.forEach((b, i) => {
            b.classList.toggle('is-active', i === active);
            if (i === active) b.setAttribute('aria-current', 'true');
            else b.removeAttribute('aria-current');
        });

        // Distance from the grid's left edge to a card's centre, in scroll
        // coordinates. Measured from rects rather than offsetLeft, which is
        // relative to the nearest positioned ancestor rather than the scroller.
        const cardCentre = (card) => (card.getBoundingClientRect().left - grid.getBoundingClientRect().left)
            + grid.scrollLeft + card.offsetWidth / 2;

        const nearestCard = () => {
            const mid = grid.scrollLeft + grid.clientWidth / 2;
            let best = 0, bestDist = Infinity;
            cards.forEach((card, i) => {
                const d = Math.abs(cardCentre(card) - mid);
                if (d < bestDist) { bestDist = d; best = i; }
            });
            return best;
        };

        setActive(0);
        grid.addEventListener('scroll', () => setActive(nearestCard()), { passive: true });

        // A swipe must not be read as a tap. Touch scrolling usually suppresses
        // the click on its own, but the overview's cards navigate on click, so a
        // stray one would yank the runner to another page mid-swipe. Capture
        // phase so this runs before the card's own handler.
        let lastScroll = 0;
        grid.addEventListener('scroll', () => { lastScroll = Date.now(); }, { passive: true });
        grid.addEventListener('click', (e) => {
            if (Date.now() - lastScroll < 250) {
                e.preventDefault();
                e.stopPropagation();
            }
        }, true);

        buttons.forEach((button, i) => button.addEventListener('click', () => {
            grid.scrollTo({ left: cardCentre(cards[i]) - grid.clientWidth / 2, behavior: 'smooth' });
        }));
    }

    // overall is the normalized Big Picture insight; it names the area to circle.
    function renderPillars(data, overall) {
        // Show content on all instances (overview + readiness pages)
        pillarsContents.forEach(el => el.hidden = false);
        summaryErrors.forEach(el => el.hidden = true);
        // Hide the regenerate button in demo mode — demo insights are mock
        // data, so regenerating has no effect and shouldn't be offered.
        refreshAnalysisBtn.hidden = window.__demoMode;

        const dims = data.dimensions || [];
        const markedIndex = weakestPillarIndex(dims, overall);

        // Overview page: quick summary only — no concrete data references.
        // Cards are clickable and navigate to the full insight on the
        // readiness page, scrolling to the corresponding pillar card.
        const overviewHtml = dims.map((d, i) => {
            // Colour-code the mark like a coach's rating — same scale as the
            // overall score. The "/10" stays quiet and inherits its own colour.
            const scoreColor = pillarScoreColor(d.score);
            return `
            <div class="pacey-pillar-card pacey-pillar-card--summary" data-pillar-index="${i}">
                <div class="pacey-pillar-header">
                    <span class="pacey-pillar-dot" style="background:${RADAR_COLORS[i] || RADAR_COLORS[0]}"></span>
                    <span class="pacey-pillar-name">${escapeHtml(tr(d.name))}</span>
                    <span class="pacey-pillar-score${i === markedIndex ? ' pacey-pillar-score--marked' : ''}" style="color:${scoreColor}">${escapeHtml(d.score)}<span class="pacey-pillar-score-max">/10</span>${i === markedIndex ? pencilRingHtml('gap-ring-overview') : ''}</span>
                </div>
                ${i === markedIndex ? pencilNoteHtml('gap-arrow-overview') : ''}
                <p class="pacey-pillar-summary">${escapeHtml(coach(d.summary || ''))}</p>
                <span class="pacey-pillar-view-details">${tr('View details →')}</span>
            </div>
        `;
        }).join('');

        // Readiness page: full breakdown with strengths and gaps, each
        // referencing specific data from the runner's activities. Shared with
        // the readiness-review modal so the two cannot render differently.
        const insightsHtml = pillarInsightsHtml(dims, markedIndex);

        // Fill each pillars-content container with the appropriate HTML.
        // The first container is on the overview page, the second on the
        // readiness page — determined by which page element contains them.
        const overviewPage = document.getElementById('pacey-page-overview');
        const readinessPage = document.getElementById('pacey-page-readiness');
        pillarsContents.forEach(el => {
            const wasSkeleton = !!el.querySelector('.pacey-pillar-card--skeleton');
            if (overviewPage && overviewPage.contains(el)) {
                el.innerHTML = overviewHtml;
            } else if (readinessPage && readinessPage.contains(el)) {
                el.innerHTML = insightsHtml;
            } else {
                // Fallback: use the full insights HTML for any unknown container
                el.innerHTML = insightsHtml;
            }
            // Phone layout: the cards become a swipeable deck with position dots.
            setupPillarCarousel(el);
            watchPencilMarks(el);
            watchScores(el);
            if (wasSkeleton) fadeInContent(el);
        });

        // Wire up click handlers on the overview summary cards — clicking
        // a card navigates to the readiness page and scrolls the matching
        // pillar card into view with a brief highlight pulse
        if (overviewPage) {
            overviewPage.querySelectorAll('.pacey-pillar-card--summary').forEach(card => {
                card.addEventListener('click', () => {
                    const idx = card.getAttribute('data-pillar-index');
                    goToPage('readiness', () => {
                        const pillar = readinessPage.querySelector(
                            `.pacey-pillars-content .pacey-pillar-card[data-pillar-index="${idx}"]`
                        );
                        if (pillar) highlightPillarCard(pillar);
                    });
                });
            });
        }
    }

    // "Refresh insights" button — latest Garmin data, then a fresh AI call,
    // bypassing the cache
    refreshAnalysisBtn.addEventListener('click', () => loadAISummary(true, true));

    // =========================================================================
    // Reset goal
    // =========================================================================

    // =========================================================================
    // Edit race goal popup — modal for changing the race goal after onboarding.
    // Opens a popup pre-filled with current values instead of sending the user
    // back to the onboarding screen. Submits to the same /api/onboarding endpoint.
    // =========================================================================

    const editGoalPopup = $('#pacey-edit-goal-popup');
    const editGoalClose = $('#pacey-edit-goal-close');
    const editGoalForm = $('#pacey-edit-goal-form');
    const editGoalBtn = $('#pacey-edit-goal-btn');
    let editGoalTrigger = null;
    let editGoalSavePending = false; // a goal save is in flight

    // While the save runs, the whole dialog locks: edited values must not
    // change under the request, and backdrop/Escape dismissal is skipped.
    function setEditGoalSavePending(pending) {
        editGoalSavePending = pending;
        setModalControlsDisabled(editGoalPopup, pending);
    }

    // The standalone goal dialog — one single-step form for every "set or
    // change the goal" action outside first-run onboarding, which keeps its
    // own multi-step flow. options:
    //   mode       'edit' pre-fills the live goal; 'create' opens blank;
    //              'replace' opens blank over an existing goal that the save
    //              then replaces. Default: edit when a goal exists, else
    //              create.
    //   suggestion an options-sheet choice — supplies race type and target
    //              time only; race name and date stay the runner's own.
    //   trigger    the control that opened the dialog, for focus return.
    // Saving here writes the goal and returns to the dashboard — it never
    // continues into the onboarding step screens.
    function openEditGoalPopup({ mode: requestedMode, suggestion = null, trigger = null } = {}) {
        // A save in flight owns the form — re-opening would wipe the values
        // the request is still carrying.
        if (editGoalSavePending || noGoalSavePending) return;
        // 'edit' with nothing to edit collapses to a create rather than
        // reading fields off a missing goal.
        const mode = (requestedMode === 'edit' && !raceGoal) ? 'create'
            : (requestedMode || (raceGoal ? 'edit' : 'create'));
        editGoalTrigger = trigger || document.activeElement;
        // Close the settings popup if it's open (mobile edit-goal flow)
        if (settingsPopup && !settingsPopup.hidden) closeSettingsPopup();

        const editing = mode === 'edit';
        // Race-identity fields: the live goal's values in edit mode, blank in
        // create/replace — a new goal is never built on the old one's name or
        // date, and a previous open's leftovers are cleared the same way.
        $('#pacey-edit-race-name').value = editing ? (raceGoal.race_name || '') : '';
        $('#pacey-edit-race-date').value = editing ? (raceGoal.race_date || '') : '';
        $('#pacey-edit-purpose').value = editing
            ? (raceGoal.purpose || '')
            : (suggestion && suggestion.purpose) || '';
        // A goal saved before the pickers changed can carry a type that no
        // longer exists in the list (Ultra Marathon, Triathlon). Fall back to
        // Custom and carry its distance across, so re-opening the modal
        // never silently loses what the runner entered.
        if (editing && !$('#pacey-edit-purpose').value) $('#pacey-edit-purpose').value = 'Custom';
        const editIsCustom = $('#pacey-edit-purpose').value === 'Custom';
        $('#pacey-edit-custom-distance-field').hidden = !editIsCustom;
        const customKm = editing ? goalDistanceKm(raceGoal)
            : (suggestion && Number.isFinite(Number(suggestion.distance_km))
                ? Number(suggestion.distance_km) : 0);
        const customMiles = editing && raceGoal.distance_unit === 'mi';
        $('#pacey-edit-custom-distance').value = editIsCustom && customKm
            ? Math.round((customMiles ? customKm / KM_PER_MILE : customKm) * 10) / 10
            : '';
        $('#pacey-edit-custom-distance-unit').value = customMiles ? 'mi' : 'km';
        // Target time — the goal's own in edit, the suggestion's estimate in
        // replace/create, blank otherwise. Both the "H:MM:SS" and "MM:SS"
        // shapes the rest of the code accepts split into the three fields.
        const timeTarget = editing ? (raceGoal.time_target || '')
            : (suggestion && suggestion.target_time ? String(suggestion.target_time) : '');
        const parts = timeTarget ? String(timeTarget).split(':') : [];
        const hms = parts.length === 3 ? parts
            : (parts.length === 2 ? ['0', parts[0], parts[1]] : ['', '', '']);
        $('#pacey-edit-time-h').value = hms[0] || '';
        $('#pacey-edit-time-m').value = hms[1] || '';
        $('#pacey-edit-time-s').value = hms[2] || '';
        // Profile fields carry over only from the account's own goal — never
        // from values another account may have left in the form. A create
        // with no goal leaves them blank for the runner to fill.
        $('#pacey-edit-mileage').value = (raceGoal && raceGoal.weekly_mileage) || '';
        $('#pacey-edit-mileage-unit').value = (raceGoal && raceGoal.mileage_unit) || 'km';
        $('#pacey-edit-gender').value = (raceGoal && raceGoal.gender) || '';
        $('#pacey-edit-age').value = (raceGoal && raceGoal.age) || '';

        // Heading, submit label and opt-out follow the mode. The opt-out only
        // exists beside a live goal — on a create there is nothing to opt out
        // of that the close button doesn't already do.
        const setting = mode !== 'edit';
        const title = tr(setting ? 'Set a race goal' : 'Edit race goal');
        editGoalPopup.setAttribute('aria-label', title);
        const titleEl = editGoalPopup.querySelector('.pacey-edit-goal-title');
        if (titleEl) titleEl.textContent = title;
        // The X is the only dismissal — its name follows the dialog's mode
        // so a screen reader hears what is actually being closed.
        const closeLabel = tr(setting ? 'Close goal dialog' : 'Close edit goal dialog');
        editGoalClose.setAttribute('aria-label', closeLabel);
        editGoalClose.title = closeLabel;
        const btnText = editGoalBtn && editGoalBtn.querySelector('.pacey-btn-text');
        if (btnText) btnText.textContent = tr(setting ? 'Set goal' : 'Save changes');
        const nogoalBtn = $('#pacey-edit-goal-nogoal');
        if (nogoalBtn) nogoalBtn.hidden = !(mode === 'edit' && !!raceGoal);
        const nogoalErr = $('#pacey-edit-goal-nogoal-error');
        if (nogoalErr) nogoalErr.hidden = true;
        // Errors from a failed earlier submit are cleared on open, the same
        // as on close — the dialog never opens already scolding.
        $$('.pacey-input.error').forEach(el => {
            if (editGoalForm.contains(el)) el.classList.remove('error');
        });
        $$('.pacey-field-error').forEach(el => {
            if (editGoalForm.contains(el)) el.hidden = true;
        });

        editGoalPopup.hidden = false;
        editGoalClose.focus();
    }

    function closeEditGoalPopup() {
        // A save in flight owns the dialog — it closes itself once the
        // request settles, and programmatic dismissals until then no-op.
        if (editGoalSavePending || noGoalSavePending) return;
        editGoalPopup.hidden = true;
        // Clear any error states
        $$('.pacey-input.error').forEach(el => {
            // Only clear errors within the edit-goal form
            if (editGoalForm.contains(el)) el.classList.remove('error');
        });
        $$('.pacey-field-error').forEach(el => {
            if (editGoalForm.contains(el)) el.hidden = true;
        });
        if (editGoalTrigger) editGoalTrigger.focus({ preventScroll: true });
    }

    // Edit-goal form submission — validates, saves to API, reloads dashboard data
    editGoalForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        // Clear previous error states within this form only
        $$('.pacey-input.error').forEach(el => {
            if (editGoalForm.contains(el)) el.classList.remove('error');
        });
        $$('.pacey-field-error').forEach(el => {
            if (editGoalForm.contains(el)) el.hidden = true;
        });

        const h = $('#pacey-edit-time-h').value || '0';
        const m = $('#pacey-edit-time-m').value || '00';
        const s = $('#pacey-edit-time-s').value || '00';
        const timeTarget = `${h.padStart(2, '0')}:${m.padStart(2, '0')}:${s.padStart(2, '0')}`;

        const editPurposeValue = $('#pacey-edit-purpose').value;
        const required = [
            // Trimmed — a whitespace-only name is no name, matching the
            // onboarding form's treatment of the same field.
            { id: 'pacey-edit-race-name', val: $('#pacey-edit-race-name').value.trim() },
            { id: 'pacey-edit-purpose', val: editPurposeValue },
            // The custom distance only matters when Custom is picked. The field
            // is hidden otherwise, so requiring it unconditionally would block
            // the four standard types.
            ...(editPurposeValue === 'Custom'
                ? [{ id: 'pacey-edit-custom-distance', val: $('#pacey-edit-custom-distance').value }]
                : []),
            { id: 'pacey-edit-time-h', val: timeTarget !== '00:00:00' ? timeTarget : '' },
            { id: 'pacey-edit-race-date', val: $('#pacey-edit-race-date').value },
            { id: 'pacey-edit-mileage', val: $('#pacey-edit-mileage').value },
            { id: 'pacey-edit-gender', val: $('#pacey-edit-gender').value },
            { id: 'pacey-edit-age', val: Number($('#pacey-edit-age').value) >= 18 },
        ];

        let hasError = false;
        for (const f of required) {
            if (!f.val) {
                const el = document.getElementById(f.id);
                if (el) el.classList.add('error');
                const fg = el && el.closest('.pacey-field');
                if (fg) { const er = fg.querySelector('.pacey-field-error'); if (er) er.hidden = false; }
                if (f.id === 'pacey-edit-time-h') {
                    ['pacey-edit-time-h','pacey-edit-time-m','pacey-edit-time-s'].forEach(id => {
                        const inp = document.getElementById(id); if (inp) inp.classList.add('error');
                    });
                    const dpErr = document.querySelector('#pacey-edit-duration-picker').nextElementSibling;
                    if (dpErr && dpErr.classList.contains('pacey-field-error')) dpErr.hidden = false;
                }
                hasError = true;
            }
        }
        if (hasError) return;

        const editDist = formGoalDistance(editPurposeValue, $('#pacey-edit-custom-distance').value, $('#pacey-edit-custom-distance-unit').value);

        const body = {
            race_name: $('#pacey-edit-race-name').value.trim(),
            // The type is kept so the modal can re-open on it, but every
            // read-only view of the goal works from the distance instead.
            purpose: $('#pacey-edit-purpose').value,
            distance: editDist ? editDist.distance : 0,
            distance_unit: editDist ? editDist.distance_unit : 'km',
            time_target: timeTarget,
            race_date: $('#pacey-edit-race-date').value,
            weekly_mileage: $('#pacey-edit-mileage').value,
            mileage_unit: $('#pacey-edit-mileage-unit').value,
            // The latest race result now lives in its own onboarding step, so
            // carry the stored values through unchanged when editing the goal.
            fitness_race_distance: (raceGoal && raceGoal.fitness_race_distance) || '',
            fitness_race_time: (raceGoal && raceGoal.fitness_race_time) || '',
            gender: $('#pacey-edit-gender').value,
            age: $('#pacey-edit-age').value,
        };

        // A plan still in progress is about to be discarded — confirm first.
        // With nothing at stake the save runs straight through.
        if (planChangeWarning()) {
            openGoalChangeConfirm(() => applyEditedGoal(body));
            return;
        }
        applyEditedGoal(body);
    });

    // Save the edited goal and reload the dashboard against it. Split out so the
    // confirmation above can run it only once the runner agrees to the change.
    async function applyEditedGoal(body) {
        // A save already in flight owns the form values — repeat clicks and
        // the confirmation's re-entry both no-op. The same is true of a
        // no-goal save running out of this dialog.
        if (editGoalSavePending || noGoalSavePending) return;
        setEditGoalSavePending(true);
        setButtonLoading(editGoalBtn, true);
        try {
            // In demo mode, save locally without an API call
            if (window.__demoMode) {
                raceGoal = {
                    ...body,
                    saved_at: new Date().toISOString(),
                    // Same race, same training start (the server's rule).
                    training_started_at: raceGoal && raceGoal.race_date === body.race_date
                        ? raceGoal.training_started_at : undefined,
                };
            } else {
                const resp = await apiCall('POST', 'onboarding', body, true);
                const data = await resp.json();
                if (!resp.ok) { window.PaceyOverlays?.toast(coach(data.error) || tr('Failed to save race goal.'), { tone: 'error' }); return; }
                raceGoal = data.goal;
            }
            // An ephemeral demo's goal save stays in memory — it never
            // replaces the account's stored goal below.
            if (!demoEphemeral) localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
            // Saving a real goal leaves no-goal mode on this device too.
            setGoalMode('race');
            // The live goal changed — a pointed-at past race goes back to the
            // archive so the readiness page resumes the current goal's view.
            clearPastRaceSelection();
            // A changed goal needs its own course. Wait for the remote clear so
            // the dashboard reload cannot fetch the previous race's map again.
            await clearCourse();
            // Goal changed — cached AI insights are no longer valid
            clearAICache();
            // The coach plan (and its trajectory) was generated against the old
            // goal too. Drop the client cache AND the in-memory plan so the
            // Plan page refetches instead of re-rendering the old block
            // (openPlanPage re-renders coachPlanData whenever coachLoaded is
            // true, and generateCoachPlan early-returns on it).
            clearCoachCache();
            cancelCoachBuild();
            coachLoaded = false;
            coachLoadedWeekKey = '';
            coachPlanData = null;
            coachEditingDate = null;
            coachSyncedDates.clear();
            // Clear stored chart data so stale values aren't re-rendered
            // during the reload (e.g. by a theme toggle mid-fetch)
            lastRadarData = null;
            lastMileageWeeks = null;
            lastPaceDistActivities = null;
            lastHrPaceActivities = null;
            // Update the sidebar goal display
            // Two lines on purpose (race type, then target time): at the 15px label
            // size the one-line form is wider than the sidebar and broke at the dash.
            sidebarGoalEl.textContent = `${goalTypeLabel(raceGoal)}\n${raceGoal.time_target}`;
            // Update the goal specifics panel
            renderGoalSpecifics(raceGoal);
            // ...and the race detail note on the readiness page, which restates
            // the same goal from the other end of the app.
            renderRaceDetail(raceGoal);
            // The course is titled after the race goal, so an edited goal
            // re-titles it.
            updateCourseHead();
            // The full canonical dashboard render — the same load the login
            // path does — so a create out of no-goal mode restores the goal
            // chrome (note, readiness nav, course, sidebar) exactly once, and
            // a save made from the Plan page re-renders its card too.
            showDashboard(true);
            // The dialog refuses to close while it is locked — release the
            // save flag first so this dismissal (and only this one) passes
            // the guard. The finally below re-locks nothing; it just keeps
            // the flag honest on the failure paths.
            setEditGoalSavePending(false);
            setButtonLoading(editGoalBtn, false);
            closeEditGoalPopup();
            window.PaceyOverlays?.toast(tr('Goal saved.'), { tone: 'success' });
        } catch (err) { window.PaceyOverlays?.toast(tr('Network error. Please try again.'), { tone: 'error' }); }
        finally {
            setEditGoalSavePending(false);
            setButtonLoading(editGoalBtn, false);
        }
    }

    // Close handlers — close button, click outside, Escape key. The close
    // button is disabled by setEditGoalSavePending; backdrop and Escape are
    // checked explicitly.
    editGoalClose.addEventListener('click', closeEditGoalPopup);
    editGoalPopup.addEventListener('click', (e) => {
        // Neither an in-flight goal save nor a no-goal save may be dismissed —
        // both are still using the dialog's state.
        if (e.target === editGoalPopup && !editGoalSavePending && !noGoalSavePending) closeEditGoalPopup();
    });

    // Run without a goal, from inside the edit-goal dialog — the opt-out is a
    // goal decision too, so it lives beside the save. The modal's own locking
    // (setModalControlsDisabled) covers it while the tombstone save runs.
    const editGoalNoGoalBtn = $('#pacey-edit-goal-nogoal');
    if (editGoalNoGoalBtn) {
        editGoalNoGoalBtn.addEventListener('click', () => {
            const run = () => saveNoGoalMode({
                modal: editGoalPopup,
                errorEl: $('#pacey-edit-goal-nogoal-error'),
                closeModal: closeEditGoalPopup,
            });
            if (planChangeWarning()) {
                openGoalChangeConfirm(run, true);
                return;
            }
            run();
        });
    }

    // Edit race goal — shared handler used by both the sidebar edit button
    // (desktop) and the settings popup edit button (mobile). Opens the
    // edit-goal popup instead of sending the user back to onboarding.
    function editGoal() {
        openEditGoalPopup();
    }

    $('#pacey-reset-goal-btn').addEventListener('click', editGoal);
    // Settings popup edit-goal button — shown only on mobile
    const settingsResetGoalBtn = $('#pacey-settings-reset-goal-btn');
    if (settingsResetGoalBtn) settingsResetGoalBtn.addEventListener('click', editGoal);

    // Run without a goal, from the settings panel's current-goal row — the
    // same tombstone save as everywhere else, with the popup locked while it
    // runs and the previous state kept on failure.
    const settingsNoGoalBtn = $('#pacey-settings-nogoal-btn');
    if (settingsNoGoalBtn) {
        settingsNoGoalBtn.addEventListener('click', () => {
            const run = () => saveNoGoalMode({
                modal: settingsPopup,
                errorEl: $('#pacey-settings-nogoal-error'),
                closeModal: closeSettingsPopup,
            });
            if (planChangeWarning()) {
                openGoalChangeConfirm(run, true);
                return;
            }
            run();
        });
    }

    // =========================================================================
    // Race goal reminder popup — shown when a returning user logs in and has
    // a persisted race goal from a previous session. Lets them keep the
    // existing goal, edit it, or start fresh with the onboarding flow.
    // =========================================================================

    const goalReminderPopup = $('#pacey-goal-reminder-popup');
    const goalReminderClose = $('#pacey-goal-reminder-close');
    const goalReminderKeep = $('#pacey-goal-reminder-keep');
    const goalReminderEdit = $('#pacey-goal-reminder-edit');
    const goalReminderNew = $('#pacey-goal-reminder-new');
    const goalReminderSummary = $('#pacey-goal-reminder-summary');
    let goalReminderTrigger = null;

    // Populate the summary card with the saved race goal details and show
    // the popup. Called from the login handler when data.has_race_goal is true.
    function showGoalReminderPopup(goal) {
        if (!goalReminderPopup || !goal) return;
        goalReminderTrigger = document.activeElement;

        // Build the summary rows — only show fields that have values
        const rows = [];
        if (goal.race_name) rows.push([tr('Race'), goal.race_name]);
        if (goal.distance) rows.push([tr('Distance'), goalDistanceLabel(goal)]);
        if (goal.time_target) rows.push([tr('Time target'), goal.time_target]);
        if (goal.race_date) rows.push([tr('Race date'), goal.race_date]);
        if (goal.weekly_mileage) {
            rows.push([tr('Weekly mileage'), `${goal.weekly_mileage} ${goal.mileage_unit || 'km'}`]);
        }
        if (goal.saved_at) {
            // Show when the goal was last saved — helps the user decide if
            // it's still relevant
            const savedDate = serverTime(goal.saved_at).toLocaleDateString(siteLang.locale, {
                month: 'short', day: 'numeric', year: 'numeric'
            });
            rows.push([tr('Last updated'), savedDate]);
        }

        goalReminderSummary.innerHTML = rows.map(([label, value]) => `
            <div class="pacey-goal-reminder-summary-row">
                <span class="pacey-goal-reminder-summary-label">${escapeHtml(label)}</span>
                <span class="pacey-goal-reminder-summary-value">${escapeHtml(String(value))}</span>
            </div>
        `).join('');

        goalReminderPopup.hidden = false;
        goalReminderClose.focus();
    }

    function closeGoalReminderPopup() {
        if (!goalReminderPopup) return;
        goalReminderPopup.hidden = true;
        if (goalReminderTrigger) goalReminderTrigger.focus({ preventScroll: true });
    }

    // Keep — go straight to the dashboard with the existing goal
    goalReminderKeep.addEventListener('click', () => {
        setGoalMode('race');
        closeGoalReminderPopup();
        showDashboard();
    });

    // Edit — open the edit-goal popup pre-filled with the existing goal
    goalReminderEdit.addEventListener('click', () => {
        closeGoalReminderPopup();
        // Show the dashboard first so the edit-goal popup has the right
        // context, then open the edit popup
        showDashboard();
        setTimeout(() => openEditGoalPopup({ trigger: goalReminderEdit }), 100);
    });

    // New — open the standalone goal dialog in replace mode. The existing
    // goal, its course and its caches stay in place until the new goal
    // actually saves: the form's submit raises the plan-change warning, and
    // applyEditedGoal does the old-goal cleanup — so nothing is discarded by
    // opening the dialog, and backing out loses nothing.
    function startNewGoalFlow() {
        closeGoalReminderPopup();
        // The dashboard sits behind the dialog — the goal being replaced
        // stays visible there until the save lands.
        showDashboard();
        openEditGoalPopup({ mode: 'replace', trigger: goalReminderNew });
    }

    // No pre-warning on the click itself — the goal form's own submit raises
    // the plan-change confirmation once, at the moment the change is made.
    goalReminderNew.addEventListener('click', startNewGoalFlow);

    // Run without a goal — the same opt-out the onboarding screen offers,
    // here from the welcome-back reminder. A live plan still gets the change
    // confirmation first; the save itself locks the popup while it runs.
    const goalReminderNoGoal = $('#pacey-goal-reminder-nogoal');
    if (goalReminderNoGoal) {
        goalReminderNoGoal.addEventListener('click', () => {
            const run = () => saveNoGoalMode({
                modal: goalReminderPopup,
                errorEl: $('#pacey-goal-reminder-nogoal-error'),
                closeModal: closeGoalReminderPopup,
            });
            if (planChangeWarning()) {
                openGoalChangeConfirm(run, true);
                return;
            }
            run();
        });
    }

    // Close on close button, overlay click, or Escape
    goalReminderClose.addEventListener('click', closeGoalReminderPopup);
    goalReminderPopup.addEventListener('click', (e) => {
        if (e.target === goalReminderPopup && !noGoalSavePending) closeGoalReminderPopup();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && goalReminderPopup && !goalReminderPopup.hidden && !noGoalSavePending) {
            closeGoalReminderPopup();
        }
    });

    // =========================================================================
    // Goal change confirmation — guards the paths that replace a goal while a
    // plan is still being followed, so the plan is never discarded silently.
    // =========================================================================

    const goalChangeConfirm = $('#pacey-goal-change-confirm');
    const goalChangeConfirmClose = $('#pacey-goal-change-close');
    const goalChangeKeep = $('#pacey-goal-change-keep');
    const goalChangeProceed = $('#pacey-goal-change-proceed');
    const goalChangeBody = $('#pacey-goal-change-body');
    // The action to run if the runner goes ahead — set by openGoalChangeConfirm.
    let goalChangeConfirmAction = null;

    // Whether replacing the goal would throw away a plan the runner is still
    // following. Null when there is nothing to lose: no goal, race day already
    // past (the block is over), or no plan built for it yet.
    function planChangeWarning() {
        if (!raceGoal || !raceGoal.race_date) return null;
        const raceDay = String(raceGoal.race_date).slice(0, 10);
        if (raceDay <= localDateIso()) return null;
        if (!(coachPlanData || readCoachCache())) return null;
        return {
            name: raceGoal.race_name || goalTypeLabel(raceGoal) || tr('your race'),
            date: formatReviewDate(raceDay),
            // Workouts already pushed to Garmin are not ours to remove, so the
            // prompt says so only when some exist.
            synced: coachSyncedDates.size,
        };
    }

    function openGoalChangeConfirm(onConfirm, toNoGoal = false) {
        if (!goalChangeConfirm) { onConfirm(); return; }
        const warning = planChangeWarning();
        if (!warning) { onConfirm(); return; }
        goalChangeConfirmAction = onConfirm;
        if (goalChangeBody) {
            goalChangeBody.innerHTML = `
                <p class="pacey-goal-change-lead">${warning.date
                    ? tr("You're still training toward <strong>{race}</strong> on {date}.", { race: escapeHtml(warning.name), date: escapeHtml(warning.date) })
                    : tr("You're still training toward <strong>{race}</strong>.", { race: escapeHtml(warning.name) })}</p>
                ${toNoGoal
                    ? `<p class="pacey-goal-change-note">${tr('Running without a goal discards the plan built for that race. Completed races stay in Past races.')}</p>`
                    : `<p class="pacey-goal-change-note">${tr('Changing your goal discards the plan built for that race and rebuilds it for the new one.')}</p>`}
                ${warning.synced ? `<p class="pacey-goal-change-note">${tr('Workouts you have already sent to Garmin stay on your watch — remove them there if you do not want them.')}</p>` : ''}
            `;
        }
        goalChangeConfirm.hidden = false;
        if (goalChangeKeep) goalChangeKeep.focus();
    }

    function closeGoalChangeConfirm() {
        if (goalChangeConfirm) goalChangeConfirm.hidden = true;
        goalChangeConfirmAction = null;
    }

    if (goalChangeConfirmClose) goalChangeConfirmClose.addEventListener('click', closeGoalChangeConfirm);
    if (goalChangeKeep) goalChangeKeep.addEventListener('click', closeGoalChangeConfirm);
    if (goalChangeProceed) goalChangeProceed.addEventListener('click', () => {
        // Capture before closing — closing clears the stored action.
        const action = goalChangeConfirmAction;
        closeGoalChangeConfirm();
        if (action) action();
    });
    if (goalChangeConfirm) {
        goalChangeConfirm.addEventListener('click', (e) => {
            if (e.target === goalChangeConfirm) closeGoalChangeConfirm();
        });
    }

    // =========================================================================
    // Settings button — opens the login modal for Garmin connection
    // (Also handles logout if already connected)
    // =========================================================================

    // =========================================================================
    // Settings popup — shows Garmin account details, language (disabled), logout
    // =========================================================================
    const settingsPopup = $('#pacey-settings-popup');
    const settingsPopupClose = $('#pacey-settings-popup-close');
    const settingsLogoutBtn = $('#pacey-settings-logout-btn');
    const settingsDeleteBtn = $('#pacey-settings-delete-btn');

    // Which session the panel's account fields were last filled for
    let settingsAccountToken = '';

    // Account details come from check-session, after the panel is already up.
    async function loadSettingsAccount() {
        const token = sessionToken;
        try {
            const resp = await apiCall('GET', 'check-session');
            const data = await resp.json();
            // A reply for a session since signed out must not fill the panel
            if (token !== sessionToken || !data.valid) return;
            settingsAccountToken = token;
            $('#pacey-settings-name').textContent = data.full_name || data.display_name || '--';
            $('#pacey-settings-email').textContent = data.email || '--';
            $('#pacey-settings-device').textContent = data.device_name || '--';
        } catch (e) {
            // Fallback to cached data
            if (token !== sessionToken) return;
            $('#pacey-settings-name').textContent = displayName || '--';
            $('#pacey-settings-email').textContent = '--';
            $('#pacey-settings-device').textContent = '--';
        }
    }

    function openSettingsPopup(trigger) {
        // Only a signed-in real account has data of its own to delete.
        settingsDeleteBtn.hidden = !(sessionToken && sessionToken !== 'demo');
        if (sessionToken && sessionToken !== 'demo') {
            // Placeholders only until this session's details have been seen once
            if (settingsAccountToken !== sessionToken) {
                $('#pacey-settings-name').textContent = displayName || '--';
                $('#pacey-settings-email').textContent = '--';
                $('#pacey-settings-device').textContent = '--';
            }
            loadSettingsAccount();
            // Real session — show disconnect button
            settingsLogoutBtn.textContent = tr('Disconnect Garmin');
            settingsLogoutBtn.className = 'pacey-btn pacey-btn-danger';
        } else {
            settingsAccountToken = '';
            // Demo mode — show placeholder + connect button. Assign a
            // realistic Garmin device (Forerunner 165) rather than a
            // "Demo Device" label so the settings read naturally.
            $('#pacey-settings-name').textContent = tr('Demo Runner');
            $('#pacey-settings-email').textContent = 'demo@example.com';
            $('#pacey-settings-device').textContent = 'Forerunner 165';
            settingsLogoutBtn.textContent = tr('Connect Garmin');
            settingsLogoutBtn.className = 'pacey-btn pacey-btn-primary';
        }

        // Populate the mobile profile section — mirrors the sidebar's
        // avatar, display name, race goal, and edit button. Only visible
        // on mobile where the sidebar is hidden.
        const settingsAvatar = $('#pacey-settings-avatar');
        const settingsProfileName = $('#pacey-settings-profile-name');
        const settingsProfileGoal = $('#pacey-settings-profile-goal');
        if (settingsAvatar) {
            // Copy the same avatar content as the sidebar
            if (profileImageUrl) {
                settingsAvatar.innerHTML = `<img src="${escapeHtml(profileImageUrl)}" alt="${escapeHtml(tr(displayName || 'Runner'))}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"/><span class="pacey-avatar-initials" style="display:none">${escapeHtml(getInitials(displayName))}</span>`;
            } else {
                const initials = getInitials(displayName);
                if (initials && !window.__demoMode) {
                    settingsAvatar.innerHTML = `<span class="pacey-avatar-initials">${escapeHtml(initials)}</span>`;
                } else {
                    // Lucide "user" icon — profile placeholder
                    settingsAvatar.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
                }
            }
        }
        if (settingsProfileName) {
            settingsProfileName.textContent = tr(displayName || 'Demo Runner');
        }
        if (settingsProfileGoal && raceGoal) {
            settingsProfileGoal.textContent = `${goalTypeLabel(raceGoal)} — ${raceGoal.time_target}`;
        } else if (settingsProfileGoal) {
            // Explicit no-goal still says so plainly — an empty goal line
            // would read as a load failure rather than a choice.
            settingsProfileGoal.textContent = isNoGoalMode() ? tr('No race goal') : '';
        }

        // Focus management: store the triggering element and move focus
        // to the close button so keyboard users can dismiss the panel
        settingsPopupTrigger = trigger || settingsBtn;
        // Cancel any in-flight close so a quick re-open isn't hidden mid-way
        if (settingsCloseTimer) { clearTimeout(settingsCloseTimer); settingsCloseTimer = null; }
        settingsPopup.hidden = false;
        // Add the open class on the next frame so the entrance transition runs
        // from the closed state (removing and re-adding it in the same frame
        // would skip the animation).
        requestAnimationFrame(() => settingsPopup.classList.add('pacey-settings-popup--open'));
        settingsPopupClose.focus();
    }

    let settingsCloseTimer = null;

    // Close the panel: the exit transition runs first (fade + scale on desktop,
    // slide-down on mobile), then the element is hidden.
    function closeSettingsPopup() {
        if (!settingsPopup.classList.contains('pacey-settings-popup--open')) return;
        settingsPopup.classList.remove('pacey-settings-popup--open');
        // Return focus to the trigger while the panel is still on screen, so
        // focus never lands on a hidden element.
        if (settingsPopupTrigger) settingsPopupTrigger.focus({ preventScroll: true });
        settingsCloseTimer = setTimeout(() => {
            settingsPopup.hidden = true;
            settingsCloseTimer = null;
        }, 320);
    }

    let settingsPopupTrigger = null;

    // The open class is the source of truth for "is it open" — the element
    // stays visible during the exit transition, so `hidden` alone is not enough.
    const isSettingsPopupOpen = () => settingsPopup.classList.contains('pacey-settings-popup--open');

    // The settings button toggles the panel: open when closed, close when it
    // is already open (so a second tap dismisses it).
    settingsBtn.addEventListener('click', () => {
        if (isSettingsPopupOpen()) closeSettingsPopup();
        else openSettingsPopup(settingsBtn);
    });
    settingsPopupClose.addEventListener('click', closeSettingsPopup);
    // Tapping the scrim closes the mobile bottom sheet. On desktop the popup is
    // pointer-events:none, so this only fires for the card itself.
    settingsPopup.addEventListener('click', (e) => {
        // A no-goal save owns the panel until it resolves — dismissal waits.
        if (e.target === settingsPopup && !noGoalSavePending) closeSettingsPopup();
    });
    // Close when clicking anywhere outside the panel. On desktop the popup is
    // not a full-screen overlay, so this needs a document-level listener rather
    // than a click on the popup. The two trigger buttons are exempt so their
    // own click can toggle.
    document.addEventListener('click', (e) => {
        if (!isSettingsPopupOpen() || noGoalSavePending) return;
        if (settingsPopup.contains(e.target)) return;
        if (e.target.closest('[aria-modal="true"]')) return;
        if (settingsBtn.contains(e.target)) return;
        const tabBtn = document.getElementById('pacey-tab-settings');
        if (tabBtn && tabBtn.contains(e.target)) return;
        closeSettingsPopup();
    });
    // Close on Escape key — matches the login modal and metric popup behavior
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && isSettingsPopupOpen() && !noGoalSavePending) closeSettingsPopup();
    });

    // Edit-goal popup Escape key handler
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !editGoalPopup.hidden && !editGoalSavePending && !noGoalSavePending) closeEditGoalPopup();
    });

    // =========================================================================
    // Add to Home Screen — instructional prompt
    // =========================================================================
    // There is no programmatic install API on iOS, and Android's own prompt is
    // not dependable, so this is an education modal: it teaches the manual
    // "Add to Home Screen" gesture. It shows once (remembered in localStorage)
    // and is always reachable from Settings, so a dismissal never loses the
    // instruction. Desktop is skipped (different affordance), and it never
    // appears once the app is already running standalone.
    // =========================================================================

    const A2HS_SEEN_KEY = 'pacey_a2hs_seen';
    const FIRST_SEEN_KEY = 'pacey_first_seen_at';
    // Dwell before the prompt appears — the first value moment should land
    // first, and out-of-context prompts get dismissed on reflex. Returning
    // users have already shown interest, so they wait less.
    const A2HS_DWELL_FIRST_MS = 60 * 1000;
    const A2HS_DWELL_RETURNING_MS = 20 * 1000;

    const a2hsModal = $('#pacey-a2hs-modal');
    const a2hsClose = $('#pacey-a2hs-close');
    const a2hsDone = $('#pacey-a2hs-done');
    const a2hsPlatformIos = $('#pacey-a2hs-ios');
    const a2hsPlatformAndroid = $('#pacey-a2hs-android');
    const a2hsNote = $('#pacey-a2hs-note');
    const a2hsSettingsBtn = $('#pacey-settings-install-btn');
    let a2hsTrigger = null;

    // iPadOS 13+ reports itself as "Macintosh" but is touch-capable, so the
    // platform string alone would misclassify it as desktop.
    function isIOSDevice() {
        return /iPad|iPhone|iPod/.test(navigator.userAgent)
            || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    }
    function isAndroidDevice() {
        return /Android/i.test(navigator.userAgent);
    }
    function isMobileDevice() {
        return isIOSDevice() || isAndroidDevice()
            || (/Mobi/i.test(navigator.userAgent) && navigator.maxTouchPoints > 0);
    }
    // In-app browsers (Instagram, Facebook, WhatsApp, TikTok, etc.) don't offer
    // "Add to Home Screen" at all, so the steps below would be wrong there.
    function isInAppBrowser() {
        return /FBAN|FBAV|FB_IAB|Instagram|Line\/|WhatsApp|Twitter|TikTok|Snapchat|Pinterest|MicroMessenger|GSA\//i
            .test(navigator.userAgent || '');
    }

    function openA2HSModal(trigger) {
        if (!a2hsModal) return;
        a2hsTrigger = trigger || null;
        // Show the matching platform's steps. When the platform can't be
        // identified (desktop, or an unknown browser) show BOTH, so the
        // guidance is complete and the two are clearly separated.
        const ios = isIOSDevice();
        const android = isAndroidDevice();
        const known = ios || android;
        if (a2hsPlatformIos) a2hsPlatformIos.hidden = known ? !ios : false;
        if (a2hsPlatformAndroid) a2hsPlatformAndroid.hidden = known ? !android : false;
        if (a2hsNote) {
            if (isInAppBrowser()) {
                a2hsNote.textContent = tr('Looks like you are in an in-app browser. Open this page in Safari (iPhone) or Chrome (Android) first — the "Add to Home Screen" option only appears there.');
                a2hsNote.hidden = false;
            } else {
                a2hsNote.hidden = true;
            }
        }
        a2hsModal.hidden = false;
        if (a2hsDone) a2hsDone.focus();
    }

    // Dismissing remembers it, so the prompt never nags. The Settings row
    // reopens it without clearing the flag — an explicit request is always fine.
    function closeA2HSModal(markSeen = true) {
        if (!a2hsModal) return;
        a2hsModal.hidden = true;
        if (markSeen) {
            try { localStorage.setItem(A2HS_SEEN_KEY, String(Date.now())); } catch (e) { /* ignore */ }
        }
        if (a2hsTrigger) a2hsTrigger.focus({ preventScroll: true });
    }

    if (a2hsClose) a2hsClose.addEventListener('click', () => closeA2HSModal(true));
    if (a2hsDone) a2hsDone.addEventListener('click', () => closeA2HSModal(true));
    if (a2hsModal) a2hsModal.addEventListener('click', (e) => {
        if (e.target === a2hsModal) closeA2HSModal(true);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && a2hsModal && !a2hsModal.hidden) closeA2HSModal(true);
    });
    // Permanent entry point in Settings.
    if (a2hsSettingsBtn) a2hsSettingsBtn.addEventListener('click', () => {
        closeSettingsPopup();
        openA2HSModal(a2hsSettingsBtn);
    });

    // First-time detection: the marker is written on the very first load, so a
    // returning user is anyone whose browser already carried it before now.
    let isFirstVisit = false;
    try {
        if (!localStorage.getItem(FIRST_SEEN_KEY)) {
            localStorage.setItem(FIRST_SEEN_KEY, String(Date.now()));
            isFirstVisit = true;
        }
    } catch (e) { isFirstVisit = true; }

    // Schedule the one-time prompt. Called once the dashboard's real data has
    // loaded, so the runner has reached the value before being asked.
    let a2hsTimer = null;
    function maybeScheduleA2HS() {
        if (!a2hsModal || a2hsTimer) return;
        if (isStandalone) return;                        // already added — nothing to teach
        if (!isMobileDevice()) return;                   // desktop uses a different affordance
        try { if (localStorage.getItem(A2HS_SEEN_KEY)) return; } catch (e) { /* ignore */ }
        const dwell = isFirstVisit ? A2HS_DWELL_FIRST_MS : A2HS_DWELL_RETURNING_MS;
        a2hsTimer = setTimeout(() => {
            a2hsTimer = null;
            if (isStandalone) return;
            try { if (localStorage.getItem(A2HS_SEEN_KEY)) return; } catch (e) { /* ignore */ }
            if (a2hsModal.hidden) openA2HSModal(null);
        }, dwell);
    }

    // =========================================================================
    // Coach chat — a floating button that grows into a conversation
    // =========================================================================
    //
    // The server knows the goal, the runs and the plan, and looks runs up. It
    // keeps no chat, so the message travels with the last few before it and,
    // after "Ask more" on a run, that run. See api/lib/_coach_chat.py.

    const chatFab = $('#pacey-chat-fab');
    const chatPopup = $('#pacey-chat-popup');
    const chatPopupClose = $('#pacey-chat-popup-close');
    const chatList = $('#pacey-chat-list');
    const chatSuggestions = $('#pacey-chat-suggestions');
    const chatForm = $('#pacey-chat-form');
    const chatAbout = $('#pacey-chat-about');
    const chatInput = $('#pacey-chat-input');
    const chatSend = $('#pacey-chat-send');
    const chatStatus = $('#pacey-chat-status');
    const chatPhone = window.matchMedia('(max-width: 48rem)');
    let chatPopupOpen = false;

    // pending: the message being answered. failed: the one that was not, kept so
    // it can be sent again.
    const newChat = (messages = [], failed = null) => ({ messages, pending: null, failed, about: null });

    // The chat lives in this tab's session storage and nowhere else: it outlasts
    // the page's own reloads (coming back after a while, pulling to refresh) and
    // is gone once Pacey is closed.
    const CHAT_KEY = 'pacey_chat';
    const CHAT_LIMIT = 60;    // messages kept
    const CHAT_SENT = 10;     // of them, sent with a new one (HISTORY_MESSAGES on the server)
    const chatOwner = () => { try { return localStorage.getItem('pacey_session_token'); } catch (err) { return null; } };
    function keepChat() {
        const { messages, pending, failed } = chat;
        const asked = pending || failed;
        try {
            sessionStorage.setItem(CHAT_KEY, JSON.stringify({ owner: chatOwner(), messages, unanswered: asked && { text: asked.text, about: asked.about } }));
        } catch (err) { /* full or blocked: it lasts until the page reloads */ }
    }
    // A message the coach was still answering when the page went can be sent again.
    function keptChat() {
        try {
            const kept = JSON.parse(sessionStorage.getItem(CHAT_KEY));
            // Someone else may have signed in from another tab.
            if (kept.owner === chatOwner()) return newChat(kept.messages, kept.unanswered || null);
        } catch (err) { /* none yet */ }
        return newChat();
    }
    let chat = keptChat();

    // Older runs come up in a chat, so another year is named.
    function chatRunDate(iso) {
        const date = parseDate(iso);
        if (isNaN(date)) return '';
        const year = date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' };
        return date.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric', ...year });
    }

    // A run can be opened when the list has it, or can still load further back.
    const chatRunOpens = (run) => activitiesOffset != null
        || fullActivitiesLoaded.some(a => String(a.id) === String(run.id));
    const chatRunTarget = (run) => ` data-chat-run="${escapeHtml(run.id)}" data-chat-run-start="${escapeHtml(run.start_time || '')}"`;

    function chatRunFigures(run) {
        const figures = [`${run.distance} km`];
        // A trail run's pace says little, so its time stands in.
        if (isTrailActivity(run)) figures.push(formatDuration(run.duration));
        else if (run.avg_pace) figures.push(`${formatPace(run.avg_pace)}/km`);
        if (run.avg_hr) figures.push(`${Math.round(run.avg_hr)} bpm`);
        return escapeHtml(figures.join(' · '));
    }

    // One run under a message. It opens the run's row in Activities.
    function chatRunHtml(run) {
        const inner = `<span class="pacey-chat-run-name">${escapeHtml(run.name || tr('Run'))}</span>`
            + `<span class="pacey-chat-run-date">${escapeHtml(chatRunDate(run.start_time))}</span>`
            + `<span class="pacey-chat-run-figures">${chatRunFigures(run)}</span>`;
        return chatRunOpens(run)
            ? `<button class="pacey-chat-run" type="button"${chatRunTarget(run)}>${inner}</button>`
            : `<div class="pacey-chat-run">${inner}</div>`;
    }

    // The figures above an answer that compares runs. The server works them out
    // and leaves out a difference too small to mean anything.
    function chatKeyFiguresHtml({ pace, heart_rate: beats }) {
        const figures = [];
        if (pace) figures.push([tr('{n} s/km', { n: Math.abs(pace) }), pace < 0 ? tr('faster pace') : tr('slower pace')]);
        if (beats) figures.push([tr('{n} beats', { n: Math.abs(beats) }), beats < 0 ? tr('lower heart rate') : tr('higher heart rate')]);
        return figures.length ? '<div class="pacey-chat-figures">' + figures.map(([value, label]) =>
            `<p class="pacey-chat-figure"><span class="pacey-chat-figure-value">${escapeHtml(value)}</span> ${escapeHtml(label)}</p>`).join('') + '</div>' : '';
    }

    // The runs of a comparison, the one asked about first.
    function chatTableHtml({ runs, focus, work_laps: workLaps }) {
        // Terrain sets a trail run's pace, so trail runs show their time.
        const trail = runs.every(isTrailActivity);
        const rows = runs.map(run => {
            const asked = focus != null && String(run.id) === String(focus);
            const date = escapeHtml(chatRunDate(run.start_time));
            const name = escapeHtml(run.name || tr('Run'));
            const label = asked ? `${tr('This run')}<span class="pacey-sr-only"> ${name} ${date}</span>` : `${date}<span class="pacey-sr-only"> ${name}</span>`;
            const opens = chatRunOpens(run);
            const pace = trail ? formatDuration(run.duration) : run.avg_pace && !isTrailActivity(run) ? formatPace(run.avg_pace) : '--';
            // The whole row can be pressed; its button is for the keyboard.
            return `<tr class="${asked ? 'pacey-chat-table-asked' : ''}"${opens ? chatRunTarget(run) : ''}>`
                + `<th scope="row">${opens ? `<button class="pacey-chat-table-run" type="button">${label}</button>` : label}</th>`
                + `<td>${escapeHtml(run.distance)}</td><td>${escapeHtml(pace)}</td><td>${run.avg_hr ? Math.round(run.avg_hr) : '--'}</td></tr>`;
        }).join('');
        return `<table class="pacey-chat-table"><thead><tr><th scope="col">${tr('Run')}</th><th scope="col">km</th>`
            + `<th scope="col">${trail ? tr('Time') : tr('Pace')}</th><th scope="col">${tr('HR')}</th></tr></thead><tbody>${rows}</tbody></table>`
            + (workLaps ? `<p class="pacey-chat-table-note">${tr('Interval paces count the work laps only.')}</p>` : '');
    }

    function chatMessageHtml(message) {
        const compared = message.comparison;
        const mine = message.role === 'runner';
        const text = String(message.text || '');
        // The coach writes paragraphs; the runner's own line breaks are kept.
        const body = mine
            ? `<p class="pacey-chat-text">${escapeHtml(text)}</p>`
            : text.split(/\n+/).filter(Boolean).map(p => `<p class="pacey-chat-text">${escapeHtml(coach(p))}</p>`).join('');
        const runs = compared ? '' : (message.runs || []).map(chatRunHtml).join('');
        return `<div class="pacey-chat-message pacey-chat-message--${mine ? 'runner' : 'coach'}">`
            + `<span class="pacey-sr-only">${mine ? tr('You:') : tr('Coach:')}</span>`
            + (compared ? chatKeyFiguresHtml(compared) + body + chatTableHtml(compared) : body) + (runs ? `<div class="pacey-chat-runs">${runs}</div>` : '') + '</div>';
    }

    function chatQuestions() {
        // Its insight has already said how the run went.
        if (chat.about) return [tr('Compare it with similar runs'), tr('What should my next run be?')];
        const raced = raceGoal && (raceGoal.race_result || (raceGoal.race_date && raceGoal.race_date < localDateIso()));
        const first = raced ? tr('How did my race go?')
            : raceGoal ? tr('Am I on track for my goal?')
                : tr('Is my fitness improving?');
        return [first, tr('How did my last run go?'), tr('Compare my recent long runs')];
    }

    function renderChat() {
        const demo = window.__demoMode;
        const busy = !!chat.pending;
        let html = '';
        if (demo) {
            html = `<div class="pacey-chat-empty"><p class="pacey-chat-empty-text">${tr('Ask how your training is going, how one run went, or how similar runs compare. The coach needs your own runs for that.')}</p>`
                + `<button class="pacey-btn pacey-btn-primary" type="button" data-chat-connect>${tr('Connect Garmin')}</button></div>`;
        } else {
            if (!chat.messages.length && !busy && !chat.failed) {
                html = `<div class="pacey-chat-empty"><p class="pacey-chat-empty-text">${tr('Ask how your training is going, how one run went, or how similar runs compare.')}</p></div>`;
            }
            let day = '';
            chat.messages.forEach(message => {
                const when = message.at ? serverTime(message.at) : null;
                const on = when && !isNaN(when) ? when.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' }) : day;
                if (on !== day) html += `<p class="pacey-chat-day">${escapeHtml(on)}</p>`;
                day = on;
                html += chatMessageHtml(message);
            });
            const unanswered = chat.pending || chat.failed;
            if (unanswered) {
                html += chatMessageHtml({ role: 'runner', text: unanswered.text, runs: unanswered.about ? [unanswered.about] : [] });
            }
            if (busy) {
                html += `<div class="pacey-chat-message pacey-chat-message--coach"><p class="pacey-chat-text pacey-ai-insight-loading">${skeletonCopy(220)}</p></div>`;
            } else if (chat.failed) {
                // A limit says when to come back, so there is nothing to retry now.
                html += `<div class="pacey-chat-failed"><p class="pacey-chat-failed-text">${escapeHtml(chat.failed.message ? coach(chat.failed.message) : tr('The coach could not answer.'))}</p>`
                    + (chat.failed.message ? '' : `<button class="pacey-btn pacey-btn-secondary" type="button" data-chat-retry>${tr('Try again')}</button>`)
                    + '</div>';
            }
        }
        chatList.innerHTML = html;

        const asking = !demo && !busy && (chat.about || (!chat.messages.length && !chat.failed));
        chatSuggestions.hidden = !asking;
        chatSuggestions.innerHTML = asking
            ? chatQuestions().map(q => `<button class="pacey-chat-suggestion" type="button">${escapeHtml(q)}</button>`).join('') : '';

        chatAbout.hidden = !chat.about;
        chatAbout.innerHTML = chat.about
            ? `<div class="pacey-chat-about-text"><p class="pacey-chat-about-label">${tr('Asking about')}</p>`
                + `<p class="pacey-chat-about-run">${escapeHtml(tr('{name}, {date}', { name: chat.about.name || tr('Run'), date: chatRunDate(chat.about.start_time) }))}</p>`
                + `<p class="pacey-chat-about-figures">${chatRunFigures(chat.about)}</p></div>`
                + `<button class="pacey-chat-about-remove" type="button" aria-label="${tr('Ask about something else')}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>` : '';

        chatInput.placeholder = chat.about ? tr('Ask about this run') : tr('Ask about your running');

        chatForm.hidden = demo;
        chatSend.disabled = busy;
    }

    const scrollChatToEnd = () => { chatList.scrollTop = chatList.scrollHeight; };
    const coachParagraphs = (message) => String(message.text || '').split(/\n+/).filter(Boolean);

    // In Chinese, the coach's words need theirs. It is kept with the message, so
    // a reload does not ask for it again, and is saved nowhere else.
    async function readyChat(messages) {
        if (!siteLang.isZh) return;
        const said = messages.filter(message => message.role === 'coach');
        siteLang.add(Object.assign({}, ...said.map(message => message.zh)));
        await coachReady(said.map(coachParagraphs), false);
        said.forEach(message => {
            message.zh = Object.fromEntries(coachParagraphs(message)
                .map(p => [p.replace(/\s+/g, ' ').trim(), coach(p)]).filter(([en, zh]) => en !== zh.trim()));
        });
    }

    async function sendChatMessage(text, about = chat.about) {
        text = text.trim();
        if (!text || chat.pending || window.__demoMode) return;
        const mine = chat;
        mine.pending = { text, about };
        mine.failed = null;
        mine.about = null;
        keepChat();
        chatStatus.textContent = tr('The coach is looking at your runs.');
        renderChat();
        scrollChatToEnd();

        let answer = null;
        let limited = '';
        try {
            const resp = await apiCallWithAuthRetry('POST', 'coach-plan', {
                action: 'chat', message: text, today: localDateIso(), ...(about ? { activity: about } : {}),
                history: mine.messages.slice(-CHAT_SENT).map(({ role, text, runs, comparison }) => ({
                    role, text, runs, ...(comparison ? { comparison: { pace: comparison.pace, heart_rate: comparison.heart_rate } } : {}),
                })),
            });
            const data = await resp.json();
            if (resp.ok && data.message) answer = data.message;
            else limited = limitMessage(resp, data);
            await (answer ? readyChat([answer]) : coachReady([limited]));
        } catch (err) { /* offline or cut off: handled below */ }
        if (chat !== mine) return; // another account, or signed out
        mine.pending = null;
        if (answer) {
            mine.messages = [...mine.messages, { role: 'runner', text, at: answer.at, runs: about ? [about] : [] }, answer].slice(-CHAT_LIMIT);
        } else {
            mine.failed = { text, about, message: limited };
        }
        keepChat();
        renderChat();
        if (answer) {
            fadeInContent(chatList.lastElementChild);
            // A long answer is read from its top.
            const asked = chatList.lastElementChild.previousElementSibling;
            chatList.scrollTop = Math.min(asked.offsetTop - chatList.offsetTop, chatList.scrollHeight);
        } else {
            scrollChatToEnd();
        }
        chatStatus.textContent = answer
            ? coachParagraphs(answer).map(p => coach(p)).join(' ')
            : (limited ? coach(limited) : tr('The coach could not answer.'));
    }

    // The phone's keyboard covers the page without resizing it, so the card is
    // fitted to the part that is still visible.
    function fitChatToKeyboard() {
        const view = window.visualViewport;
        if (!view || view.scale > 1.01) return;
        const covered = chatPopupOpen ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
        const open = covered > 80;
        chatPopup.classList.toggle('pacey-chat-popup--typing', open);
        chatPopup.style.setProperty('--pacey-chat-covered', open ? `${covered}px` : '0px');
        chatPopup.style.setProperty('--pacey-chat-visible', open ? `${view.height}px` : '100dvh');
    }
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', fitChatToKeyboard);
        window.visualViewport.addEventListener('scroll', fitChatToKeyboard);
    }

    function growChatInput() {
        chatInput.style.height = 'auto';
        chatInput.style.height = `${chatInput.scrollHeight + chatInput.offsetHeight - chatInput.clientHeight}px`;
    }

    function openChatPopup() {
        chatFab.classList.add('pacey-chat-fab--hidden');
        chatPopup.inert = false;
        chatPopup.classList.add('pacey-chat-popup--open');
        chatPopupOpen = true;
        chatStatus.textContent = '';
        // Any Chinese still missing takes its place on screen as it arrives.
        if (!window.__demoMode) readyChat(chat.messages).then(() => { if (chat.messages.length) keepChat(); });
        renderChat();
        scrollChatToEnd();
        // Ready to type once the card has grown. On a phone that would bring the
        // keyboard up over the conversation, so pacey-overlays.js focuses Close.
        setTimeout(() => {
            if (chatPopupOpen && !chatPhone.matches && !chatForm.hidden) chatInput.focus({ preventScroll: true });
        }, 300);
    }

    // Shrink back into the button (.pacey-chat-popup times it). pacey-overlays.js
    // returns the focus.
    const CHAT_SHRINK_MS = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300;
    function closeChatPopup() {
        chatPopup.classList.remove('pacey-chat-popup--open');
        chatPopup.inert = true;
        chatPopupOpen = false;
        fitChatToKeyboard();
        chatFab.classList.remove('pacey-chat-fab--hidden');
    }

    function forgetChat() {
        chat = newChat();
        try { sessionStorage.removeItem(CHAT_KEY); } catch (err) { /* blocked: nothing was kept */ }
        chatInput.value = '';
        chatInput.style.height = '';
        chatStatus.textContent = '';
        if (chatPopupOpen) closeChatPopup();
        chatList.innerHTML = '';
    }

    chatFab.addEventListener('click', openChatPopup);
    chatPopupClose.addEventListener('click', closeChatPopup);

    chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (chatSend.disabled || !chatInput.value.trim()) return;
        const text = chatInput.value;
        chatInput.value = '';
        growChatInput();
        sendChatMessage(text);
    });
    chatInput.addEventListener('input', growChatInput);
    // Enter sends and Shift+Enter starts a new line. Not while an input method
    // is still choosing characters, where Enter accepts the choice.
    chatInput.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        chatForm.requestSubmit();
    });

    chatPopup.addEventListener('click', (e) => {
        const hit = (selector) => e.target.closest(selector);
        // The pressed control is about to be redrawn away, so the focus moves on.
        if (hit('.pacey-chat-suggestion')) {
            sendChatMessage(hit('.pacey-chat-suggestion').textContent);
            chatList.focus({ preventScroll: true });
        } else if (hit('[data-chat-retry]')) {
            const { text, about } = chat.failed;
            sendChatMessage(text, about);
            chatList.focus({ preventScroll: true });
        } else if (hit('.pacey-chat-about-remove')) {
            chat.about = null;
            renderChat();
            chatInput.focus({ preventScroll: true });
        } else if (hit('[data-chat-run]')) {
            // The card shrinks into its button first, so the jump to the run and
            // its mark are both seen.
            const { chatRun, chatRunStart } = hit('[data-chat-run]').dataset;
            closeChatPopup();
            setTimeout(() => navigateToActivity(chatRun, chatRunStart), CHAT_SHRINK_MS);
        } else if (hit('[data-chat-connect]')) {
            closeChatPopup();
            openLoginModal();
        }
    });

    // "Ask more", under a run's insight in Activities. The list is redrawn
    // often, so its buttons are handled here rather than bound.
    document.addEventListener('click', (e) => {
        const ask = e.target.closest('[data-ask-coach]');
        if (ask) {
            const run = activityById.get(ask.getAttribute('data-ask-coach'));
            if (!run) return;
            // The demo has no coach to hand the run to.
            if (!window.__demoMode) chat.about = run;
            chat.failed = null;
            openChatPopup();
            return;
        }
        if (!chatPopupOpen) return;
        // The path is the one at the time of the click: a control inside the
        // chat may have been redrawn away since.
        const path = e.composedPath();
        if (path.includes(chatPopup) || path.includes(chatFab)) return;
        if (e.target.closest('[aria-modal="true"]')) return;
        closeChatPopup();
    });

    // Settings popup action button — disconnect if logged in, connect if demo
    settingsLogoutBtn.addEventListener('click', () => {
        if (sessionToken && sessionToken !== 'demo') {
            openDisconnectConfirm();
        } else {
            closeSettingsPopup();
            openLoginModal();
        }
    });

    // =========================================================================
    // Disconnect Garmin confirmation
    // =========================================================================
    const disconnectConfirm = $('#pacey-disconnect-confirm');
    const disconnectKeep = $('#pacey-disconnect-keep');

    function openDisconnectConfirm() {
        closeSettingsPopup();
        disconnectConfirm.hidden = false;
        disconnectKeep.focus();
    }

    function closeDisconnectConfirm() {
        disconnectConfirm.hidden = true;
        if (settingsPopupTrigger) settingsPopupTrigger.focus({ preventScroll: true });
    }

    $('#pacey-disconnect-close').addEventListener('click', closeDisconnectConfirm);
    disconnectKeep.addEventListener('click', closeDisconnectConfirm);
    disconnectConfirm.addEventListener('click', (e) => {
        if (e.target === disconnectConfirm) closeDisconnectConfirm();
    });
    $('#pacey-disconnect-proceed').addEventListener('click', () => {
        closeDisconnectConfirm();
        logout();
    });

    // =========================================================================
    // Delete my data — same dialog shape as the goal change confirmation.
    // =========================================================================
    const deleteDataConfirm = $('#pacey-delete-data-confirm');
    const deleteDataClose = $('#pacey-delete-data-close');
    const deleteDataKeep = $('#pacey-delete-data-keep');
    const deleteDataProceed = $('#pacey-delete-data-proceed');
    const deleteDataError = $('#pacey-delete-data-error');
    let deleteDataPending = false;

    function openDeleteDataConfirm() {
        closeSettingsPopup();
        deleteDataError.hidden = true;
        deleteDataConfirm.hidden = false;
        deleteDataKeep.focus();
    }

    function closeDeleteDataConfirm() {
        if (deleteDataPending) return;
        deleteDataConfirm.hidden = true;
        if (settingsPopupTrigger) settingsPopupTrigger.focus({ preventScroll: true });
    }

    // Erase the account's data on the server, then everything of it kept in
    // this browser. Nothing local is touched unless the server confirms.
    async function deletePaceyData() {
        const resp = await apiCall('DELETE', 'check-session?all=1');
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.deleted !== true) return limitMessage(resp, data) || "Couldn't delete your data. Please try again.";
        clearLocalSession();
        return '';
    }

    settingsDeleteBtn.addEventListener('click', openDeleteDataConfirm);
    deleteDataClose.addEventListener('click', closeDeleteDataConfirm);
    deleteDataKeep.addEventListener('click', closeDeleteDataConfirm);
    deleteDataConfirm.addEventListener('click', (e) => {
        if (e.target === deleteDataConfirm) closeDeleteDataConfirm();
    });
    deleteDataProceed.addEventListener('click', async () => {
        if (deleteDataPending) return;
        deleteDataPending = true;
        deleteDataError.hidden = true;
        setModalControlsDisabled(deleteDataConfirm, true);
        setButtonLoading(deleteDataProceed, true);
        let failure;
        try {
            failure = await deletePaceyData();
        } catch (err) {
            failure = 'Network error. Please try again.';
        }
        deleteDataPending = false;
        setModalControlsDisabled(deleteDataConfirm, false);
        setButtonLoading(deleteDataProceed, false);
        if (failure) {
            deleteDataError.textContent = coach(failure);
            deleteDataError.hidden = false;
            deleteDataKeep.focus();
        } else {
            closeDeleteDataConfirm();
        }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !deleteDataConfirm.hidden) closeDeleteDataConfirm();
    });

    // Mobile tab bar settings button — mirrors the sidebar settings button,
    // including the toggle behaviour (a second tap closes the panel).
    const tabSettingsBtn = $('#pacey-tab-settings');
    if (tabSettingsBtn) {
        tabSettingsBtn.addEventListener('click', (e) => {
            e.preventDefault();
            if (isSettingsPopupOpen()) closeSettingsPopup();
            else openSettingsPopup(tabSettingsBtn);
        });
    }

    // Demo CTA buttons — open the login modal to connect Garmin
    const demoBannerCta = $('#pacey-demo-banner-cta');
    const demoBannerSlimCta = $('#pacey-demo-banner-slim-cta');
    const demoPageCtaBtn = $('#pacey-demo-cta-btn');
    if (demoBannerCta) demoBannerCta.addEventListener('click', openLoginModal);
    // Slim pill "Connect" link — same behaviour as the full banner CTA
    if (demoBannerSlimCta) demoBannerSlimCta.addEventListener('click', openLoginModal);
    if (demoPageCtaBtn) demoPageCtaBtn.addEventListener('click', openLoginModal);

    // "Show more" button on the overview page — navigates to the full
    // activities page, which opens at the top on the most recent runs.
    const showMoreActivitiesBtn = $('#pacey-show-more-activities');
    if (showMoreActivitiesBtn) {
        showMoreActivitiesBtn.addEventListener('click', () => goToPage('activities'));
    }

    // "Load more" button on the activities page — fetches the next batch
    // of activities from the API and appends them to the list
    const loadMoreActivitiesBtn = $('#pacey-load-more-activities');
    if (loadMoreActivitiesBtn) {
        loadMoreActivitiesBtn.addEventListener('click', loadMoreActivities);
    }

    // Dismiss the radar external HTML tooltip when clicking outside the
    // radar canvas or the tooltip itself — matches the behavior the user
    // expects from the previous canvas tooltip which stayed until clicking away
    document.addEventListener('click', (e) => {
        const tooltipEl = document.getElementById('pacey-radar-tooltip');
        if (!tooltipEl || tooltipEl.style.opacity === '0') return;
        // If the click was inside the tooltip (e.g. on the link), don't dismiss
        if (tooltipEl.contains(e.target)) return;
        // If the click was on a radar canvas, don't dismiss — the chart's
        // own click handler will update the tooltip
        if (e.target.classList && e.target.classList.contains('pacey-radar-chart')) return;
        // Otherwise hide the tooltip
        tooltipEl.style.opacity = 0;
    });

    // Logout function — shared between settings and session expiry
    async function logout() {
        try { await apiCall('DELETE', 'check-session'); } catch (err) {}
        clearLocalSession();
    }

    // Remove everything this browser holds for the signed-in account, so the
    // next runner to sign in here never sees it. Theme and install-prompt
    // markers belong to the browser and stay.
    function clearAccountStorage() {
        if (demoEphemeral) return;
        [
            'pacey_session_token', 'pacey_race_goal', 'pacey_display_name',
            'pacey_profile_image_url', 'pacey_goal_mode', 'pacey_pace_reference',
            'pacey_race_recap_v1', 'pacey_race_history_v1', 'pacey_course_v1',
            'pacey_metrics_cache_v3', 'pacey_mileage_cache_v3',
            'pacey_ai_radar_cache_v3', 'pacey_coach_plan_cache_v5', 'pacey_coach_prefs', 'pacey_coach_zh', 'pacey_coach_zh_v2',
        ].forEach(key => localStorage.removeItem(key));
    }

    // The same for what is held in memory.
    function forgetAccountState() {
        coachPrefs = readCoachPrefs();
        pastRaces = null;
        clearPastRaceSelection();
        activityInsights.clear();
        forgetChat();
        fullActivitiesLoaded = [];
        activitiesOffset = null;
    }

    // Forget the signed-in account in this browser and return to the demo.
    function clearLocalSession() {
        sessionToken = ''; displayName = 'Demo Runner'; raceGoal = null; profileImageUrl = '';
        courseAuthConfirmed = false;
        if (mileageChart) { mileageChart.destroy(); mileageChart = null; }
        radarCharts.forEach(c => c.destroy()); radarCharts = [];
        if (paceDistChart) { paceDistChart.destroy(); paceDistChart = null; }
        if (hrPaceScatter) { hrPaceScatter.destroy(); hrPaceScatter = null; }
        clearBodyTrends();
        // Reset stored chart data so theme-toggle doesn't re-render stale charts
        lastMileageWeeks = null;
        lastRadarData = null;
        lastPaceDistActivities = null;
        lastHrPaceActivities = null;
        // Reset coach plan state so the Plan page loads fresh after re-login
        cancelCoachBuild();
        coachLoaded = false;
        coachLoadedWeekKey = '';
        coachPlanData = null;
        coachEditingDate = null;
        coachSyncedDates.clear();
        // Clear all cached session data so the next load starts fresh —
        // unless this is an ephemeral demo, where none of it is ours.
        clearAccountStorage();
        forgetAccountState();
        // The no-goal tombstone is account state — it follows the account,
        // not the browser, so it is re-read on the next login rather than
        // kept here.
        setGoalMode('');
        // The pace reference is account state too — the next session can be
        // a different runner whose baseline must come from the server.
        setPaceReference(null);
        // The account itself changed — a suggestions response loaded for the
        // previous one must never paint.
        invalidateGoalSuggestions();
        clearAICache(); // clear cached AI insights when logging out
        clearCoachCache(); // clear cached coach plan when logging out
        clearSWRCaches(); // clear cached metrics + mileage when logging out
        loginForm.reset(); onboardForm.reset();
        // Return to demo mode instead of login screen. Read demoEphemeral
        // BEFORE startDemoMode resets it: if this was ever an ephemeral demo
        // visit (currently unreachable from the UI — the demo's settings
        // button opens login — but kept correct defensively), the demo must
        // stay visit-only rather than persisting over the account's keys.
        startDemoMode({ persist: !demoEphemeral });
    }

    // =========================================================================
    // Coach Plan — study the last 2 weeks, propose + customise + schedule a week
    // =========================================================================

    const coachCalendarEl = $('#pacey-coach-calendar');
    const coachErrorEl = $('#pacey-coach-error');
    const planEditBtn = $('#pacey-plan-edit-btn');
    const planPrefsModal = $('#pacey-plan-prefs-modal');
    const planPrefsModalClose = $('#pacey-plan-prefs-close');
    const planPrefsCancelBtn = $('#pacey-plan-prefs-cancel');
    const planPrefsForm = $('#pacey-plan-prefs-form');
    const prefDaysEl = $('#pacey-pref-days');
    const prefIntensityEl = $('#pacey-pref-intensity');
    const prefDistanceEl = $('#pacey-pref-distance');
    const planRaceCardEl = $('#pacey-plan-race-card');
    const planRaceNameEl = $('#pacey-plan-race-name');
    const planRaceMetaEl = $('#pacey-plan-race-meta');
    const planFitnessEl = $('#pacey-plan-fitness');
    const planFitnessToggle = $('#pacey-plan-fitness-toggle');
    const planFitnessSummaryEl = $('#pacey-plan-fitness-summary');
    const planFitnessBody = $('#pacey-plan-fitness-body');
    const planPaceEasyRangeEl = $('#pacey-pace-easy-range');
    const planPaceFastRangeEl = $('#pacey-pace-fast-range');
    const planPaceEasyNoteEl = $('#pacey-pace-easy-note');
    const planPaceFastNoteEl = $('#pacey-pace-fast-note');
    const planPaceEasyRunsEl = $('#pacey-pace-easy-runs');
    const planPaceFastRunsEl = $('#pacey-pace-fast-runs');
    const planInsightEl = $('#pacey-plan-insight');
    const planTrajectoryEl = $('#pacey-plan-trajectory');
    const planTrajectoryWhyEl = $('#pacey-plan-trajectory-why');
    const planRaceStampEl = $('#pacey-plan-race-stamp');
    const planNextEl = $('#pacey-plan-next');
    const planRulerEl = $('#pacey-plan-ruler');
    const planBlockEl = $('#pacey-plan-block');
    const planBlockSubEl = $('#pacey-plan-block-sub');
    const planBlockRouteEl = $('#pacey-plan-block-route');
    // From this width the side column holds The block (the route) and the
    // paces note; below it the route sits under the race card's meta.
    const planWideQuery = window.matchMedia ? window.matchMedia('(min-width: 75rem)') : null;
    const planRouteEl = $('#pacey-plan-route');
    const planRaceSkeletonEl = $('#pacey-plan-race-skeleton');
    const coachBuildStatusEl = $('#pacey-coach-build-status');
    const workoutSheet = $('#pacey-workout-sheet');
    const workoutSheetClose = $('#pacey-workout-sheet-close');
    const workoutSheetBody = $('#pacey-workout-sheet-body');

    // v2: the trajectory/race-card payload changed shape — old cached plans
    // carry stale verdict text, so the key is bumped to ignore them.
    // v5: plans saved under older training rules must not return.
    const COACH_CACHE_KEY = 'pacey_coach_plan_cache_v5';
    try { localStorage.removeItem('pacey_coach_plan_cache_v4'); } catch (e) { /* ignore */ }
    const COACH_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

    let coachPlanData = null;   // { history: [...], plan: { days: [...], pace_zones: {...} } }
    let coachLoaded = false;    // whether the plan has been fetched this session
    // Monday key of the calendar week the loaded plan belongs to — a new
    // week makes the loaded block stale and forces regeneration.
    let coachLoadedWeekKey = '';
    let coachGenerating = false; // whether a generation is in flight (guards re-entry)
    // Build token — bumped every time a build starts or the plan state is
    // reset (goal change, no-goal, sign-out). A build that finds the token
    // has moved on stops writing: its progress text, calendar, cache and
    // coachLoaded flag all belong to a plan nobody is looking at any more.
    let coachBuildId = 0;
    // While a build is in flight, the progress line shown on the pinned note
    // over the upcoming weeks (null when no build is showing one), and
    // whether that build failed. Kept here so every re-render of the calendar
    // during the build redraws the note with the latest text.
    let coachPendingLabel = null;
    let coachPendingFailed = false;
    let coachLimitMessage = ''; // the server's words when a build hits a limit
    // Plan dates already drawn with a workout during this build, so only
    // weeks that have just arrived play the reveal as they land.
    const coachShownPlanDates = new Set();
    let coachEditingDate = null; // the day currently in edit mode (or null)
    // date -> workout fingerprint already synced to Garmin. Storing the
    // fingerprint (not just the date) lets edited workouts be re-synced: a
    // changed workout no longer matches its stored fingerprint, so it is
    // sendable again within the sync window. The map is seeded from the
    // server's persistent sync receipts (see applyCoachSyncHistory) so
    // badges survive reloads and appear on other devices.
    const coachSyncedDates = new Map();

    // Abandon any plan build in flight — called wherever the plan state is
    // reset, so a build for the old goal or the old account cannot land
    // afterwards and the next openPlanPage is free to start a fresh one.
    function cancelCoachBuild() {
        coachBuildId++;
        coachGenerating = false;
        coachPendingLabel = null;
        coachPendingFailed = false;
        if (coachBuildStatusEl) coachBuildStatusEl.hidden = true;
    }

    // Fold the server's sync receipts into coachSyncedDates. The payload
    // shape is {date: {fingerprint, workout_id, synced_at}} under
    // "sync_history" on coach-plan responses and "plan_sync_history" on
    // check-session; an absent field leaves the map untouched. Receipts are
    // canonical — the map is fully replaced, never merged.
    function applyCoachSyncHistory(data) {
        if (!data || typeof data !== 'object') return;
        const receipts = 'sync_history' in data ? data.sync_history : data.plan_sync_history;
        if (!receipts || typeof receipts !== 'object') return;
        coachSyncedDates.clear();
        Object.entries(receipts).forEach(([date, rec]) => {
            if (rec && typeof rec.fingerprint === 'string' && rec.fingerprint) {
                coachSyncedDates.set(date, rec.fingerprint);
            }
        });
    }

    // Compact fingerprint of a workout spec — any change to the session
    // (type, distance, duration, pace, description) invalidates the sync.
    function workoutFingerprint(w) {
        if (!w) return '';
        // Include the compiled structure (segments, or the derived steps) so a
        // change to the step breakdown alone still invalidates the sync — a
        // structure-only edit would otherwise look "already synced".
        return [
            w.type, w.title, w.distance_km, w.duration_min,
            w.target_pace_min_per_km, w.description,
            JSON.stringify(w.segments || w.steps || []),
        ].join('|');
    }

    // Training phase for a given number of days left until race day — mirrors
    // the backend's _phase_for_days_left, using the plan's own boundaries
    // (plan.phase_boundaries, computed server-side from race distance and
    // block length) so the week headings agree with what the AI was told.
    function phaseForDaysLeft(daysLeft, boundaries) {
        if (daysLeft < 0) return 'Post-race';
        const b = boundaries || { taper_days: 7, sharpen_days: 14, specificity_days: 22 };
        const taperEnd = b.taper_days;
        const sharpenEnd = taperEnd + b.sharpen_days;
        const specificityEnd = sharpenEnd + b.specificity_days;
        if (daysLeft < taperEnd) return 'Taper';
        if (daysLeft < sharpenEnd) return 'Sharpen';
        if (daysLeft < specificityEnd) return 'Specificity';
        return 'Build';
    }

    // Plan page history pagination — how many days of past activities to
    // render before the current date. Starts at 2 weeks (14 days); the
    // "Show more" button extends this by 14 days per click. Reset to 14
    // every time the plan page is opened so it always leads to today.
    let planPastDays = 14;
    // Whether the folded pre-block history weeks are open on the plan page.
    let planHistoryOpen = false;
    // Week blocks the runner has expanded (by Monday date key). Only the
    // current week opens by default; every other week is a collapsed header
    // row, and this set remembers the ones opened so a re-render (edit, drag,
    // sync) never folds them back.
    const planWeekOpen = new Set();
    // Week blocks the runner has deliberately folded, so a re-render never
    // re-opens the current week against their choice.
    const planWeekClosed = new Set();
    // Whether older weeks exist beyond the loaded window (Show more's gate).
    let planHasOlderHistory = false;
    const planShowMoreBtn = $('#pacey-plan-show-more');

    const WORKOUT_TYPES = ['Easy', 'Recovery', 'Long Run', 'Tempo', 'Intervals', 'Speedwork'];

    // 'Recovery' alone is also a Garmin metric with its own Chinese name.
    function workoutTypeName(type) {
        return tr(siteLang.isZh && type === 'Recovery' ? 'Recovery run' : type);
    }

    // Suggested workouts reuse the run-tag colour scheme, but saturated
    const WORKOUT_TAG_CLASS = {
        'Easy': 'pacey-run-tag--easy',
        'Recovery': 'pacey-run-tag--easy',
        'Long Run': 'pacey-run-tag--lsd',
        'Tempo': 'pacey-run-tag--tempo-long',
        'Intervals': 'pacey-run-tag--speedwork',
        'Speedwork': 'pacey-run-tag--speedwork',
    };

    // Plan-level preferences — persisted so they stay the same until changed
    const COACH_PREFS_KEY = 'pacey_coach_prefs';
    function readCoachPrefs() {
        try {
            const raw = localStorage.getItem(COACH_PREFS_KEY);
            if (!raw) return { days_per_week: 3, intensity: 'moderate', distance_adj: 'keep' };
            const p = JSON.parse(raw);
            return {
                days_per_week: p.days_per_week || 3,
                intensity: p.intensity || 'moderate',
                distance_adj: p.distance_adj || 'keep',
            };
        } catch (e) {
            return { days_per_week: 3, intensity: 'moderate', distance_adj: 'keep' };
        }
    }
    function writeCoachPrefs(prefs) {
        // Ephemeral demo — the account's plan prefs stay untouched.
        if (demoEphemeral) return;
        try {
            localStorage.setItem(COACH_PREFS_KEY, JSON.stringify(prefs));
        } catch (e) {
            // localStorage unavailable — silently skip
        }
    }
    let coachPrefs = readCoachPrefs();

    // Plan settings are account-wide: the server builds with the account's
    // saved ones and returns them on the plan. Adopt them here so this
    // device's settings form and later requests match the plan on screen.
    function adoptPlanPreferences(plan) {
        const p = plan && plan.preferences;
        if (!p || !p.days_per_week) return;
        const next = {
            days_per_week: Number(p.days_per_week) || coachPrefs.days_per_week,
            intensity: p.intensity || coachPrefs.intensity,
            distance_adj: p.distance_adj || coachPrefs.distance_adj,
        };
        if (next.days_per_week === coachPrefs.days_per_week
                && next.intensity === coachPrefs.intensity
                && next.distance_adj === coachPrefs.distance_adj) return;
        coachPrefs = next;
        writeCoachPrefs(next);
    }

    // The Monday that owns the current calendar week — the plan's weekly
    // review-cycle key. Both the local cache below and the server's
    // persistent cache are keyed on this Monday, so a plan stays valid for
    // the whole week and regenerates only when a new calendar week begins.
    function currentPlanWeekKey() {
        const today = demoClockNow();
        today.setHours(0, 0, 0, 0);
        const monday = new Date(today);
        monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
        return localDateKey(monday);
    }

    // Cache key is scoped by session + goal + review week so a stale plan
    // never bleeds across users, goals, or week boundaries.
    function getCoachCacheKey() {
        const goalFingerprint = raceGoal ? `${raceGoal.purpose || ''}|${raceGoal.time_target || ''}|${raceGoal.race_date || ''}|${raceGoal.fitness_race_distance || ''}|${raceGoal.fitness_race_time || ''}` : 'no-goal';
        const weekKey = currentPlanWeekKey();
        return `${sessionToken || 'demo'}::${goalFingerprint}::${weekKey}`;
    }

    function readCoachCache() {
        try {
            const raw = localStorage.getItem(COACH_CACHE_KEY);
            if (!raw) return null;
            const entry = JSON.parse(raw);
            if (entry.key !== getCoachCacheKey()) return null;
            // Secondary guard only — the week key in getCoachCacheKey is the
            // real invalidation; a new calendar week misses by key.
            if (Date.now() - entry.timestamp > COACH_CACHE_TTL_MS) return null;
            if (!coachCacheIsUsable(entry.data)) return null;
            return entry.data;
        } catch (e) {
            return null;
        }
    }

    // A cached plan is only usable if its fitness block carries the run lists.
    // An older payload has the pace values but no current_*_runs, which renders
    // as "no recent easy/quality runs — goal-based reference only" even though
    // the runner has them. Reject it so the plan is re-pulled.
    // A plan reviewed in another week is out of date too: sign-in and the
    // session check hand over the account's saved plan whatever its age.
    function coachCacheIsUsable(data) {
        const reviewed = data && data.plan && data.plan.review_week_start;
        if (reviewed && reviewed !== currentPlanWeekKey()) return false;
        const f = data && data.plan && data.plan.fitness;
        return !f || Array.isArray(f.current_easy_runs);
    }

    // Store the plan response minus sync receipts — receipts live in their
    // own server-side store and arrive via check-session/plan/schedule
    // responses, so a cached copy could overwrite fresher receipts just
    // loaded on this device.
    function writeCoachCache(data) {
        if (demoEphemeral) return; // Ephemeral demo never stores a plan.
        try {
            const cacheData = data && typeof data === 'object' ? { ...data } : data;
            if (cacheData) {
                delete cacheData.sync_history;
                delete cacheData.plan_sync_history;
            }
            localStorage.setItem(COACH_CACHE_KEY, JSON.stringify({
                key: getCoachCacheKey(),
                timestamp: Date.now(),
                data: cacheData,
            }));
        } catch (e) {
            // localStorage full or unavailable — silently skip caching
        }
    }

    function clearCoachCache() {
        if (demoEphemeral) return;
        localStorage.removeItem(COACH_CACHE_KEY);
    }

    // Mock 2-week history for demo mode — ~10 recent runs spread across
    // 2 weeks with rest days between runs (same weekly pattern as
    // generateMockActivities: Tue, Wed, Thu, Sat, Sun).
    function getMockCoachHistory() {
        const now = demoClockNow();
        const names = ['Easy Morning', 'Weekend Long Run', 'Steady Long Run', 'Tempo Session', 'Interval 400s', 'Recovery Jog'];
        // Tags match the backend classifier so the demo insight's
        // similar-session lookup behaves exactly like the real one.
        const tags = ['Easy', 'LSD', 'LSD', 'Tempo', 'Speedwork', 'Recovery'];
        const secPerKm = [400, 405, 385, 350, 300, 450]; // easy, long, steady long, tempo, interval, recovery
        const distances = [6, 18, 19, 10, 8, 5];
        // Spread across the week like a real runner's schedule: Tue(1),
        // Thu(3), Sat(5), Sun(6) — a rest day between runs, with only the
        // weekend long run + recovery back to back. Mon, Wed, Fri rest.
        const weeklyOffsets = [1, 3, 5, 6];
        const results = [];
        for (let i = 0; i < 8; i++) {
            const weekBack = Math.floor(i / weeklyOffsets.length);
            const dayInWeek = i % weeklyOffsets.length;
            const daysAgo = weekBack * 7 + weeklyOffsets[dayInWeek];
            const d = new Date(now);
            d.setDate(d.getDate() - daysAgo);
            const idx = i % names.length;
            const p = secPerKm[idx];
            const dist = distances[idx];
            results.push({
                id: 30000000 + i,
                name: names[idx],
                type: 'running',
                start_time: `${localDateKey(d)} 08:00:00`,
                distance: dist,
                duration: Math.round((dist * p / 60) * 10) / 10,
                avg_pace: parseFloat((1000 / p).toFixed(2)),
                max_pace: parseFloat((1000 / (p - 20)).toFixed(2)),
                avg_hr: 145,
                max_hr: 165,
                calories: 400 + i * 15,
                elevation_gain: 20 + (i % 4) * 10,
                training_effect: 2.5,
                anaerobic_training_effect: idx === 3 || idx === 4 ? 2.2 : 0.8,
                avg_cadence: 166,
                run_tag: tags[idx],
                elapsed_duration: null,
            });
        }
        return results;
    }

    // Mock plan for demo mode — mirrors the full-block coach-plan.py logic:
    // starts today, runs through race day (build → specificity → sharpen
    // → taper), long runs progress toward the distance-aware peak (32 km for
    // a marathon goal) then taper, and the final day is a Race workout with
    // no hard/long session stacked on it.
    const MOCK_MAX_PLAN_DAYS = 26 * 7; // mirrors MAX_PLAN_DAYS in coach-plan.py

    // Phase lengths for a demo block — mirrors _phase_boundaries in
    // api/lib/_shared.py exactly, so the mock plan's phases land where a real
    // plan's would: specificity is ~45% of development time (rounded to the
    // nearest week, clamped to a distance-aware range), sharpen is one week
    // up to a half and two beyond, and the final week is always taper.
    function mockPhaseBoundaries(raceDistanceKm, totalPlanDays) {
        const distance = parseFloat(raceDistanceKm) || 42.2;
        const totalDays = Math.max(0, Math.trunc(totalPlanDays || 0));
        const taperDays = 7;
        let specMin, specMax, sharpenDays;
        if (distance <= 10) {
            specMin = 21; specMax = 35; sharpenDays = 7;
        } else if (distance <= 21.1) {
            specMin = 28; specMax = 42; sharpenDays = 7;
        } else {
            specMin = 42; specMax = 56; sharpenDays = 14;
        }
        const developmentDays = Math.max(0, totalDays - taperDays - sharpenDays);
        const scaledSpecificity = Math.floor((developmentDays * 0.45 + 3.5) / 7) * 7;
        const specificityDays = developmentDays
            ? Math.min(developmentDays, Math.max(specMin, Math.min(specMax, scaledSpecificity)))
            : 0;
        return {
            taper_days: taperDays,
            sharpen_days: sharpenDays,
            specificity_days: specificityDays,
        };
    }

    // Phase by days remaining against a boundary set — mirrors the backend's
    // _phase_for_days_left cumulative comparisons. Shared by the plan builder
    // and the demo insight generator.
    function mockPhase(daysLeft, boundaries) {
        const b = boundaries || { taper_days: 7, sharpen_days: 14, specificity_days: 22 };
        const taperEnd = b.taper_days;
        const sharpenEnd = taperEnd + b.sharpen_days;
        const specificityEnd = sharpenEnd + b.specificity_days;
        if (daysLeft < taperEnd) return 'taper';
        if (daysLeft < sharpenEnd) return 'sharpen';
        if (daysLeft < specificityEnd) return 'specificity';
        return 'build';
    }

    // Demo fitness summary for the race card — mirrors the backend's
    // plan.fitness shape: medians + IQR ranges + the runs behind them.
    function buildMockFitness() {
        const mockHistory = getMockCoachHistory();
        const runSummary = (r) => ({
            id: r.id,
            name: r.name,
            date: (r.start_time || '').slice(0, 10),
            distance: r.distance,
            avg_pace: r.avg_pace,
            run_tag: r.run_tag,
        });
        // Distance first, as on the server: 12 km or more is a long run at any
        // pace, and only the shorter runs can be speedwork.
        const longRuns = mockHistory.filter(r => r.distance >= 12);
        const fastRuns = mockHistory.filter(r => r.distance < 12
            && ['Tempo', 'Speedwork'].includes(r.run_tag));
        const paces = (runs) => {
            const secs = runs.map(r => Math.round(1000 / r.avg_pace)).sort((a, b) => a - b);
            const mid = (secs.length - 1) / 2;
            return {
                median: secToPaceStr(Math.round((secs[Math.floor(mid)] + secs[Math.ceil(mid)]) / 2)),
                range: `${secToPaceStr(secs[0])}–${secToPaceStr(secs[secs.length - 1])}`,
            };
        };
        const long = paces(longRuns);
        const fast = paces(fastRuns);
        return {
            current_easy_pace: long.median,
            current_easy_range: long.range,
            current_easy_runs: longRuns.map(runSummary),
            long_run_min_km: 12,
            // Has to stay consistent with the "on track" demo verdict: the real
            // rule calls quality work behind past goal tempo + 25s, and long
            // runs behind past goal pace + 95s.
            current_quality_pace: fast.median,
            current_quality_range: fast.range,
            current_quality_runs: fastRuns.map(runSummary),
            // Goal pace for the demo's 1:50:00 half — the backend derives these
            // from the goal (goal pace, and the tempo pace it implies),
            // so they have to move with the target time.
            goal_quality_pace: '5:02',
            goal_pace: '5:13',
        };
    }

    function getMockCoachPlan(prefs) {
        const p = prefs || {};
        const daysPerWeek = p.days_per_week || 3;
        const today = demoClockNow();
        today.setHours(0, 0, 0, 0);
        // Plan starts today — a midweek demo block has a partial first week,
        // matching the backend.
        const planStart = new Date(today);

        // Demo race date: prefer the saved race goal, else 12 weeks out.
        let raceDate = null;
        if (raceGoal && raceGoal.race_date) {
            const saved = new Date(raceGoal.race_date + 'T00:00:00');
            if (saved > today) raceDate = saved;
        }
        if (!raceDate) {
            raceDate = new Date(today);
            raceDate.setDate(today.getDate() + 84);
        }
        const maxEnd = new Date(planStart);
        maxEnd.setDate(planStart.getDate() + MOCK_MAX_PLAN_DAYS);
        if (raceDate > maxEnd) raceDate = maxEnd;

        const planEnd = raceDate;
        const totalDays = Math.round((planEnd - planStart) / 86400000) + 1;
        const daysToRace = Math.round((raceDate - today) / 86400000);

        const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        // Race-day distance + pace from the typed goal (mirrors the backend's
        // _race_distance_km and the Race zone) so the demo race card is never
        // a marathon for a half-marathon goal, and always shows the goal pace.
        const raceDistanceKm = (raceGoal && goalDistanceKm(raceGoal)) || 42.2;
        // Phase boundaries scale to this block exactly as the backend's do —
        // the demo plan must agree with a real plan on where specificity,
        // sharpen, and taper start.
        const phaseBoundaries = mockPhaseBoundaries(raceDistanceKm, totalDays);
        let racePace = null;
        if (raceGoal && raceGoal.time_target) {
            const parts = String(raceGoal.time_target).split(':').map(Number);
            const totalSec = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0)
                : parts.length === 2 ? parts[0] * 60 + (parts[1] || 0) : 0;
            if (totalSec > 0) {
                const secPerKm = totalSec / raceDistanceKm;
                racePace = `${Math.floor(secPerKm / 60)}:${String(Math.round(secPerKm % 60)).padStart(2, '0')}`;
            }
        }
        const paceZones = Object.assign(
            { Recovery: '6:50', Easy: '6:30', 'Long Run': '6:30', Tempo: '5:25', Intervals: '5:05', Speedwork: '4:45' },
            racePace ? { Race: racePace } : {}
        );

        // Days before the first full Monday: at most one easy run if 3+ gap days
        const daysUntilMonday = (8 - planStart.getDay()) % 7; // 0=Sun..6=Sat → Mon=1
        const gapDays = daysUntilMonday === 0 ? 0 : daysUntilMonday;

        // The peak long run follows the same distance-range ceilings the
        // backend's _peak_long_km enforces.
        const peakLongKm = raceDistanceKm <= 5 ? 14
            : raceDistanceKm <= 10 ? 16
            : raceDistanceKm <= 21.1 ? 18
            : 32;
        // Long runs, in whole km, keyed by day index. Build and specificity
        // start at 12 and grow about 10% a week up to the peak, with every 4th
        // week (counted back from the last one before sharpen) easier. Sharpen
        // cuts back, in two steps beyond a half. Race week has none.
        const longRunKm = new Map();
        const longRuns = [];
        for (let i = gapDays + 5; i < totalDays; i += 7) {
            const daysLeft = totalDays - 1 - i;
            const phase = mockPhase(daysLeft, phaseBoundaries);
            if (phase !== 'taper') longRuns.push({ i, daysLeft, phase });
        }
        let weeksBeforeSharpen = longRuns.filter(r => r.phase !== 'sharpen').length;
        let ramp = 12;
        let longest = 0;
        longRuns.forEach((run) => {
            const { i, daysLeft, phase } = run;
            if (phase === 'sharpen') {
                const lastSharpen = raceDistanceKm > 21.1 && daysLeft < phaseBoundaries.taper_days + 7;
                longRunKm.set(i, Math.round((lastSharpen ? 0.5 : 0.7) * (longest || 12)));
                return;
            }
            const easier = weeksBeforeSharpen % 4 === 0 && longest > 0;
            run.easier = easier;
            weeksBeforeSharpen -= 1;
            if (easier) {
                longRunKm.set(i, Math.round(0.7 * longest));
                return;
            }
            longest = Math.min(peakLongKm, Math.floor(ramp));
            longRunKm.set(i, longest);
            ramp *= 1.1;
        });
        // Goal pace inside some long runs, placed as _goal_long_runs does:
        // every other one of the specificity phase, counted back from the race
        // and skipping the easier weeks, growing to 40% of the run.
        const goalLongKm = new Map();
        if (raceDistanceKm >= 21) {
            const marathon = raceDistanceKm > 22;
            const shares = [0.4, 0.33, 0.25, 0.25];
            longRuns.filter(r => r.phase === 'specificity' && !r.easier).reverse()
                .filter((r, n) => n % 2 === (marathon ? 1 : 0))
                .slice(0, shares.length)
                .forEach((r, n) => goalLongKm.set(r.i, Math.round(shares[n] * longRunKm.get(r.i))));
            const sharpening = longRuns.filter(r => r.phase === 'sharpen');
            if (marathon && sharpening.length > 1) {
                goalLongKm.set(sharpening[0].i, Math.round(0.33 * longRunKm.get(sharpening[0].i)));
            }
        }

        // One Mon-Sun week's schedule: long run Sat, quality Tue, fill the
        // remaining workout days with easy/recovery in a fixed order.
        function mockWeekSchedule(dpw) {
            const sched = { 5: 'Long Run', 1: 'Speedwork' };
            const remaining = dpw - 2;
            // Fill spaced-out easy/recovery days: Thu(3), Mon(0), Sun(6),
            // Wed(2) — quality Tue, easy Thu, long Sat, recovery Sun.
            const fillOrder = [3, 0, 6, 2];
            const fillTypes = ['Easy', 'Recovery', 'Easy', 'Easy'];
            for (let i = 0; i < remaining && i < fillOrder.length; i++) {
                sched[fillOrder[i]] = fillTypes[i];
            }
            return sched;
        }

        // Build the days array
        const days = [];
        const raceKey = localDateKey(raceDate);
        for (let i = 0; i < totalDays; i++) {
            const d = new Date(planStart);
            d.setDate(planStart.getDate() + i);
            const key = localDateKey(d);
            const daysLeft = Math.round((raceDate - d) / 86400000);
            const phase = mockPhase(daysLeft, phaseBoundaries);
            let wType = null;
            let overrides = null;

            if (key === raceKey) {
                wType = 'Race';
                overrides = { distance_km: raceDistanceKm };
            } else if (i < gapDays) {
                if (gapDays >= 3 && i === Math.min(2, gapDays - 1)) wType = 'Easy';
            } else {
                const dowIdx = (i - gapDays) % 7;
                const sched = mockWeekSchedule(daysPerWeek);
                wType = sched[dowIdx];
                // Race week keeps the long run off the calendar entirely.
                if (wType === 'Long Run' && !longRunKm.has(i)) wType = null;
                if (wType === 'Long Run') {
                    const longKm = longRunKm.get(i);
                    const goalKm = (paceZones.Race && goalLongKm.get(i)) || 0;
                    const easySec = paceStrToSec(paceZones['Long Run']);
                    const goalSec = goalKm ? paceStrToSec(paceZones.Race) : 0;
                    overrides = {
                        distance_km: longKm,
                        goal_km: goalKm,
                        duration_min: Math.round(((longKm - goalKm) * easySec + goalKm * goalSec) / 60),
                    };
                }
            }

            const workout = wType ? makeMockWorkout(wType, paceZones, overrides) : null;
            days.push({
                date: key,
                day_of_week: dow[d.getDay()],
                is_rest: !workout,
                workout,
            });
        }

        const fitness = buildMockFitness();
        return {
            week_start: localDateKey(planStart),
            plan_start: localDateKey(planStart),
            plan_end: localDateKey(planEnd),
            total_plan_days: totalDays,
            race_date: localDateKey(raceDate),
            race_phase: mockPhase(daysToRace, phaseBoundaries),
            days_to_race: daysToRace,
            phase_boundaries: phaseBoundaries,
            pace_zones: paceZones,
            // The real plan ramps zones per week; the demo keeps a flat set
            // so the day-level zone lookup behaves the same way.
            zones_by_date: days.reduce((acc, d) => { acc[d.date] = paceZones; return acc; }, {}),
            // Current fitness summary for the race card — mirrors the
            // backend's plan.fitness shape, with ranges + the runs behind
            // them for the training-paces drawer.
            fitness,
            // Demo trajectory — on track, so the status row shows green.
            trajectory: {
                status: 'on_track',
                note: `Your recent quality work (${fitness.current_quality_range}/km) is where the plan expects it, and your long runs sit at a sustainable aerobic shape — keep the block moving.`,
                rebuild: false,
            },
            days,
        };
    }

    // Canned demo workout specs — mirrors the on-demand /api/coach-plan (action "insight")
    // behaviour: workouts carry no insight, and opening the card "generates"
    // one locally in demo mode via mockInsight().
    const MOCK_WORKOUT_DEFS = {
        'Easy': { title: 'Easy 6km', distance_km: 6, duration_min: 40, intensity: 'easy', description: 'Relaxed aerobic run.' },
        'Recovery': { title: 'Recovery 5km', distance_km: 5, duration_min: 35, intensity: 'easy', description: 'Very easy shakeout.' },
        'Long Run': { title: 'Long Run', distance_km: 16, duration_min: 103, intensity: 'moderate', description: 'Endurance builder.' },
        'Tempo': { title: 'Tempo 8km', distance_km: 8, duration_min: 48, intensity: 'moderate', description: 'Sustained threshold effort.' },
        'Speedwork': { title: '6 x 400m', distance_km: 6, duration_min: 45, intensity: 'hard', description: 'Short, fast repeats.' },
        'Intervals': { title: '5 x 1km', distance_km: 7, duration_min: 50, intensity: 'hard', description: 'Longer repeats at 5K effort.' },
        'Race': { title: 'Race Day', distance_km: 42.195, duration_min: null, intensity: 'hard', description: 'Race day — execute the goal-pace plan you trained for.' },
    };

    // Demo insight generator — mirrors the on-demand /api/coach-plan (action "insight")
    // behaviour with the same context: week position in the block, phase at
    // the session's date, the previous planned session, and the runner's
    // recent similar runs from the demo history. Context leads; race
    // specifics (goal time/date) never appear — the race is "race day".
    function mockInsight(dateKey, w) {
        const type = (w && w.type) || 'Easy';
        const purpose = {
            'Easy': 'Builds aerobic base and aids recovery without adding fatigue',
            'Recovery': 'Flushes the legs and keeps you moving between harder days',
            'Long Run': 'Extends aerobic endurance so race distance feels manageable',
            'Tempo': 'Trains you to hold goal pace under fatigue',
            'Intervals': 'Sharpens your ability to sustain faster paces in blocks',
            'Speedwork': 'Raises your speed reserve above goal pace',
            'Race': 'Executes the goal pace plan you have trained for',
        }[type] || 'Keeps your fitness moving forward';

        // Chinese sentences follow each other without a space.
        const gap = siteLang.isZh ? '' : ' ';
        // Week position + phase at THIS date (same math as the live path).
        let placementText = '';
        const plan = coachPlanData && coachPlanData.plan ? coachPlanData.plan : null;
        const d = parseDate(dateKey + 'T00:00:00');
        if (plan && plan.plan_start) {
            const weekIndex = trainingWeekNumber(dateKey, plan);
            if (weekIndex >= 1) {
                const totalWeeks = trainingWeekNumber(plan.race_date || plan.plan_end, plan);
                placementText += gap + tr('This is week {week} of {total} of the block', { week: weekIndex, total: totalWeeks });
            }
        }
        if (plan && plan.race_date) {
            const raceDate = parseDate(plan.race_date + 'T00:00:00');
            const daysLeft = Math.round((raceDate - d) / 86400000);
            const phase = mockPhase(daysLeft, plan.phase_boundaries);
            placementText += gap + tr('— {phase} phase, {days} days before race day.', { phase: tr(phase), days: daysLeft });
            // Race week mirrors the backend's "arrive fresh" guidance.
            if (daysLeft >= 0 && daysLeft <= 7) {
                placementText += gap + tr('Race week — the only job is arriving at the line fresh.');
            }
        } else if (placementText) {
            placementText += siteLang.isZh ? '。' : '.';
        }

        // Previous planned session — mirrors the live context payload.
        let prevText = '';
        if (plan) {
            const idx = plan.days.findIndex(x => x.date === dateKey);
            for (let i = idx - 1; i >= 0; i--) {
                const pd = plan.days[i];
                if (pd && pd.workout) {
                    const prev = { type: workoutTypeName(pd.workout.type).toLowerCase(), km: pd.workout.distance_km };
                    prevText = gap + (prev.km ? tr('It follows the planned {type} ({km} km).', prev) : tr('It follows the planned {type}.', prev));
                    break;
                }
            }
        }

        // Recent similar runs from the demo history — same tag mapping as the
        // backend: Long Run→LSD/Race Pace Long, Tempo→Tempo Long/Tempo,
        // Intervals/Speedwork→Speedwork, Easy→Easy/Warmup, Recovery→Recovery,
        // Race→LSD/Tempo Long/Race Pace Long.
        const tagMap = {
            'Long Run': ['Long Run', 'LSD', 'Race Pace Long'], 'Tempo': ['Tempo Long', 'Tempo'], 'Intervals': ['Speedwork'],
            'Speedwork': ['Speedwork'], 'Easy': ['Easy', 'Warmup'], 'Recovery': ['Recovery'],
            'Race': ['Long Run', 'LSD', 'Tempo Long', 'Race Pace Long'],
        };
        let similarText = '';
        const history = coachPlanData && coachPlanData.history ? coachPlanData.history : [];
        const similar = history.filter(h => (tagMap[type] || []).includes(h.run_tag)).slice(0, 2);
        if (similar.length) {
            const line = similar.map(s => {
                const sec = s.avg_pace ? 1000 / s.avg_pace : null;
                const pace = sec != null ? `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}/km` : '--';
                const date = siteLang.isZh && s.start_time
                    ? parseDate(s.start_time).toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' })
                    : (s.start_time || '').slice(5, 10);
                return tr('{date}: {km} km @ {pace}', { date, km: s.distance, pace: siteLang.isZh ? pace.replace('/km', '') : pace }) + (s.avg_hr ? tr(', avg HR {hr}', { hr: Math.round(s.avg_hr) }) : '');
            }).join(siteLang.isZh ? '；' : '; ');
            similarText = gap + (similar.length > 1 ? tr('Your recent similar runs: {runs}.', { runs: line }) : tr('Your recent similar run: {runs}.', { runs: line }));
        }

        const effort = {
            'Easy': 'hold RPE 3-4, conversational',
            'Recovery': 'keep RPE 2-3, very light',
            'Long Run': 'start at RPE 4-5 and save energy for the final third',
            'Tempo': 'hold a comfortably hard RPE 7',
            'Intervals': 'run reps at RPE 8 with full recovery between',
            'Speedwork': 'run each rep at RPE 8-9, relaxed upper body',
            'Race': 'hold your goal pace through halfway before pushing',
        }[type] || 'keep a steady, honest effort';

        return tr("{purpose} — that is the session's job for race day.", { purpose: tr(purpose) }) + placementText + prevText + similarText
            + gap + tr('Stay hydrated, and {effort}.', { effort: tr(effort) });
    }

    function makeMockWorkout(type, zones, overrides) {
        const d = MOCK_WORKOUT_DEFS[type] || MOCK_WORKOUT_DEFS['Easy'];
        const o = overrides || {};
        const pace = zones[type] || '6:30';
        // One decimal at most: a marathon reads 42.2, a half 21.1.
        const distanceKm = Math.round((o.distance_km != null ? o.distance_km : d.distance_km) * 10) / 10;
        return {
            type,
            title: o.goal_km ? `Long run, ${o.goal_km} km at goal pace`
                : type === 'Long Run' && o.distance_km != null ? `Long ${o.distance_km}km` : d.title,
            description: o.goal_km ? 'Easy first, then goal pace on tired legs, like the end of the race.' : d.description,
            // Lazy insight — the card opens with null and the sheet fills it
            // in via mockInsight (demo) or /api/coach-plan (action "insight") (real).
            insight: null,
            distance_km: distanceKm,
            duration_min: o.duration_min != null ? o.duration_min : d.duration_min,
            intensity: d.intensity,
            target_pace_min_per_km: type === 'Race' ? (zones['Race'] || null) : pace,
            steps: type === 'Race'
                ? [{ type: 'Run', detail: `${distanceKm} km`, level: 0, pace: zones['Race'] || null }]
                : o.goal_km ? [
                    { type: 'Run', detail: `${distanceKm - o.goal_km - 1} km`, level: 0, pace },
                    { type: 'Run', detail: `${o.goal_km} km`, level: 0, pace: zones['Race'] },
                    { type: 'Cool down', detail: '1 km', level: 0, pace: zones['Easy'] },
                ]
                : makeMockSteps(type, pace, zones, distanceKm),
        };
    }

    function makeMockSteps(type, pace, zones, distanceKm) {
        // zones is the full pace_zones dict so each step can carry the
        // appropriate pace for its effort level as a separate field:
        // - Warm up / Cool down → Easy pace
        // - Run (main) → the workout type's target pace
        // - Recover → Recovery pace
        // - Rest → no pace
        const easyPace = (zones && zones['Easy']) || '6:30';
        const recoveryPace = (zones && zones['Recovery']) || '6:50';
        const typePace = pace; // the workout type's own target pace

        if (type === 'Intervals' || type === 'Speedwork') {
            return [
                { type: 'Warm up', detail: '10 min', level: 0, pace: easyPace },
                { type: 'Repeat', detail: '6×', level: 0, pace: null },
                { type: 'Run', detail: '2 min', level: 1, pace: typePace },
                { type: 'Recover', detail: '2 min', level: 1, pace: recoveryPace },
                { type: 'Cool down', detail: '5 min', level: 0, pace: easyPace },
            ];
        }
        if (type === 'Tempo') {
            return [
                { type: 'Warm up', detail: '10 min', level: 0, pace: easyPace },
                { type: 'Run', detail: '6 km', level: 0, pace: typePace },
                { type: 'Cool down', detail: '5 min', level: 0, pace: easyPace },
            ];
        }
        if (type === 'Long Run') {
            return [{ type: 'Run', detail: `${distanceKm} km`, level: 0, pace: typePace }];
        }
        if (type === 'Recovery') {
            return [{ type: 'Run', detail: '5 km', level: 0, pace: recoveryPace }];
        }
        return [{ type: 'Run', detail: '6 km', level: 0, pace: typePace }];
    }

    // Mirror of the backend's _split_windows: first chunk starts today and
    // runs through this calendar week's Sunday (intentionally partial when
    // generated midweek), then full Mon-Sun weeks until race day (capped at
    // MAX_PLAN_DAYS). Returns ISO start dates of each chunk, or null when
    // there is no future race date (short-window fallback).
    function getPlanWeekStarts() {
        const today = demoClockNow();
        today.setHours(0, 0, 0, 0);
        if (!raceGoal || !raceGoal.race_date) return null;
        const raceDate = new Date(raceGoal.race_date + 'T00:00:00');
        if (raceDate <= today) return null;
        // The block starts today — a midweek generation gets a partial first
        // week rather than waiting for Monday.
        const planStart = new Date(today);
        const maxEnd = new Date(planStart);
        maxEnd.setDate(planStart.getDate() + MOCK_MAX_PLAN_DAYS);
        const planEnd = raceDate > maxEnd ? maxEnd : raceDate;

        const starts = [];
        // Convert JS getDay (Sun=0..Sat=6) to Python weekday (Mon=0..Sun=6)
        // so the first-chunk math matches the backend exactly. The final
        // chunk is always the 7 days before race day (the only taper chunk)
        // — no matter which weekday the race falls on.
        const taperStart = new Date(planEnd);
        taperStart.setDate(planEnd.getDate() - 6);
        if (planStart >= taperStart) {
            // The whole remaining block is inside the taper window.
            starts.push(localDateKey(planStart));
            return starts;
        }
        const lastPreTaper = new Date(taperStart);
        lastPreTaper.setDate(taperStart.getDate() - 1);
        const pyWd = (planStart.getDay() + 6) % 7;
        // This week's Sunday — the first chunk never merges with the next
        // full week.
        const firstEnd = new Date(planStart);
        firstEnd.setDate(planStart.getDate() + (6 - pyWd));
        if (firstEnd > lastPreTaper) firstEnd.setTime(lastPreTaper.getTime());
        if (firstEnd > planEnd) firstEnd.setTime(planEnd.getTime());
        starts.push(localDateKey(planStart));
        const cursor = new Date(firstEnd);
        cursor.setDate(cursor.getDate() + 1);
        while (cursor <= planEnd) {
            starts.push(localDateKey(cursor));
            const end = new Date(cursor);
            end.setDate(end.getDate() + 6);
            const next = cursor >= taperStart
                ? planEnd                              // taper chunk — last one
                : (end > lastPreTaper ? lastPreTaper : end);
            // Move to "next" itself first: its day of the month alone lands
            // in the wrong month when a week crosses a month end.
            cursor.setTime(next.getTime());
            cursor.setDate(cursor.getDate() + 1);
        }
        // Mirror the backend's pre-taper merge: a 1-2 day leftover chunk
        // before the taper window is absorbed into the previous chunk, so
        // the same window is never requested (or generated) twice. The
        // previous chunk must start on a Monday — a partial first week is
        // never extended past its Sunday, so that rare short-race leftover
        // stays its own chunk.
        if (starts.length >= 3) {
            const secondLast = parseDate(starts[starts.length - 2] + 'T00:00:00');
            // Rounded: a daylight-saving change makes a day 23 or 25 hours.
            const leftoverDays = Math.round((lastPreTaper - secondLast) / 86400000) + 1;
            const thirdLast = parseDate(starts[starts.length - 3] + 'T00:00:00');
            const mergedDays = Math.round((lastPreTaper - thirdLast) / 86400000) + 1;
            if (leftoverDays <= 2 && mergedDays <= 13 && thirdLast.getDay() === 1) {
                starts.splice(starts.length - 2, 1);
            }
        }
        return starts;
    }

    // Loading skeleton for the plan page — a light aura revolving around
    // the loading container's border (motion-primitive effect, adapted to
    // the Pacey palette), with the status line below.
    // The plan build runs one AI call per part, so it can take a while. The
    // status line is plain text: it changes as batches land and has to stay
    // legible.
    function coachLoadingMarkup(text) {
        return `
            <div class="pacey-coach-loading pacey-coach-loading--plan" role="status" aria-label="${tr('Building your plan')}">
                <div class="pacey-plan-skeleton-border">
                    <div class="pacey-plan-skeleton-glow"></div>
                </div>
                <span class="pacey-coach-loading-progress">${text}</span>
            </div>
        `;
    }

    // The block's outline before any week is built: dates, race day and phase
    // boundaries all follow from the goal (the same arithmetic the server
    // uses — see getPlanWeekStarts and mockPhaseBoundaries), and the past
    // weeks come from the runs already loaded. Marked provisional so the race
    // card shows its summary skeleton rather than fitness it does not have.
    function provisionalPlanData() {
        if (!raceGoal || !raceGoal.race_date) return null;
        const today = demoClockNow();
        today.setHours(0, 0, 0, 0);
        const raceDate = parseDate(raceGoal.race_date + 'T00:00:00');
        if (!(raceDate > today)) return null;
        const maxEnd = new Date(today);
        maxEnd.setDate(today.getDate() + MOCK_MAX_PLAN_DAYS);
        const planEnd = raceDate > maxEnd ? maxEnd : raceDate;
        const totalDays = Math.round((planEnd - today) / 86400000) + 1;
        const daysToRace = Math.round((raceDate - today) / 86400000);
        const boundaries = mockPhaseBoundaries(goalDistanceKm(raceGoal), totalDays);
        return {
            history: postRacePlanData().history,
            plan: {
                provisional: true,
                plan_start: localDateKey(today),
                plan_end: localDateKey(planEnd),
                total_plan_days: totalDays,
                race_date: raceGoal.race_date,
                days_to_race: daysToRace,
                race_phase: mockPhase(daysToRace, boundaries),
                phase_boundaries: boundaries,
                days: [],
            },
        };
    }

    // Update the progress line on the loading note in place — the calendar
    // underneath is not re-rendered for a text change.
    function setCoachPendingLabel(text) {
        coachPendingLabel = text;
        updateCoachPendingNote();
    }
    function updateCoachPendingNote() {
        const note = coachCalendarEl && coachCalendarEl.querySelector('.pacey-cal-pending-note');
        if (!note) return;
        const progress = note.querySelector('.pacey-cal-pending-progress');
        const title = note.querySelector('.pacey-cal-pending-title');
        if (coachPendingFailed) {
            note.classList.add('pacey-cal-pending-note--failed');
            if (title) title.textContent = coachPendingLabel || tr("Couldn't build your plan");
            if (progress) {
                showLoadError(progress, tr('Check your connection.'), coachRetry, coachLimitMessage);
                // The veil is decoration until it holds a button.
                note.parentElement.removeAttribute('aria-hidden');
            }
        } else if (progress) {
            progress.textContent = coachPendingLabel || '';
        }
    }

    // Lay the loading veil over the weeks still waiting: the first unbroken run
    // of days without their workout, so a week that loaded after a failed one
    // is not covered. One veil and one pinned note for the whole section, not a
    // spinner per week. Positioned from the rendered rows, so it is re-measured
    // when the layout changes.
    function placeCoachPendingVeil() {
        const veil = coachCalendarEl && coachCalendarEl.querySelector('.pacey-cal-pending-veil');
        if (!veil) return;
        const rows = [...coachCalendarEl.querySelectorAll('.pacey-cal-row')];
        const isPending = (row) => !!row && row.classList.contains('pacey-cal-row--pending');
        let last = rows.findIndex(isPending);
        if (last < 0) { veil.remove(); return; }
        const first = rows[last];
        while (isPending(rows[last + 1])) last += 1;
        const top = first.getBoundingClientRect().top;
        veil.style.top = `${Math.max(0, Math.round(top - coachCalendarEl.getBoundingClientRect().top))}px`;
        veil.style.height = `${Math.max(0, Math.round(rows[last].getBoundingClientRect().bottom - top))}px`;
    }
    window.addEventListener('resize', placeCoachPendingVeil);
    // Folding a week or the history moves the rows without a re-render.
    if (window.ResizeObserver && coachCalendarEl) {
        new ResizeObserver(placeCoachPendingVeil).observe(coachCalendarEl);
    }

    // Re-runs the build that failed. A rebuild that got nowhere keeps its force
    // flag, so the loaded/in-flight guard below cannot swallow the retry; one
    // that built some weeks is continued instead (see the catch below).
    let coachRetry = null;

    async function generateCoachPlan(prefs, force) {
        // History-only modes — post-race and no-goal — have no block to build.
        // Guarded here as well as at the callers so nothing — a prefs save, a
        // stale auto-load — can spend an AI call generating workouts for a
        // race that has already happened or does not exist.
        if (historyOnlyPlanMode()) {
            renderPostRacePlan();
            return;
        }
        // Auto-load is guarded; an explicit Save & Rebuild always regenerates.
        if ((coachLoaded || coachGenerating) && !force) return;
        if (prefs) {
            coachPrefs = {
                days_per_week: Number(prefs.days_per_week) || 3,
                intensity: prefs.intensity || 'moderate',
                distance_adj: prefs.distance_adj || 'keep',
            };
        }

        // A new build supersedes any build still in flight (an explicit
        // rebuild bypasses the guard above): the older one sees the token
        // move on and stops writing to the page and the cache.
        const buildId = ++coachBuildId;
        const isCurrentBuild = () => buildId === coachBuildId;

        coachErrorEl.hidden = true;
        if (coachBuildStatusEl) coachBuildStatusEl.hidden = true;
        coachShownPlanDates.clear();
        coachPendingFailed = false;
        coachLimitMessage = '';
        coachRetry = () => generateCoachPlan(null, force);
        // Kept so a rebuild the server declines can put the old plan back.
        const previousPlan = force && coachPlanData && coachPlanData.plan
            && (coachPlanData.plan.days || []).length ? coachPlanData : null;
        // With a race date the page takes its full shape straight away: the
        // race card from the goal, the past weeks from the runs already
        // loaded, and every upcoming week drawn under one blurred loading
        // section that clears week by week. Without one (the short-window
        // fallback) there is no block to outline, so the loading box stays.
        const provisional = provisionalPlanData();
        if (provisional) {
            coachPendingLabel = tr('Preparing your weeks…');
            renderCoachCalendar(provisional, { pending: true });
        } else {
            coachPendingLabel = null;
            coachCalendarEl.innerHTML = coachLoadingMarkup(tr('Preparing your weeks…'));
        }

        // An explicit rebuild replaces the whole block. Drop the local copy
        // of the old one now — if the rebuild is interrupted, a reload must
        // not bring the old plan back from this device's cache — and give
        // the rebuild an id the server uses to keep its weeks apart from
        // the old plan's until the rebuild is finished.
        let rebuildId = '';
        if (force) {
            clearCoachCache();
            rebuildId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        }

        // Demo mode uses local mocks — no API calls. A 3-second delay
        // (matching DEMO_CHART_LOADING_MS) lets the shimmer loading state
        // appear so the placeholder is visible instead of flashing away
        // instantly.
        if (window.__demoMode) {
            coachGenerating = true;
            setTimeout(() => {
                if (!isCurrentBuild()) return;
                coachPendingLabel = null;
                coachPlanData = { history: getMockCoachHistory(), plan: getMockCoachPlan(coachPrefs) };
                renderCoachCalendar(coachPlanData, { arriving: true });
                coachLoaded = true;
                coachLoadedWeekKey = currentPlanWeekKey();
                coachGenerating = false;
            }, DEMO_CHART_LOADING_MS);
            return;
        }

        // Local cache fast path — the key already encodes the current review
        // week, so a hit is a plan built this week; only check it still
        // covers the full plan window. The cached plan deliberately carries
        // no sync receipts — the map already holds what check-session sent.
        if (!force) {
            const cached = readCoachCache();
            if (cached && cached.plan && cached.plan.days && cached.plan.total_plan_days
                    && cached.plan.days.length >= cached.plan.total_plan_days) {
                adoptPlanPreferences(cached.plan);
                coachPendingLabel = null;
                coachPlanData = cached;
                renderCoachCalendar(coachPlanData);
                coachLoaded = true;
                coachLoadedWeekKey = currentPlanWeekKey();
                return;
            }
        }

        // Real network generation — mark as in-flight so tab switches don't
        // kick off a second generation while the first is still running.
        coachGenerating = true;
        // Whether any part of the plan has reached the page yet — decides
        // whether a failure clears the loading box or keeps the weeks shown.
        let renderedAny = false;
        // The runner's own calendar date, so the server starts the block and
        // picks the review week by the runner's day rather than UTC's.
        const clientToday = localDateIso();
        try {
            // Full-block plans are generated week by week — one AI call per
            // week — so no single request exceeds the Hobby 60s function cap.
            // Weeks are fetched in small parallel batches; a server-side cache
            // hit returns the whole block from the first request.
            const weekStarts = getPlanWeekStarts();
            if (!weekStarts) {
                // Short-window fallback (no future race date) — single request.
                const body = { ...coachPrefs, today: clientToday };
                if (force) { body.force = '1'; body.rebuild_id = rebuildId; }
                const resp = await apiCallWithAuthRetry('POST', 'coach-plan', body);
                const data = await resp.json();
                if (!isCurrentBuild()) return;
                if (!resp.ok) {
                    // Coach-language error — log the raw server message instead
                    // of surfacing implementation details to the runner.
                    console.warn('Coach plan request failed:', data.error || resp.status);
                    const limited = limitMessage(resp, data);
                    showLoadError(coachErrorEl, tr('Failed to build your plan.'), coachRetry, coach(limited));
                    coachCalendarEl.innerHTML = '';
                    if (limited && previousPlan) restoreCoachPlan(previousPlan);
                    return;
                }
                coachPlanData = data;
                adoptPlanPreferences(data.plan);
                applyCoachSyncHistory(data);
                coachPendingLabel = null;
                renderCoachCalendar(coachPlanData);
                coachLoaded = true;
                coachLoadedWeekKey = currentPlanWeekKey();
                return;
            }

            const batchSize = 2;
            let history = null;
            let meta = null;
            const daysByDate = {};
            const zonesByDate = {};   // paces ramp across the block — each day knows its week's zones
            let complete = false;
            let failedWeeks = 0;
            // One week's request. A dropped connection or a server error is
            // retried once; a week that still fails comes back as null so the
            // later weeks are built anyway. A limit, or any other refusal,
            // would refuse those too, so it stops the build.
            const fetchWeek = async (ws, retried) => {
                // Pass force=1 when the user explicitly regenerates so the
                // server skips its persistent cache for every week.
                const body = { ...coachPrefs, week_start: ws, today: clientToday };
                if (force) { body.force = '1'; body.rebuild_id = rebuildId; }
                let resp = null;
                let data = null;
                try {
                    // A sign-in token can rotate mid-build; retry a 401 once
                    // rather than failing that week.
                    resp = await apiCallWithAuthRetry('POST', 'coach-plan', body);
                    data = await resp.json();
                } catch (e) {
                    // No answer, or one that is not ours (a timeout page).
                    console.warn('Coach plan week request failed:', e);
                }
                if (resp && resp.ok && data) return data;
                const limited = resp ? limitMessage(resp, data) : '';
                if (limited || (resp && !resp.ok && resp.status < 500)) {
                    const err = new Error('Failed to build your plan.');
                    err.limitMessage = limited;
                    throw err;
                }
                if (retried || !isCurrentBuild()) return null;
                await new Promise(resolve => setTimeout(resolve, 1500));
                return isCurrentBuild() ? fetchWeek(ws, true) : null;
            };
            for (let i = 0; i < weekStarts.length; i += batchSize) {
                const batch = weekStarts.slice(i, i + batchSize);
                // The first batch runs under the "Preparing your weeks…"
                // skeleton set above. Once the calendar is on the page, the
                // slim status line reports what has FINISHED — weeks ready
                // so far — not which requests are in flight, so it never
                // claims progress that has not happened yet. (Each request is
                // one calendar week; only the first can be partial.)
                if (i > 0) setCoachPendingLabel(tr('{ready} of {total} weeks ready', { ready: i - failedWeeks, total: weekStarts.length }));
                const results = await Promise.all(batch.map(ws => fetchWeek(ws)));
                // Superseded while this batch was in flight — leave the page
                // and the cache to the build that replaced this one.
                if (!isCurrentBuild()) return;
                const arrived = results.filter(Boolean);
                failedWeeks += results.length - arrived.length;
                // Nothing at all from the first batch: there is no plan to
                // carry on with.
                if (!renderedAny && !arrived.length) throw new Error('Failed to build your plan.');
                for (const data of arrived) {
                    if (!history && data.history) history = data.history;
                    if (!meta && data.plan) {
                        meta = data.plan;
                        adoptPlanPreferences(meta);
                    }
                    // Every chunk response carries the account's sync
                    // receipts — apply them live so badges are current as
                    // the block fills in. They are not copied into
                    // coachPlanData: the local cache excludes them (see
                    // writeCoachCache) since the server store is canonical.
                    applyCoachSyncHistory(data);
                    for (const d of (data.plan && data.plan.days) || []) {
                        daysByDate[d.date] = d;
                        if (data.plan.zones) zonesByDate[d.date] = data.plan.zones;
                    }
                }
                // Render as soon as the first batch lands — the past activities
                // (history rides along with every chunk response, computed
                // before the AI call) plus any plan weeks generated so far.
                // Later batches re-render with the added weeks so the plan
                // fills in progressively instead of appearing all at once.
                const plan = meta ? { ...meta, days: Object.keys(daysByDate).sort().map(k => daysByDate[k]), zones_by_date: zonesByDate } : {};
                complete = !!(meta && meta.total_plan_days && Object.keys(daysByDate).length >= meta.total_plan_days);
                coachPlanData = { history: history || [], plan };
                // A missing week stays drawn as pending after the last batch.
                const moreToCome = !complete && (i + batchSize < weekStarts.length || failedWeeks > 0);
                if (!moreToCome) coachPendingLabel = null;
                renderCoachCalendar(coachPlanData, { pending: moreToCome, arriving: true });
                renderedAny = true;
                // Stop early when the block is already complete (e.g. the
                // server returned the full cached plan on the first call).
                if (complete) {
                    break;
                }
            }

            // An unfinished plan is never cached or marked loaded.
            if (failedWeeks && !complete) throw new Error('Some weeks did not load.');

            if (coachBuildStatusEl) coachBuildStatusEl.hidden = true;
            if (coachPendingLabel !== null) {
                coachPendingLabel = null;
                renderCoachCalendar(coachPlanData);
            }
            writeCoachCache(coachPlanData);
            coachLoaded = true;
            coachLoadedWeekKey = currentPlanWeekKey();
        } catch (err) {
            if (!isCurrentBuild()) return;
            // Clear the in-progress chrome so the error is the only state on
            // screen: the status line would otherwise keep counting, and a
            // failed first batch would leave the loading box spinning.
            if (coachBuildStatusEl) coachBuildStatusEl.hidden = true;
            // The weeks that never arrived stay outlined under the loading
            // section, whose note now says the build stopped — the past
            // weeks and any weeks that did land stay readable.
            console.warn('Coach plan build failed:', err);
            coachLimitMessage = coach(err.limitMessage || '');
            // Nothing of the rebuild landed — show the plan that was there.
            if (coachLimitMessage && !renderedAny && previousPlan) {
                restoreCoachPlan(previousPlan);
                coachErrorEl.textContent = coachLimitMessage;
                coachErrorEl.hidden = false;
                return;
            }
            // Part of the block is on the page. Try again without force, so
            // the server carries on this same build and keeps the weeks it
            // already has instead of starting a new rebuild.
            if (renderedAny) {
                coachLoaded = false;
                coachRetry = () => generateCoachPlan(null, false);
            }
            const pendingNote = coachPendingLabel !== null
                && coachCalendarEl.querySelector('.pacey-cal-pending-note');
            if (pendingNote) {
                coachPendingFailed = true;
                coachPendingLabel = tr(renderedAny ? "Some weeks didn't load" : "Couldn't build your plan");
                updateCoachPendingNote();
            } else {
                coachPendingLabel = null;
                if (!renderedAny) coachCalendarEl.innerHTML = '';
                showLoadError(coachErrorEl, tr(renderedAny
                    ? 'Some weeks didn\'t load.'
                    : 'Failed to build your plan.'), coachRetry, coachLimitMessage);
            }
        } finally {
            // Only the current build owns the in-flight flag — a superseded
            // build finishing late must not clear it under the new one.
            if (isCurrentBuild()) coachGenerating = false;
        }
    }

    // Repaint and re-cache the plan a declined rebuild would have replaced.
    function restoreCoachPlan(data) {
        coachPendingLabel = null;
        coachPlanData = data;
        renderCoachCalendar(coachPlanData);
        writeCoachCache(coachPlanData);
        coachLoaded = true;
        coachLoadedWeekKey = currentPlanWeekKey();
    }

    // Post-race the calendar is a training log rather than a schedule, so its
    // history comes from whatever is already loaded — no fetch is needed. The
    // activity list (always the freshest copy) is merged with any history the
    // cached/generated plan still holds, keyed by activity id so a run known
    // to both never duplicates; the loaded list wins the merge because its
    // fields are current.
    // The Plan page doubles as the training log whenever there is no block to
    // plan — post-race (the block is done) or no-goal mode (there is no race
    // to build one toward). In both cases history renders from data already
    // loaded and nothing is generated.
    function historyOnlyPlanMode() {
        return isNoGoalMode() || postRaceState(raceGoal, fullActivitiesLoaded).isPostRace;
    }

    function postRacePlanData() {
        const cached = coachPlanData || readCoachCache();
        const merged = new Map();
        // Rows from either source can carry `id` or `activity_id` (saved race
        // results use the latter) — fall back to start_time only when neither
        // exists so the same run never double-renders.
        const rowKey = (r) => {
            const id = r.id != null ? r.id : r.activity_id;
            return id != null ? String(id) : `t:${r.start_time || ''}`;
        };
        ((cached && cached.history) || []).forEach(r => {
            if (!r) return;
            merged.set(rowKey(r), r);
        });
        (fullActivitiesLoaded || []).forEach(a => {
            if (!a || !a.start_time) return;
            merged.set(rowKey(a), a);
        });
        let history = [...merged.values()];
        // Demo mode never builds a real plan, so its history comes from the
        // mock; without this the calendar would be empty.
        if (!history.length && window.__demoMode) history = getMockCoachHistory();
        return { history, plan: {} };
    }

    // Render the post-race calendar from the merged history. The data is kept
    // on coachPlanData so the "Show more" pager can walk back through it — but
    // an empty merge while the first activities fetch is still in flight is
    // NOT latched as loaded, or opening the page early would pin a blank
    // calendar even after the runs arrive.
    function renderPostRacePlan() {
        const data = postRacePlanData();
        if (data.history.length || activitiesLoaded) {
            // Keep any plan fields the cache still carries — post-race drops
            // them at render, but the data survives if a goal change sends the
            // page back into pre-race mode.
            coachPlanData = { ...data, plan: (coachPlanData && coachPlanData.plan) || data.plan };
            coachLoaded = true;
            coachLoadedWeekKey = currentPlanWeekKey();
        }
        renderCoachCalendar(data);
    }

    // If the runner opened the Plan page before the first activities landed,
    // its post-race history drew empty — refresh it once the list arrives.
    function repaintPlanIfVisible() {
        if (getPageFromHash() !== 'plan') return;
        if (historyOnlyPlanMode()) renderPostRacePlan();
        // A live plan needs the list too, to tell rest days from missed ones.
        else if (coachLoaded && coachPlanData && !coachGenerating && !coachEditingDate && !planMoveSaving) {
            renderCoachCalendar(coachPlanData);
        }
    }

    // Open the plan page — resets the past history window to 2 weeks.
    // Called every time the user navigates to the Plan tab. If the plan is
    // already loaded, we just re-render from the cached data (no refetch);
    // otherwise we kick off the initial generation. The page opens at the
    // top (navigateTo resets the window scroll), led by the race card.
    function openPlanPage() {
        planPastDays = 14;
        // The review cycle is the calendar week — a plan loaded under last
        // week's Monday is stale, so drop it and let the paths below
        // regenerate (the server re-evaluates the latest 14 days).
        if (coachLoadedWeekKey !== currentPlanWeekKey()) {
            coachLoaded = false;
            coachPlanData = null;
        }
        // Post-race and no-goal both mean there is no block left to build.
        // Generating one would produce sessions the runner never asked for and
        // cannot act on, and it would spend an AI call doing it. The calendar
        // still renders — it is the training log now rather than a schedule —
        // from whatever history we already hold.
        if (historyOnlyPlanMode()) {
            renderPostRacePlan();
            return;
        }
        // A real goal means the history-only note no longer applies — hide
        // it up front rather than leaving it on screen through the build
        // (or after a failed one, when no calendar re-render ever lands).
        const planHistoryNote = $('#pacey-plan-history-note');
        if (planHistoryNote) planHistoryNote.hidden = true;
        if (coachLoaded && coachPlanData) {
            renderCoachCalendar(coachPlanData);
        } else {
            generateCoachPlan(coachPrefs, false);
        }
    }

    // The plan calendar scrolls with the page rather than inside its own box, so
    // a scroll correction has to be applied to whichever ancestor actually
    // overflows rather than to the calendar itself.
    function planScrollContainer() {
        let el = coachCalendarEl.parentElement;
        while (el && el !== document.body) {
            const oy = getComputedStyle(el).overflowY;
            if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el;
            el = el.parentElement;
        }
        return document.scrollingElement || document.documentElement;
    }

    // data-date of the first day row still visible at the top of the scroller —
    // the row the view is anchored to.
    function planTopVisibleRowDate(scroller) {
        const edge = scroller === document.scrollingElement
            ? 0
            : scroller.getBoundingClientRect().top;
        for (const row of coachCalendarEl.querySelectorAll('.pacey-cal-row')) {
            if (row.getBoundingClientRect().bottom > edge + 1) return row.dataset.date;
        }
        return null;
    }

    function planRowTop(date) {
        const row = coachCalendarEl.querySelector(`.pacey-cal-row[data-date="${date}"]`);
        return row ? row.getBoundingClientRect().top : null;
    }

    // "Show more" on the plan page — extends the past history window by 2 weeks
    // and re-renders. Nothing is fetched: the activities for these weeks already
    // arrived with the plan (see _ui_history_from_cache on the server), so this
    // only reveals weeks the client was already holding.
    //
    // The older weeks are inserted ABOVE the current ones, which shifts the
    // whole calendar down by their height. The view is re-anchored afterwards to
    // the topmost visible row, so the dates under the runner's eyes stay put and
    // the newly revealed weeks simply appear above them. Without that correction
    // the content jumps and then a smooth scroll animates on top of the jump,
    // which is what made this feel wrong.
    if (planShowMoreBtn) {
        planShowMoreBtn.addEventListener('click', () => {
            if (!coachPlanData) return;

            const scroller = planScrollContainer();
            const anchorDate = planTopVisibleRowDate(scroller);
            const before = anchorDate ? planRowTop(anchorDate) : null;

            planPastDays += 14;
            renderCoachCalendar(coachPlanData);

            if (anchorDate && before !== null) {
                const after = planRowTop(anchorDate);
                if (after !== null) scroller.scrollTop += after - before;
            }
        });
    }

    function renderCoachCalendar(data, opts = {}) {
        if (!coachCalendarEl) return;
        const history = data.history || [];
        const plan = data.plan || {};
        // pending: a build is still filling the block — days inside it that
        // have no workout yet are drawn as outlines under the loading veil.
        // arriving: this render belongs to a build, so days whose workout is
        // new since the last render play the reveal.
        // A build that stopped short stays marked through later re-renders (an
        // edit, "Show more"), so the note and its retry button do not vanish.
        const pending = (!!opts.pending || coachPendingFailed) && !historyOnlyPlanMode();
        const arriving = !!opts.arriving;
        // History-only modes — post-race or no-goal — carry no workouts. The
        // calendar still renders (the training history is what it is for now),
        // but a session beyond the block would be advice about a plan that no
        // longer exists or was never built.
        const planDays = historyOnlyPlanMode() ? [] : (plan.days || []);

        // Index history and plan by local date
        const historyByDate = {};
        history.forEach(r => {
            const key = r.start_time ? localDateKey(parseDate(r.start_time)) : null;
            if (!key) return;
            (historyByDate[key] = historyByDate[key] || []).push(r);
        });
        const planByDate = {};
        planDays.forEach(d => { planByDate[d.date] = d; });

        // Vertical agenda grouped into weeks (Monday start). The past
        // window is controlled by planPastDays (default 14 = 2 weeks);
        // the "Show more" button extends it. We go back to the Monday of
        // the oldest visible week, through the Sunday of the upcoming
        // week (always strictly after today — matching the backend's
        // next-Monday anchor).
        const today = demoClockNow();
        today.setHours(0, 0, 0, 0);
        // How far back the runner has paged to. Kept separate from `start`
        // below, so the "Show more" gate can ask how far back it has *asked* to
        // go independently of how far back there is data to show.
        const desiredStart = new Date(today);
        desiredStart.setDate(desiredStart.getDate() - (planPastDays - 1));
        desiredStart.setDate(desiredStart.getDate() - ((desiredStart.getDay() + 6) % 7)); // back to Monday

        // Oldest week we actually hold activities for. Rendering weeks before it
        // would add blocks that can never hold a card, which is what made the
        // top of the history look empty. The clamp stays Monday-aligned, or the
        // week blocks and their "Week N" labels would drift off the Mon-Sun grid.
        const oldestKey = Object.keys(historyByDate).sort()[0] || null;
        const oldestMonday = oldestKey ? mondayOfKey(oldestKey) : null;
        const start = oldestMonday && oldestMonday > desiredStart ? oldestMonday : desiredStart;

        const daysUntilMonday = ((8 - today.getDay()) % 7) || 7;
        const nextMonday = new Date(today);
        nextMonday.setDate(today.getDate() + daysUntilMonday);
        let end = new Date(nextMonday);
        end.setDate(end.getDate() + 6); // Sunday of the upcoming week
        // With a full-block plan the calendar extends through race day so the
        // whole season is visible; otherwise it stops at the upcoming week.
        if (plan.plan_end) {
            const planEndDate = parseDate(plan.plan_end + 'T00:00:00');
            if (planEndDate > end) end = planEndDate;
        }

        const weeks = [];
        const cursor = new Date(start);
        while (cursor <= end) {
            const week = [];
            for (let i = 0; i < 7; i++) {
                const key = localDateKey(cursor);
                week.push({ date: key, history: historyByDate[key] || [], plan: planByDate[key] || null });
                cursor.setDate(cursor.getDate() + 1);
            }
            weeks.push(week);
        }

        // Which days still wait for their workout: from today through the end
        // of the block, any day the build has not delivered yet. Past days
        // are never pending — they keep their usual history rendering.
        const pendingTodayKey = localDateKey(today);
        const planEndKey = plan.plan_end || null;
        const isPendingDay = (day) => pending && planEndKey
            && day.date >= pendingTodayKey && day.date <= planEndKey && !day.plan;
        weeks.forEach(week => week.forEach(day => {
            day.pending = isPendingDay(day);
            day.arrived = arriving && !!day.plan && !coachShownPlanDates.has(day.date);
        }));

        // Each week block gets its own "Sync week" row, so the user pushes
        // workouts week by week instead of all at once, plus a heading that
        // names the week, its date range, and the training phase (derived
        // from days left at the week start, mirroring the backend's phase
        // boundaries) so the runner always knows where they are in the block.
        const todayKey = localDateKey(today);
        // Only the current calendar week may be synced — future weeks are
        // preview-only because the whole block regenerates at the start of
        // the next week anyway.
        const currentWeekMondayKey = localDateKey(mondayOfKey(todayKey));
        const planStartDate = plan.plan_start ? parseDate(plan.plan_start + 'T00:00:00') : new Date(today);
        const planStartMonday = new Date(planStartDate);
        planStartMonday.setDate(planStartDate.getDate() - ((planStartDate.getDay() + 6) % 7));
        const raceDateObj = plan.race_date ? parseDate(plan.race_date + 'T00:00:00') : null;
        const dayMs = 86400000;

        const renderWeekBlock = (week) => {
            const weekStartDate = parseDate(week[0].date + 'T00:00:00');
            const inSyncWindow = week[0].date === currentWeekMondayKey;
            const weekNumber = trainingWeekNumber(week[0].date, plan);
            const weekLabel = weekNumber >= 1 ? tr('Week {n}', { n: weekNumber }) : tr('History');
            const weekEndDate = new Date(weekStartDate);
            weekEndDate.setDate(weekStartDate.getDate() + 6);
            // 12月14日–20日: Chinese leaves the month out of the second date.
            const rangeLabel = siteLang.isZh
                ? `${weekStartDate.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' })}–${weekEndDate.toLocaleDateString(siteLang.locale, { ...(weekEndDate.getMonth() === weekStartDate.getMonth() ? {} : { month: 'short' }), day: 'numeric' })}`
                : `${weekStartDate.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' })} – ${weekEndDate.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' })}`;
            const daysLeft = raceDateObj ? Math.round((raceDateObj - weekStartDate) / dayMs) : null;
            const phaseLabel = daysLeft != null ? phaseForDaysLeft(daysLeft, plan.phase_boundaries) : null;
            // Sendable: today/future, non-rest, with a workout, and not
            // already synced with the current content (edits change the
            // fingerprint, so an updated workout is sendable again).
            // A day whose synced workout has moved away also needs a sync, to
            // take the old one off the Garmin calendar.
            const sendable = week.filter(day =>
                day.date >= todayKey && day.plan
                && (day.plan.is_rest || !day.plan.workout
                    ? coachSyncedDates.has(day.date)
                    : coachSyncedDates.get(day.date) !== workoutFingerprint(day.plan.workout)));
            // Only the current week gets a button, and only when there
            // is something to sync — future weeks are preview-only and show
            // no button at all (a disabled one would just confuse the runner).
            const showButton = inSyncWindow && sendable.length > 0;
            const weekPending = week.some(day => day.pending);
            // Collapsed by default except the current week; the runner's own
            // toggles (planWeekOpen / planWeekClosed) win over the default.
            const weekKey = week[0].date;
            // Weeks still being built stay open: the loading veil is placed
            // from the first pending row's position, which a collapsed week
            // has none of.
            const weekOpen = planWeekOpen.has(weekKey) || weekPending
                || (inSyncWindow && !planWeekClosed.has(weekKey));
            // Short summary for the header: runs done or still planned, and their km.
            let weekRuns = 0;
            let weekKm = 0;
            week.forEach(day => {
                if (day.history.length) {
                    day.history.forEach(r => { weekRuns += 1; weekKm += Number(r.distance) || 0; });
                } else if (day.date >= todayKey && day.plan && !day.plan.is_rest && day.plan.workout) {
                    weekRuns += 1;
                    weekKm += Number(day.plan.workout.distance_km) || 0;
                }
            });
            const weekSummary = weekPending && !weekRuns
                ? tr('Planning…')
                : (weekRuns
                    ? `${weekRuns === 1 ? tr('{n} run', { n: weekRuns }) : tr('{n} runs', { n: weekRuns })}${weekKm > 0 ? ` · ${Math.round(weekKm)} km` : ''}`
                    : tr(week[6].date < todayKey ? 'No road runs' : 'Rest week'));
            const weekBodyId = `pacey-cal-week-body-${weekKey}`;
            return `
                <div class="pacey-cal-week-block${weekPending ? ' pacey-cal-week-block--pending' : ''}" data-week-start="${weekKey}">
                    <button type="button" class="pacey-cal-week-head pacey-cal-week-toggle"
                            aria-expanded="${weekOpen ? 'true' : 'false'}" aria-controls="${weekBodyId}">
                        <span class="pacey-cal-week-head-main">
                            <span class="pacey-cal-week-title">${weekLabel}</span>
                            ${phaseLabel ? `<span class="pacey-cal-week-phase">${tr(phaseLabel)}</span>` : ''}
                        </span>
                        <span class="pacey-cal-week-head-sub">
                            <span class="pacey-cal-week-range">${rangeLabel}</span>
                            <span class="pacey-cal-week-summary">${weekSummary}</span>
                        </span>
                        <svg class="pacey-cal-week-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
                    </button>
                    <div class="pacey-cal-week-body pacey-disclosure${weekOpen ? ' is-open' : ''}" id="${weekBodyId}"${weekOpen ? '' : ' inert aria-hidden="true"'}>
                      <div class="pacey-disclosure-inner">
                    ${week.map(day => renderDayRow(day)).join('')}
                    ${showButton ? `
                    <div class="pacey-cal-week-send">
                        <button type="button" class="pacey-btn pacey-btn-primary pacey-cal-week-send-btn" data-week-start="${week[0].date}" title="${tr("Sync this week's workouts to Garmin")}">
                            <span class="pacey-btn-text">${tr('Sync to Garmin')}</span>
                            <span class="pacey-btn-spinner" hidden></span>
                        </button>
                        <span class="pacey-coach-schedule-status" hidden></span>
                    </div>` : ''}
                      </div>
                    </div>
                </div>
            `;
        };

        // Weeks before this one fold into one summary row, so the page opens on
        // the current week instead of two weeks of past runs. The plan starts
        // afresh each week, so its first Monday is this week's. The fold
        // remembers its state across re-renders.
        const planStartKey = localDateKey(planStartMonday);
        const weekIsHistory = (week) => week[0].date < planStartKey;
        const historyWeeks = weeks.filter(weekIsHistory);
        const planWeeks = weeks.filter(week => !weekIsHistory(week));
        let historyHtml = '';
        if (historyWeeks.length) {
            const pastRuns = historyWeeks.flatMap(week => week.flatMap(day => day.history));
            const pastKm = pastRuns.reduce((sum, r) => sum + (Number(r.distance) || 0), 0);
            const summary = [
                historyWeeks.length === 1 ? tr('{n} earlier week', { n: historyWeeks.length }) : tr('{n} earlier weeks', { n: historyWeeks.length }),
                pastRuns.length === 1 ? tr('{n} run', { n: pastRuns.length }) : tr('{n} runs', { n: pastRuns.length }),
                `${Math.round(pastKm)} km`,
            ].join(' · ');
            historyHtml = `
                <button class="pacey-cal-history-toggle" id="pacey-cal-history-toggle" type="button"
                        aria-expanded="${planHistoryOpen ? 'true' : 'false'}" aria-controls="pacey-cal-history-body">
                    <span class="pacey-cal-history-summary">${summary}</span>
                    <span class="pacey-cal-history-action">${tr(planHistoryOpen ? 'Hide' : 'Show')}
                        <svg class="pacey-cal-history-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
                    </span>
                </button>
                <div class="pacey-cal-history-body pacey-disclosure${planHistoryOpen ? ' is-open' : ''}" id="pacey-cal-history-body"${planHistoryOpen ? '' : ' inert aria-hidden="true"'}>
                    <div class="pacey-disclosure-inner">${historyWeeks.map(renderWeekBlock).join('')}</div>
                </div>`;
        }

        const wasSkeleton = !!coachCalendarEl.querySelector('.pacey-coach-loading');
        coachCalendarEl.innerHTML = historyHtml + planWeeks.map(renderWeekBlock).join('') + (pending && coachPendingLabel !== null ? `
                <div class="pacey-cal-pending-veil" aria-hidden="true">
                    <div class="pacey-cal-pending-note">
                        <span class="pacey-cal-pending-title">${tr('Building your plan')}</span>
                        <span class="pacey-cal-pending-progress"></span>
                    </div>
                </div>` : '');
        if (wasSkeleton) fadeInContent(coachCalendarEl);
        watchPencilMarks(coachCalendarEl);
        coachCalendarEl.classList.toggle('pacey-coach-calendar--pending', pending);
        coachCalendarEl.setAttribute('aria-busy', pending ? 'true' : 'false');
        updateCoachPendingNote();
        placeCoachPendingVeil();
        weeks.forEach(week => week.forEach(day => {
            if (day.plan) coachShownPlanDates.add(day.date);
        }));
        renderPlanRaceCard(plan);

        // "Show more" appears while there are still older weeks to page back to.
        // It compares the oldest week we hold against how far back the runner
        // has *asked* to go, not against where the window ended up — those two
        // used to be the same value, which is precisely why the button could
        // never appear: the window start was always the Monday on or before the
        // oldest date the server sent, so "is there anything older?" was false
        // by construction.
        if (planShowMoreBtn) {
            // Not while the block is still an outline: "Show more" re-renders
            // the loaded plan, which does not exist yet.
            const hasOlder = !!(oldestMonday && oldestMonday < desiredStart) && !plan.provisional;
            // Older weeks only make sense once the folded history is open.
            planHasOlderHistory = hasOlder;
            planShowMoreBtn.hidden = !hasOlder || !planHistoryOpen;
            planShowMoreBtn.textContent = tr('Show more');
            planShowMoreBtn.disabled = false;
        }
    }

    // Header line for the full-block plan: countdown to race day, current
    // Race status card — the plan page header block: race name + meta,
    // current fitness chips, the AI coach line, and drift advice. Hidden
    // for the short-window fallback (a plan with no race target).
    // The route lives in one of two places: under the race card's meta on
    // phones and mid widths (so the phases read with the countdown), or in
    // its own "The block" card at the top of the side column from 75rem.
    // One element moves rather than being drawn twice, so its SVG filter id
    // stays unique.
    function placePlanRoute() {
        if (!planRouteEl) return;
        const wide = !!(planWideQuery && planWideQuery.matches);
        if (wide && planBlockRouteEl) {
            if (planRouteEl.parentElement !== planBlockRouteEl) planBlockRouteEl.appendChild(planRouteEl);
        } else if (planRaceCardEl) {
            const head = planRaceCardEl.querySelector('.pacey-plan-race-head');
            if (head && head.nextElementSibling !== planRouteEl) head.insertAdjacentElement('afterend', planRouteEl);
        }
        if (planBlockEl) {
            planBlockEl.hidden = !wide || planRouteEl.hidden || !planRaceCardEl || planRaceCardEl.hidden;
        }
    }
    if (planWideQuery) {
        const onWideChange = () => placePlanRoute();
        if (planWideQuery.addEventListener) planWideQuery.addEventListener('change', onWideChange);
        else if (planWideQuery.addListener) planWideQuery.addListener(onWideChange);
    }

    function renderPlanRaceCard(plan) {
        renderPlanRaceCardContent(plan);
        placePlanRoute();
    }

    function renderPlanRaceCardContent(plan) {
        if (!planRaceCardEl) return;
        const postRace = postRaceState(raceGoal, fullActivitiesLoaded);
        const daysToRace = plan.days_to_race;
        const planHistoryNote = $('#pacey-plan-history-note');

        // No-goal mode: no race to count down to and no block to summarize —
        // the page leads with a small training-log note instead of the card.
        if (isNoGoalMode()) {
            planRaceCardEl.hidden = true;
            if (planRouteEl) planRouteEl.hidden = true;
            if (planRaceSkeletonEl) planRaceSkeletonEl.hidden = true;
            renderFitnessDrawer({});
            renderTrajectoryNote({});
            renderPlanUpNext(null);
            if (planInsightEl) { planInsightEl.hidden = true; planInsightEl.textContent = ''; }
            // There is no plan, so the prefs/edit control goes with the card.
            if (planEditBtn) planEditBtn.hidden = true;
            if (planHistoryNote) planHistoryNote.hidden = false;
            return;
        }
        if (planHistoryNote) planHistoryNote.hidden = true;

        // Post-race the card summarises the race instead of counting down to it,
        // and it no longer depends on a plan — there is no plan to depend on, so
        // every figure comes from the goal and the result instead.
        if (postRace.isPostRace) {
            if (planRouteEl) planRouteEl.hidden = true;
            if (planRaceSkeletonEl) planRaceSkeletonEl.hidden = true;
            planRaceNameEl.textContent = (raceGoal && raceGoal.race_name) || tr('Your race');
            planRaceMetaEl.textContent = [
                raceGoal ? goalDistanceLabel(raceGoal) : '',
                raceGoal && raceGoal.race_date
                    ? new Date(raceGoal.race_date + 'T00:00:00').toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' })
                    : '',
                // While the activity lookup is in flight the card says so;
                // a landed lookup with no match states that plainly rather
                // than implying a finish the data doesn't have.
                postRace.detected
                    ? tr('{time} finish', { time: formatFinishTime((postRace.raceResult.duration_min || 0) * 60) })
                    : tr(postRace.pending ? 'Checking for a race result' : 'No race result linked'),
                raceVerdict(postRace),
            ].filter(Boolean).join(' · ');
            // The drawer showed the paces the block was built around, and the
            // trajectory projected whether the goal was reachable — both are moot
            // now. renderFitnessDrawer hides itself on an empty object.
            renderFitnessDrawer({});
            renderTrajectoryNote({});
            renderPlanUpNext(null);
            if (planInsightEl) { planInsightEl.hidden = true; planInsightEl.textContent = ''; }
            // "Customize plan" opens the prefs modal that rebuilds the block.
            // There is no block to rebuild, so the control goes with it.
            if (planEditBtn) planEditBtn.hidden = true;
            planRaceCardEl.hidden = false;
            return;
        }

        if (planEditBtn) planEditBtn.hidden = false;

        if (daysToRace == null || !plan.race_date || !raceGoal) {
            planRaceCardEl.hidden = true;
            // The paces note now sits outside the card, so it has to be
            // hidden alongside it rather than inheriting the card's state.
            renderFitnessDrawer({});
            renderTrajectoryNote({});
            return;
        }
        const fitness = plan.fitness || {};
        planRaceNameEl.textContent = raceGoal.race_name || tr('Your goal race');
        const phaseLabel = String(plan.race_phase || 'build').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        const raceDateLabel = raceGoal.race_date
            ? new Date(raceGoal.race_date + 'T00:00:00').toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' })
            : '';
        // The countdown leads the meta line as the card's one big number
        // (the way race apps put "weeks to your A race" first); distance,
        // goal pace and date follow as supporting detail.
        const countdown = daysToRace === 0
            ? `<span class="pacey-plan-race-countdown">${tr('Race day')}</span>`
            : tr('{days} to go', { days: `<span class="pacey-plan-race-countdown">${daysToRace === 1 ? tr('{n} day', { n: daysToRace }) : tr('{n} days', { n: daysToRace })}</span>` });
        const goalDistance = goalDistanceLabel(raceGoal);
        const distanceAtPace = !fitness.goal_pace ? goalDistance
            : goalDistance ? tr('{distance} at {pace}/km', { distance: goalDistance, pace: fitness.goal_pace })
            : tr('at {pace}/km', { pace: fitness.goal_pace });
        planRaceMetaEl.innerHTML = [
            countdown,
            escapeHtml(tr(phaseLabel + ' phase')),
            escapeHtml(distanceAtPace),
            escapeHtml(raceDateLabel),
        ].filter(Boolean).join(' · ');

        renderPlanUpNext(plan);
        renderPlanRoute(plan);

        // Before the first week lands the card is drawn from the goal alone.
        // Paces, the coach line and the trajectory need the built plan, so a
        // skeleton holds their place (unless a coach line from the plan being
        // rebuilt is still showing) and nothing is asked of the AI yet.
        if (plan.provisional) {
            renderFitnessDrawer({});
            renderTrajectoryNote({});
            if (planRaceSkeletonEl) {
                planRaceSkeletonEl.innerHTML = skeletonCopy(145);
                planRaceSkeletonEl.hidden = !!(planInsightEl && !planInsightEl.hidden
                    && planInsightEl.textContent.trim());
            }
            planRaceCardEl.hidden = false;
            return;
        }
        if (planRaceSkeletonEl) planRaceSkeletonEl.hidden = true;

        renderFitnessDrawer(fitness);
        planRaceCardEl.hidden = false;

        renderTrajectoryNote(plan);
        loadPlanInsight();
    }

    // The block as a sketched route on the race card: a hand-drawn trail from
    // two weeks ago to race day. The stretch already run is solid ink and the
    // road ahead is dashed; a checkpoint ring marks where each phase begins,
    // labelled with the phase and its start date, and a red circle marks
    // today. Positions are true to the calendar, so phase lengths read
    // honestly. Phase starts mirror phaseForDaysLeft: taper is the last
    // taper_days before the race, sharpen the sharpen_days before that, then
    // specificity; everything earlier is build.
    function renderPlanRoute(plan) {
        if (!planRouteEl) return;
        if (!plan || !plan.race_date) { planRouteEl.hidden = true; return; }
        const dayMs = 86400000;
        const today = demoClockNow();
        today.setHours(0, 0, 0, 0);
        const race = parseDate(plan.race_date + 'T00:00:00');
        if (!(race > today)) { planRouteEl.hidden = true; return; }
        const start = new Date(today);
        start.setDate(today.getDate() - 14);
        const span = (race - start) / dayMs;
        const frac = (d) => Math.min(1, Math.max(0, ((d - start) / dayMs) / span));

        const b = plan.phase_boundaries || { taper_days: 7, sharpen_days: 14, specificity_days: 22 };
        const offset = (days) => { const d = new Date(race); d.setDate(race.getDate() - days); return d; };
        const taperStart = offset(b.taper_days);
        const sharpenStart = offset(b.taper_days + b.sharpen_days);
        const specStart = offset(b.taper_days + b.sharpen_days + (b.specificity_days || 0));
        const short = (d) => d.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
        // On the sketch itself Chinese dates are plain numbers (1/10), and sit a
        // little lower, because its characters are wider and taller.
        const mark = (d) => (siteLang.isZh ? d.toLocaleDateString(siteLang.locale, { month: 'numeric', day: 'numeric' }) : short(d));
        const dateDrop = siteLang.isZh ? 17 : 14;
        const checkpoints = [
            { name: 'specificity', date: specStart, show: (b.specificity_days || 0) > 0 },
            { name: 'sharpen', date: sharpenStart, show: b.sharpen_days > 0 },
            { name: 'taper', date: taperStart, show: true },
        ].filter(c => c.show && c.date > start && c.date < race);

        // The trail: a gentle hand-drawn wave across the card.
        const W = 340, H = 136, x0 = 14, x1 = W - 30, base = 72, amp = 16;
        const pt = (f) => ({
            x: x0 + f * (x1 - x0),
            y: base + amp * Math.sin(f * Math.PI * 2.4 + 0.6) - f * 10,
        });
        const pathFor = (f0, f1) => {
            const steps = Math.max(2, Math.ceil((f1 - f0) * 60));
            let d = '';
            for (let i = 0; i <= steps; i++) {
                const p = pt(f0 + (f1 - f0) * (i / steps));
                d += `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)} `;
            }
            return d.trim();
        };
        const fToday = frac(today);
        const here = pt(fToday);
        const end = pt(1);
        const phaseNow = phaseForDaysLeft(Math.round((race - today) / dayMs), b);

        // Labels alternate above and below the trail so neighbouring
        // checkpoints (sharpen and taper sit a week apart) never collide.
        // "You're here" takes the side below, so the first checkpoint
        // label goes above.
        const clampX = (x) => Math.min(W - 34, Math.max(34, x));
        const marks = checkpoints.map((c, i) => {
            const f = frac(c.date);
            const p = pt(f);
            // Flip a label above when it would land on "you're here".
            const above = i % 2 === 0 || Math.abs(p.x - here.x) < 56;
            const passed = c.date <= today;
            const ly = above ? p.y - 12 - dateDrop : p.y + 28;
            return `
                <g class="pacey-route-checkpoint${passed ? ' is-passed' : ''}">
                    <line class="pacey-route-tick" x1="${p.x.toFixed(1)}" y1="${p.y.toFixed(1)}" x2="${p.x.toFixed(1)}" y2="${(above ? p.y - 10 : p.y + 10).toFixed(1)}"/>
                    <circle class="pacey-route-ring" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5"/>
                    <text class="pacey-route-label" x="${clampX(p.x).toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle">${tr(c.name)}</text>
                    <text class="pacey-route-date" x="${clampX(p.x).toFixed(1)}" y="${(ly + dateDrop).toFixed(1)}" text-anchor="middle">${mark(c.date)}</text>
                </g>`;
        }).join('');

        const filterId = 'pacey-route-rough';
        // The block card's subline (wide screens): the phase now and the
        // next checkpoint, so the route has words beside it.
        if (planBlockSubEl) {
            const nextMark = checkpoints.find(c => c.date > today);
            const phaseName = String(phaseNow || 'build').replace(/_/g, ' ');
            planBlockSubEl.textContent = [
                tr(phaseName.charAt(0).toUpperCase() + phaseName.slice(1) + ' phase'),
                nextMark ? tr('{phase} starts {date}', { phase: tr(nextMark.name), date: short(nextMark.date) }) : tr('race {date}', { date: short(race) }),
            ].join(' · ');
        }
        planRouteEl.innerHTML = `
            <svg class="pacey-route-svg" viewBox="0 0 ${W} ${H}" role="img"
                 aria-label="${escapeHtml([
                    tr('You are in the {phase} phase, {n} days to race.', { phase: tr(phaseNow), n: plan.days_to_race != null ? plan.days_to_race : Math.round((race - today) / dayMs) }),
                    ...checkpoints.map(c => tr('{phase} starts {date}.', { phase: tr(c.name), date: short(c.date) })),
                ].join(siteLang.isZh ? '' : ' '))}">
                <defs>
                    <filter id="${filterId}" x="-5%" y="-20%" width="110%" height="140%">
                        <feTurbulence type="fractalNoise" baseFrequency="0.04" numOctaves="2" seed="3"/>
                        <feDisplacementMap in="SourceGraphic" scale="2.2"/>
                    </filter>
                </defs>
                <g filter="url(#${filterId})">
                    <path class="pacey-route-ahead" d="${pathFor(fToday, 1)}"/>
                    <path class="pacey-route-walked" d="${pathFor(0, fToday)}"/>
                </g>
                <text class="pacey-route-date pacey-route-date--start" x="${x0}" y="${(pt(0).y - 10).toFixed(1)}">${tr('2 wks ago')}</text>
                ${marks}
                <g class="pacey-route-finish" transform="translate(${end.x.toFixed(1)} ${end.y.toFixed(1)})">
                    <line class="pacey-route-pole" x1="0" y1="0" x2="0" y2="-24"/>
                    <path class="pacey-route-flag" d="M0 -24 L15 -20 L0 -15 Z"/>
                    <text class="pacey-route-label" x="2" y="19" text-anchor="middle">${tr('race')}</text>
                    <text class="pacey-route-date" x="2" y="${19 + dateDrop}" text-anchor="middle">${mark(race)}</text>
                </g>
                <g class="pacey-route-here">
                    <g filter="url(#${filterId})">
                        <ellipse class="pacey-route-here-ring" cx="${here.x.toFixed(1)}" cy="${here.y.toFixed(1)}" rx="14" ry="11"
                                 transform="rotate(-12 ${here.x.toFixed(1)} ${here.y.toFixed(1)})"/>
                    </g>
                    <circle class="pacey-route-here-dot" cx="${here.x.toFixed(1)}" cy="${here.y.toFixed(1)}" r="3.2"/>
                    <text class="pacey-route-here-label" x="${clampX(here.x).toFixed(1)}" y="${(here.y + 32).toFixed(1)}" text-anchor="middle">${tr("you're here")}</text>
                </g>
            </svg>`;
        planRouteEl.hidden = false;
    }

    // Training paces drawer — a pace range per type plus the runs that
    // produced it. Each run links to the activities page.
    function renderFitnessDrawer(fitness) {
        if (!planFitnessEl) return;
        if (!fitness || !(fitness.current_quality_pace || fitness.current_easy_pace)) {
            planFitnessEl.hidden = true;
            if (planRulerEl) planRulerEl.hidden = true;
            return;
        }
        const easyLabel = fitness.current_easy_range
            || (fitness.current_easy_pace ? `≈${fitness.current_easy_pace}` : '--');
        const fastLabel = fitness.current_quality_range
            || (fitness.current_quality_pace ? `≈${fitness.current_quality_pace}` : '--');
        planFitnessSummaryEl.textContent = tr('Long {long} · Speed {speed} · Goal {goal}', { long: easyLabel, speed: fastLabel, goal: fitness.goal_pace || '--' });
        // The ruler says the same thing as the summary line, drawn; the text
        // summary stays only as the fallback when the ruler can't be drawn.
        const rulerDrawn = renderPaceRuler(fitness);
        planFitnessSummaryEl.hidden = rulerDrawn;
        planPaceEasyRangeEl.textContent = easyLabel;
        planPaceFastRangeEl.textContent = fastLabel;
        planPaceEasyRunsEl.innerHTML = buildFitnessRunRows(fitness.current_easy_runs || []);
        planPaceFastRunsEl.innerHTML = buildFitnessRunRows(fitness.current_quality_runs || []);
        const easyRuns = (fitness.current_easy_runs || []).length;
        const fastRuns = (fitness.current_quality_runs || []).length;
        const longFrom = fitness.long_run_min_km;
        planPaceEasyNoteEl.textContent = easyRuns
            ? (longFrom ? tr('Your recent runs of {km} km or more, at any pace.', { km: longFrom })
                : tr('No long runs yet, so these are your easy runs.'))
            : tr('No recent easy runs — goal-based reference only.');
        planPaceEasyNoteEl.hidden = false;
        planPaceFastNoteEl.textContent = fastRuns
            ? (longFrom ? tr('Your recent faster runs under {km} km.', { km: longFrom }) : tr('Your recent faster runs.'))
            : tr('No recent speedwork yet.');
        planPaceFastNoteEl.hidden = false;
        planFitnessEl.hidden = false;
    }

    // "m:ss" → seconds per km (null when it doesn't parse).
    function paceStrToSec(str) {
        const m = /^(\d+):(\d{2})$/.exec(String(str || '').trim());
        return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    }
    function secToPaceStr(sec) {
        const s = Math.round(sec);
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }
    // "6:20–6:50" → [380, 410], fastest first. Falls back to the median
    // alone (a narrow band) when the range is missing.
    function paceRangeSec(range, median) {
        const parts = String(range || '').split(/[–-]/).map(paceStrToSec).filter(v => v != null);
        if (parts.length === 2) return [Math.min(...parts), Math.max(...parts)];
        const m = paceStrToSec(median);
        return m != null ? [m - 4, m + 4] : null;
    }

    // Pace ruler for the Recent paces note: a hand-drawn slow-to-fast scale
    // with the runner's long-run and speed ranges as hatched bands, and a
    // red tick at what the goal asks of each (its one-hour tempo pace, the
    // aerobic base = goal + 50s/km — the same references _build_trajectory
    // judges against). The gap label reads from the median: "13s to go",
    // "on the mark", or "8s quicker", and turns amber once the gap is past
    // the point the trajectory calls behind. Returns false when there is
    // not enough to draw.
    let lastRulerFitness = null;
    let lastRulerWidth = 0;
    if (planRulerEl && window.ResizeObserver) {
        new ResizeObserver(() => {
            if (!lastRulerFitness || planRulerEl.hidden) return;
            const w = Math.max(340, Math.round(planRulerEl.clientWidth || 0));
            if (Math.abs(w - lastRulerWidth) > 6) renderPaceRuler(lastRulerFitness);
        }).observe(planRulerEl);
    }

    function renderPaceRuler(fitness) {
        if (!planRulerEl) return false;
        const goal = paceStrToSec(fitness.goal_pace);
        const tempo = paceStrToSec(fitness.goal_quality_pace) || (goal != null ? goal + 5 : null);
        const longRange = paceRangeSec(fitness.current_easy_range, fitness.current_easy_pace);
        const fastRange = paceRangeSec(fitness.current_quality_range, fitness.current_quality_pace);
        if (goal == null || tempo == null || !longRange || !fastRange) {
            planRulerEl.hidden = true;
            return false;
        }
        const base = goal + 50;
        const rows = [
            { label: 'Long runs', range: longRange, median: paceStrToSec(fitness.current_easy_pace), ref: base, refName: 'base', behindAt: 45 },
            { label: 'Speed', range: fastRange, median: paceStrToSec(fitness.current_quality_pace), ref: tempo, refName: 'tempo', behindAt: 25 },
        ];

        // Scale: everything on screen plus a little air, snapped to 15s.
        const fastest = Math.min(goal, longRange[0], fastRange[0], tempo) - 10;
        const slowest = Math.max(longRange[1], fastRange[1], base) + 10;
        const lo = Math.floor(fastest / 15) * 15;
        const hi = Math.ceil(slowest / 15) * 15;
        const span = hi - lo;
        // Drawn at the note's real width (never narrower than the phone
        // layout it was designed at), so the ruler fills its card at any
        // width without its handwriting scaling up.
        lastRulerFitness = fitness;
        const W = Math.max(340, Math.round(planRulerEl.clientWidth || 0));
        lastRulerWidth = W;
        const x0 = 16, x1 = W - 16;
        const x = (sec) => x0 + ((hi - sec) / span) * (x1 - x0);
        const f1 = (n) => n.toFixed(1);

        const rowSvg = rows.map((r, i) => {
            const y = 50 + i * 70;
            const xs = x(r.range[1]);
            const xe = x(r.range[0]);
            const hatch = [];
            for (let hx = xs + 4; hx + 7 < xe - 2; hx += 7) hatch.push(`M${f1(hx)} ${y - 5} L${f1(hx + 7)} ${y + 5}`);
            const rx = x(r.ref);
            const refRight = rx > W / 2;
            const diff = r.median != null ? Math.round(r.median - r.ref) : null;
            let gap = '';
            if (diff != null) gap = diff > 2 ? tr('{n}s to go', { n: diff }) : diff >= -2 ? tr('on the mark') : tr('{n}s quicker', { n: -diff });
            const gapBehind = diff != null && diff > r.behindAt;
            // The gap sits beside the band on whichever side has room.
            const gapAtFastEnd = xe + 8 < W - 70;
            return `
                <text class="pacey-ruler-row-label" x="${x0 - 10}" y="${y - 24}">${tr(r.label)}</text>
                <g filter="url(#pacey-ruler-rough)">
                    <rect class="pacey-ruler-band" x="${f1(xs)}" y="${y - 7}" width="${f1(Math.max(6, xe - xs))}" height="14" rx="6"/>
                    ${hatch.length ? `<path class="pacey-ruler-hatch" d="${hatch.join(' ')}"/>` : ''}
                </g>
                <line class="pacey-ruler-ref" x1="${f1(rx)}" y1="${y - 13}" x2="${f1(rx)}" y2="${y + 13}"/>
                <text class="pacey-ruler-ref-label" x="${f1(rx + (refRight ? -4 : 4))}" y="${y + 28}" text-anchor="${refRight ? 'end' : 'start'}">${tr(r.refName)} ${secToPaceStr(r.ref)}</text>
                ${gap ? `<text class="pacey-ruler-gap${gapBehind ? ' pacey-ruler-gap--behind' : ''}" x="${f1(gapAtFastEnd ? Math.max(xe, rx) + 8 : xs - 8)}" y="${y + 5}" text-anchor="${gapAtFastEnd ? 'start' : 'end'}">${gap}</text>` : ''}`;
        }).join('');

        const axisY = 172;
        const step = span <= 150 ? 5 : 10;
        const labelEvery = span <= 240 ? 30 : 60;
        let ticks = '';
        for (let sec = lo; sec <= hi; sec += step) {
            const major = sec % labelEvery === 0;
            ticks += `<line class="pacey-ruler-tick" x1="${f1(x(sec))}" y1="${axisY}" x2="${f1(x(sec))}" y2="${axisY - (major ? 8 : 4)}"/>`;
            if (major) ticks += `<text class="pacey-ruler-axis-label" x="${f1(x(sec))}" y="${axisY + 16}" text-anchor="middle">${secToPaceStr(sec)}</text>`;
        }
        const gx = x(goal);
        const aria = tr('Long runs {from} to {to} per km against a {base} aerobic base.', { from: secToPaceStr(longRange[0]), to: secToPaceStr(longRange[1]), base: secToPaceStr(base) })
            + (siteLang.isZh ? '' : ' ')
            + tr('Speed work {from} to {to} per km against a {tempo} goal tempo. Goal pace {goal}.', { from: secToPaceStr(fastRange[0]), to: secToPaceStr(fastRange[1]), tempo: secToPaceStr(tempo), goal: secToPaceStr(goal) });

        planRulerEl.innerHTML = `
            <svg class="pacey-ruler-svg" viewBox="0 0 ${W} 204" role="img" aria-label="${escapeHtml(aria)}">
                <defs>
                    <filter id="pacey-ruler-rough" x="-5%" y="-30%" width="110%" height="160%">
                        <feTurbulence type="fractalNoise" baseFrequency="0.04" numOctaves="2" seed="7"/>
                        <feDisplacementMap in="SourceGraphic" scale="2"/>
                    </filter>
                </defs>
                ${rowSvg}
                <g filter="url(#pacey-ruler-rough)"><path class="pacey-ruler-axis" d="M${x0 - 4} ${axisY} L${x1 + 4} ${axisY}"/></g>
                ${ticks}
                <g class="pacey-ruler-goal" transform="translate(${f1(gx)} ${axisY})">
                    <line x1="0" y1="0" x2="0" y2="-20"/>
                    <path d="M0 -20 L12 -16 L0 -12 Z"/>
                </g>
                <text class="pacey-ruler-axis-label" x="${x0 - 4}" y="${axisY + 30}">${tr('← slower')}</text>
                <text class="pacey-ruler-axis-label" x="${x1 + 4}" y="${axisY + 30}" text-anchor="end">${tr('faster →')}</text>
            </svg>`;
        planRulerEl.hidden = false;
        return true;
    }

    // Up next — the next two workouts from today, as slips inside the race
    // card. They have no drag handle (rescheduling stays in the calendar);
    // tapping one scrolls to that day in the calendar and flashes the row.
    function renderPlanUpNext(plan) {
        if (!planNextEl) return;
        if (!plan || !Array.isArray(plan.days)) { planNextEl.hidden = true; return; }
        const todayKey = localDateKey(demoClockNow());
        const upcoming = plan.days
            .filter(d => d.date >= todayKey && d.workout && !d.is_rest)
            .sort((a, b) => a.date.localeCompare(b.date))
            .slice(0, 2);
        if (!upcoming.length) { planNextEl.hidden = true; return; }
        const todayPlan = plan.days.find(d => d.date === todayKey);
        const todayRest = todayPlan && (todayPlan.is_rest || !todayPlan.workout);
        const slips = upcoming.map(d => {
            const w = d.workout;
            const parts = d.date.split('-').map(Number);
            const dateObj = new Date(parts[0], parts[1] - 1, parts[2]);
            const when = d.date === todayKey
                ? tr('Today')
                : dateObj.toLocaleDateString(siteLang.locale, { weekday: 'short' });
            const dayLabel = dateObj.toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' });
            const tagClass = WORKOUT_TAG_CLASS[w.type] || 'pacey-run-tag--easy';
            const pace = w.target_pace_min_per_km || '--';
            return `
                <button class="pacey-plan-next-item" type="button" data-date="${escapeHtml(d.date)}"
                        aria-label="${escapeHtml(tr('{day} {date}: {workout}. Show in calendar', { day: when, date: dayLabel, workout: formatWorkoutTitle(w.title || w.type) }))}">
                    <span class="pacey-plan-next-when">
                        <span class="pacey-plan-next-dow">${when}</span>
                        <span class="pacey-plan-next-date">${dayLabel}</span>
                    </span>
                    <span class="pacey-cal-card pacey-cal-card--suggested pacey-plan-next-card">
                        <span class="pacey-cal-card-body">
                            <span class="pacey-cal-card-title-row">
                                <span class="pacey-cal-card-title">${escapeHtml(formatWorkoutTitle(w.title || w.type))}</span>
                                <span class="pacey-run-tag ${tagClass}">${escapeHtml(workoutTypeName(w.type))}</span>
                            </span>
                            <span class="pacey-cal-card-row">
                                <span class="pacey-cal-card-meta">${w.distance_km ? `${escapeHtml(planKm(w.distance_km))} km · ` : ''}${escapeHtml(pace)}/km</span>
                            </span>
                        </span>
                    </span>
                </button>`;
        }).join('');
        planNextEl.innerHTML = `
            <span class="pacey-plan-next-title">${tr('Up next')}</span>
            ${todayRest ? `<span class="pacey-plan-next-sub">${tr('Today is a rest day.')}</span>` : ''}
            <div class="pacey-plan-next-list">${slips}</div>`;
        planNextEl.hidden = false;
    }

    // Scroll the calendar to a day and flash its row. Reduced motion jumps
    // instead of scrolling; the flash becomes a short static tint.
    function scrollToPlanDay(dateKey) {
        if (!coachCalendarEl || !dateKey) return;
        const row = coachCalendarEl.querySelector(`.pacey-cal-row[data-date="${CSS.escape(dateKey)}"]`);
        if (!row) return;
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        // The row may sit in a collapsed week — open it first and let the
        // disclosure finish before scrolling, or the scroll lands short.
        const weekBlock = row.closest('.pacey-cal-week-block');
        const weekBody = weekBlock && weekBlock.querySelector('.pacey-cal-week-body');
        if (weekBody && !weekBody.classList.contains('is-open')) {
            const weekToggle = weekBlock.querySelector('.pacey-cal-week-toggle');
            if (weekToggle) weekToggle.setAttribute('aria-expanded', 'true');
            setDisclosureExpanded(weekBody, true, weekToggle);
            const key = weekBlock.getAttribute('data-week-start');
            if (key) { planWeekOpen.add(key); planWeekClosed.delete(key); }
            if (!reduce) { setTimeout(() => scrollToPlanDay(dateKey), 320); return; }
        }
        row.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
        row.classList.remove('pacey-cal-row--flash');
        // Restart the animation if the same row is tapped twice.
        void row.offsetWidth;
        row.classList.add('pacey-cal-row--flash');
        setTimeout(() => row.classList.remove('pacey-cal-row--flash'), 2000);
        // Hand focus to the row so keyboard and screen-reader users land
        // where the page moved to.
        if (!row.hasAttribute('tabindex')) row.setAttribute('tabindex', '-1');
        row.focus({ preventScroll: true });
    }

    if (coachCalendarEl) {
        coachCalendarEl.addEventListener('click', (e) => {
            // Week header: expand/collapse that week through the shared
            // disclosure shell (no re-render, so the transition plays).
            const weekToggle = e.target.closest('.pacey-cal-week-toggle');
            if (weekToggle) {
                const block = weekToggle.closest('.pacey-cal-week-block');
                const key = block && block.getAttribute('data-week-start');
                const open = weekToggle.getAttribute('aria-expanded') !== 'true';
                weekToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
                setDisclosureExpanded(block && block.querySelector('.pacey-cal-week-body'), open, weekToggle);
                if (key) {
                    if (open) { planWeekOpen.add(key); planWeekClosed.delete(key); }
                    else { planWeekOpen.delete(key); planWeekClosed.add(key); }
                }
                return;
            }
            const toggle = e.target.closest('.pacey-cal-history-toggle');
            if (!toggle) return;
            planHistoryOpen = toggle.getAttribute('aria-expanded') !== 'true';
            toggle.setAttribute('aria-expanded', planHistoryOpen ? 'true' : 'false');
            setDisclosureExpanded($('#pacey-cal-history-body'), planHistoryOpen, toggle);
            const action = toggle.querySelector('.pacey-cal-history-action');
            if (action && action.firstChild) action.firstChild.textContent = `${tr(planHistoryOpen ? 'Hide' : 'Show')} `;
            // Re-gate Show more without re-rendering the calendar (a
            // re-render would cut the opening transition short).
            if (planShowMoreBtn) planShowMoreBtn.hidden = !planHasOlderHistory || !planHistoryOpen;
        });
    }

    if (planNextEl) {
        planNextEl.addEventListener('click', (e) => {
            const item = e.target.closest('.pacey-plan-next-item');
            if (item) scrollToPlanDay(item.getAttribute('data-date'));
        });
    }

    function buildFitnessRunRows(runs) {
        return runs.map(r => {
            const date = r.date
                ? new Date(r.date + 'T00:00:00').toLocaleDateString(siteLang.locale, { month: 'short', day: 'numeric' })
                : '--';
            const pace = r.avg_pace ? formatPace(r.avg_pace) : '--';
            const dist = r.distance != null ? `${r.distance} km` : '';
            const id = r.id != null ? r.id : '';
            return `
                <li>
                    <button class="pacey-plan-fitness-run" type="button" data-activity-id="${escapeHtml(String(id))}"
                            aria-label="${tr('View {name} in activities', { name: escapeHtml(tr(r.name || 'Run')) })}">
                        <span class="pacey-plan-fitness-run-date">${date}</span>
                        <span class="pacey-plan-fitness-run-name">${escapeHtml(tr(r.name || 'Run'))}</span>
                        <span class="pacey-plan-fitness-run-meta">${escapeHtml(dist)}${dist ? ' · ' : ''}${pace}/km</span>
                        <svg class="pacey-plan-fitness-run-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>
                    </button>
                </li>
            `;
        }).join('');
    }

    // Jump to a run on the activities page and mark it. `startTime` lets a run
    // further back than the list be found: older batches load until it is there
    // or the list has gone past its day.
    const FOUND_RUN_MS = 3000;
    let foundRun = null; // the latest jump; an earlier one still loading gives up
    function navigateToActivity(activityId, startTime = '') {
        if (!activityId) return;
        foundRun?.stop();
        const jump = foundRun = { stop: () => { jump.stopped = true; } };
        const live = () => !jump.stopped && getPageFromHash() === 'activities';
        const findRow = () => activitiesFull?.querySelector(`[data-activity-id="${CSS.escape(String(activityId))}"]`);
        const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
        const pause = () => new Promise(resolve => setTimeout(resolve, 250));

        const mark = (row) => {
            const header = row.querySelector('.pacey-activity-header') || row;
            header.focus({ preventScroll: true });
            header.scrollIntoView({ behavior, block: 'center' });
            // Marked once it is in view, or a long scroll would use the mark up.
            const seen = new IntersectionObserver((entries) => {
                if (!entries.some(entry => entry.isIntersecting)) return;
                seen.disconnect();
                row.classList.add('pacey-activity-item--found');
                timer = setTimeout(clear, FOUND_RUN_MS);
            }, { threshold: 0.9 });
            let timer = 0;
            const clear = () => {
                seen.disconnect();
                clearTimeout(timer);
                row.classList.remove('pacey-activity-item--found');
            };
            jump.stop = clear;
            seen.observe(header);
        };

        goToPage('activities', async () => {
            // The first batch may still be on its way: wait up to 5 seconds.
            for (let i = 0; i < 20 && !findRow() && !activitiesLoaded && live(); i++) await pause();
            const day = String(startTime).slice(0, 10);
            const reached = () => {
                const oldest = fullActivitiesLoaded[fullActivitiesLoaded.length - 1];
                return !day || !activitiesLoaded || activitiesOffset == null
                    || (oldest && String(oldest.start_time).slice(0, 10) < day);
            };
            while (live() && !findRow() && !reached()) {
                // The button at the end of the list says "Loading…" meanwhile.
                $('#pacey-load-more-activities')?.scrollIntoView({ behavior, block: 'center' });
                if (isLoadingMore) { await pause(); continue; }
                const from = activitiesOffset;
                await loadMoreActivities();
                if (activitiesOffset === from) return; // it has said what went wrong
            }
            if (!live()) return;
            const row = findRow();
            if (row) mark(row);
            else window.PaceyOverlays?.toast(tr("Couldn't find that run in your activities."), { tone: 'error' });
        });
    }

    // Drawer expand/collapse + run navigation (event delegation).
    if (planFitnessToggle) {
        planFitnessToggle.addEventListener('click', () => {
            const open = planFitnessToggle.getAttribute('aria-expanded') === 'true';
            planFitnessToggle.setAttribute('aria-expanded', open ? 'false' : 'true');
            setDisclosureExpanded(planFitnessBody, !open, planFitnessToggle);
            // The paragraph may have been measured while folded.
            requestAnimationFrame(syncTrajectoryWhyClamp);
        });
    }
    if (planFitnessEl) {
        planFitnessEl.addEventListener('click', (e) => {
            const btn = e.target.closest('.pacey-plan-fitness-run');
            if (btn) navigateToActivity(btn.getAttribute('data-activity-id'));
        });
    }

    // Clamp the trajectory "why" paragraph to three lines and add a "More"
    // text button (44px hit area) only when the text really overflows. The
    // button is created here, next to the paragraph, so the markup in
    // app.html stays untouched. Measured while clamped; the verdict is kept
    // in data-overflows so the button survives being expanded.
    function syncTrajectoryWhyClamp() {
        const el = planTrajectoryWhyEl;
        if (!el) return;
        let btn = el.parentElement && el.parentElement.querySelector('.pacey-plan-trajectory-why-more');
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'pacey-plan-trajectory-why-more';
            btn.hidden = true;
            btn.setAttribute('aria-controls', el.id);
            btn.addEventListener('click', () => {
                const expanded = el.dataset.expanded === 'true';
                el.dataset.expanded = expanded ? 'false' : 'true';
                animateHeight(el, () => el.classList.toggle('is-clamped', expanded));
                btn.textContent = tr(expanded ? 'More' : 'Less');
                btn.setAttribute('aria-expanded', expanded ? 'false' : 'true');
            });
            el.insertAdjacentElement('afterend', btn);
        }
        if (el.hidden) { btn.hidden = true; return; }
        // Not laid out (an ancestor is display:none) — keep the last verdict.
        if (!el.clientWidth) return;
        if (el.dataset.expanded !== 'true') {
            el.classList.add('is-clamped');
            el.dataset.overflows = el.scrollHeight > el.clientHeight + 1 ? 'true' : 'false';
        }
        btn.hidden = el.dataset.overflows !== 'true';
        const expanded = el.dataset.expanded === 'true';
        btn.textContent = tr(expanded ? 'Less' : 'More');
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
    window.addEventListener('resize', syncTrajectoryWhyClamp);

    // Trajectory status row inside the race card — always visible when
    // fitness data exists: a colored dot + label + one supporting line,
    // with a rebuild button when the runner drifts behind or ahead.
    //
    // Since the plan page was reordered by importance, the verdict is split
    // three ways: the status is a rubber stamp beside the race name (seen
    // first), the full note explains it inside the Recent paces drawer (the
    // evidence, on demand), and the rebuild button sits under the pace ruler
    // so the action is never folded away. The row below keeps its old
    // markup for the rebuild button alone.
    function renderTrajectoryNote(plan) {
        if (!planTrajectoryEl) return;
        const t = plan.trajectory;
        if (!t || !t.status) {
            planTrajectoryEl.hidden = true;
            if (planRaceStampEl) planRaceStampEl.hidden = true;
            if (planTrajectoryWhyEl) planTrajectoryWhyEl.hidden = true;
            return;
        }
        const labels = { on_track: 'On track', behind: 'Behind plan', ahead: 'Ahead of plan', mixed: 'Not proven' };
        if (planRaceStampEl) {
            planRaceStampEl.className = `pacey-plan-race-stamp pacey-plan-race-stamp--${t.status}`;
            planRaceStampEl.textContent = tr(labels[t.status] || 'On track');
            planRaceStampEl.hidden = false;
        }
        if (planTrajectoryWhyEl) {
            planTrajectoryWhyEl.textContent = coach(t.note || '');
            planTrajectoryWhyEl.hidden = !t.note;
            // New text starts clamped; the More button only appears if it
            // actually overflows three lines.
            planTrajectoryWhyEl.dataset.expanded = 'false';
            requestAnimationFrame(syncTrajectoryWhyClamp);
        }
        if (!t.rebuild) { planTrajectoryEl.hidden = true; return; }
        // The rebuild affordance tracks PLAN staleness (fitness has moved since
        // the block was generated), not the readiness verdict — rebuilding
        // can't change whether you're ahead of the goal, but it does refresh a
        // block projected from older fitness. Clears once rebuilt.
        const canRebuild = !!t.rebuild;
        planTrajectoryEl.className = `pacey-plan-trajectory pacey-plan-trajectory--${t.status}`;
        planTrajectoryEl.innerHTML = `
            <span class="pacey-plan-trajectory-note">${tr('Your paces have moved since this block was built.')}</span>
            ${canRebuild ? `<button class="pacey-btn pacey-btn-secondary pacey-btn-inline pacey-plan-trajectory-rebuild" type="button">${tr('Rebuild remaining block')}</button>` : ''}
        `;
        planTrajectoryEl.hidden = false;
    }

    // Rebuild restarts the remaining block from current fitness (force
    // regeneration).
    if (planTrajectoryEl) {
        planTrajectoryEl.addEventListener('click', (e) => {
            if (e.target.closest('.pacey-plan-trajectory-rebuild')) {
                generateCoachPlan(coachPrefs, true);
            }
        });
    }

    // AI coach line for the race card — one short paragraph, generated once
    // per plan (guarded by plan_start). Demo mode shows a canned line.
    let lastInsightPlanStart = null;
    async function loadPlanInsight() {
        const plan = coachPlanData && coachPlanData.plan ? coachPlanData.plan : null;
        if (!plan || !planInsightEl || !planRaceCardEl || planRaceCardEl.hidden) return;
        if (lastInsightPlanStart === plan.plan_start) return;
        lastInsightPlanStart = plan.plan_start;
        if (window.__demoMode) {
            planInsightEl.textContent = tr('Your recent long runs sit right at the shape this goal needs — this week keeps the engine ticking with easy miles and one quality touch.');
            planInsightEl.hidden = false;
            return;
        }
        if (!plan.fitness) { planInsightEl.hidden = true; return; }
        // A skeleton rather than a phrase: this line sits inside the race card,
        // which already carries a lot of text, so the loading state stays quiet.
        // Decorative, so it's hidden from screen readers.
        planInsightEl.innerHTML = skeletonCopy(145);
        planInsightEl.hidden = false;
        const context = {
            race_goal: raceGoal,
            fitness: plan.fitness,
            race_phase: plan.race_phase || '',
            days_to_race: plan.days_to_race,
            trajectory_status: (plan.trajectory && plan.trajectory.status) || 'on_track',
            trajectory_note: (plan.trajectory && plan.trajectory.note) || '',
        };
        try {
            const resp = await apiCall('POST', 'coach-plan', { action: 'insight', kind: 'plan', context });
            const data = await resp.json();
            if (resp.ok && data.insight) {
                await coachReady([data.insight]);
                planInsightEl.textContent = coach(data.insight);
                fadeInContent(planInsightEl);
            } else {
                planInsightEl.hidden = true;
            }
        } catch (err) {
            planInsightEl.hidden = true;
        }
    }

    function renderDayRow(day) {
        // Date label derived from the string directly to avoid timezone shifts
        const parts = day.date.split('-').map(Number);
        const dayNum = parts[2];
        const dow = new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString(siteLang.locale, { weekday: 'short' });
        const monthShort = new Date(parts[0], parts[1] - 1, 1).toLocaleDateString(siteLang.locale, { month: 'short' });
        const todayKey = localDateKey(demoClockNow());
        const isPast = day.date < todayKey;
        const isToday = day.date === todayKey;

        // A day shows what was run. What was planned only joins it while it can
        // still be done, so a past run never sits above a "Rest" or a workout
        // that looks like it is still to come.
        const cards = day.history.map(r => renderHistoryCard(r));
        const trailKm = day.history.length ? 0 : trailKmOn(day.date);
        const ran = day.history.length > 0 || trailKm > 0;
        const settled = isPast && runsKnownOn(day.date);
        const hasWorkout = !!day.plan && !day.plan.is_rest && !!day.plan.workout;
        // Trail runs stay out of the plan history, but their day was no rest day.
        const line = trailKm > 0 ? `${tr('Trail run')} · ${planKm(trailKm)} km`
            : !ran && !hasWorkout && !day.pending && (day.plan || settled) ? tr('Rest') : '';
        if (line) cards.push(dayLineHtml(line));
        if (hasWorkout && !(isPast && ran)) cards.push(renderPlanCard(day.plan, settled));
        // A day still waiting for its workout gets a blank slip the size of a
        // real one, so the week keeps its shape under the loading veil.
        if (day.pending) cards.push(`
            <div class="pacey-cal-card pacey-cal-card--pending" aria-hidden="true">
                <div class="pacey-cal-card-body">
                    <div class="pacey-cal-card-title-row">
                        <span class="pacey-cal-card-title">${skeletonWord(11)}</span>
                        <span class="pacey-run-tag pacey-skeleton-solid">${tr('Easy')}</span>
                    </div>
                    <div class="pacey-cal-card-row"><span class="pacey-cal-card-meta">${skeletonWord(15)}</span></div>
                </div>
            </div>`);
        // A day that is only a line of text collapses to one muted row.
        const isLineOnly = !!line && cards.length === 1;
        const stateClasses = [
            isLineOnly ? 'pacey-cal-row--rest' : '',
            day.pending ? 'pacey-cal-row--pending' : '',
            day.arrived ? 'pacey-cal-row--arrived' : '',
        ].filter(Boolean).join(' ');

        return `
            <div class="pacey-cal-row ${isToday ? 'pacey-cal-row--today' : ''} ${isPast ? 'pacey-cal-row--past' : ''} ${stateClasses}" data-date="${day.date}"${isToday ? ' aria-current="date"' : ''}>
                <div class="pacey-cal-date">
                    <span class="pacey-cal-date-dow">${dow}</span>
                    <span class="pacey-cal-date-value">
                        <span class="pacey-cal-date-num">${dayNum}${isToday ? pencilRingHtml('today-' + day.date) : ''}</span>
                        <span class="pacey-cal-date-month">${monthShort}</span>
                    </span>
                </div>
                <div class="pacey-cal-cards">${cards.join('')}</div>
            </div>
        `;
    }

    // Trail km run on a date. They come from the activity list, because the
    // plan's own history holds road runs only.
    function trailKmOn(dateKey) {
        return (fullActivitiesLoaded || [])
            .filter(a => isTrailActivity(a) && a.start_time && localDateKey(parseDate(a.start_time)) === dateKey)
            .reduce((sum, a) => sum + (Number(a.distance) || 0), 0);
    }

    // Whether the loaded activities reach back to a date, so an empty day can
    // be called a rest or a miss rather than left blank.
    function runsKnownOn(dateKey) {
        if (!activitiesLoaded) return false;
        if (activitiesOffset == null) return true;
        return (fullActivitiesLoaded || []).some(a => a.start_time && localDateKey(parseDate(a.start_time)) <= dateKey);
    }

    function dayLineHtml(text) {
        return `
            <div class="pacey-cal-card pacey-cal-card--rest">
                <span class="pacey-cal-rest-label">${text}</span>
            </div>
        `;
    }

    function renderHistoryCard(r) {
        const pace = formatPace(r.avg_pace);
        const tagClass = RUN_TAG_CLASS[r.run_tag] || 'pacey-run-tag--easy';
        return `
            <div class="pacey-cal-card pacey-cal-card--past">
                <div class="pacey-cal-card-body">
                    <div class="pacey-cal-card-title-row">
                        <span class="pacey-cal-card-title">${escapeHtml(tr(r.name || 'Run'))}</span>
                        <span class="pacey-run-tag ${tagClass}">${escapeHtml(runTagName(r.run_tag))}</span>
                    </div>
                    <div class="pacey-cal-card-row">
                        <span class="pacey-cal-card-meta">${r.distance} km · ${pace}/km</span>
                    </div>
                </div>
                <svg class="pacey-pencil pacey-cal-done" viewBox="0 0 26 24" role="img" aria-label="${tr('Done')}" focusable="false"><path pathLength="100" d="M3 13 C 6 15, 8 18, 10 21 C 13 13, 18 7, 24 2"/></svg>
            </div>
        `;
    }

    // Title-case a workout title: capitalise the first letter of each
    // lowercase word, but leave numbers and the "x" in rep schemes
    // ("6 x 400m") untouched. Already-capitalised words are left alone.
    function formatWorkoutTitle(title) {
        if (!title) return title;
        if (siteLang.isZh) return coach(title === 'Recovery' ? 'Recovery run' : title);
        return title.replace(/\b[a-z][a-z']*/g, (word) => (
            word === 'x' ? word : word[0].toUpperCase() + word.slice(1)
        ));
    }

    // Plan distances show one decimal at most (42.2, never 42.195).
    function planKm(km) {
        return Math.round(Number(km) * 10) / 10;
    }

    function renderPlanCard(d, missed = false) {
        // "Synced" only when the exact current workout content has been
        // pushed to Garmin — an edit invalidates the fingerprint, so the
        // badge drops off until the updated session is synced again.
        const synced = d.workout && coachSyncedDates.get(d.date) === workoutFingerprint(d.workout);
        const editing = coachEditingDate === d.date;

        const w = d.workout;
        const pace = w.target_pace_min_per_km || '--';
        const tagClass = WORKOUT_TAG_CLASS[w.type] || 'pacey-run-tag--easy';

        if (editing) {
            return `
                <div class="pacey-cal-card pacey-cal-card--editing">
                    <div class="pacey-cal-card-top">
                        <span class="pacey-run-tag ${tagClass}">${escapeHtml(workoutTypeName(w.type))}</span>
                        ${synced ? `<span class="pacey-plan-scheduled-badge">${tr('Synced')}</span>` : ''}
                    </div>
                    <div class="pacey-plan-controls">
                        <label class="pacey-plan-control">
                            <span class="pacey-plan-control-label">${tr('Type')}</span>
                            <select data-field="type" data-date="${d.date}">
                                ${WORKOUT_TYPES.map(t => `<option value="${t}" ${t === w.type ? 'selected' : ''}>${workoutTypeName(t)}</option>`).join('')}
                            </select>
                        </label>
                        <label class="pacey-plan-control">
                            <span class="pacey-plan-control-label">${tr('Distance (km)')}</span>
                            <input type="number" data-field="distance_km" data-date="${d.date}" value="${escapeHtml(w.distance_km == null ? '' : planKm(w.distance_km))}" min="0" step="0.5">
                        </label>
                        <label class="pacey-plan-control">
                            <span class="pacey-plan-control-label">${tr('Duration (min)')}</span>
                            <input type="number" data-field="duration_min" data-date="${d.date}" value="${escapeHtml(w.duration_min)}" min="0" step="5">
                        </label>
                    </div>
                    <p class="pacey-cal-card-pace">${tr('Target pace: {pace}/km', { pace: escapeHtml(pace) })}</p>
                    <p class="pacey-cal-card-desc">${escapeHtml(coach(w.description || ''))}</p>
                    <div class="pacey-cal-card-actions">
                        <button class="pacey-cal-save-btn" type="button" data-action="save" data-date="${d.date}">${tr('Done')}</button>
                        <button class="pacey-cal-rest-toggle" type="button" data-action="mark-rest" data-date="${d.date}">${tr('Rest day')}</button>
                    </div>
                </div>
            `;
        }

        return `
            <div class="pacey-cal-card pacey-cal-card--suggested ${missed ? 'pacey-cal-card--missed' : synced ? 'pacey-cal-card--scheduled' : ''}" draggable="true" role="button" tabindex="0" data-action="view" data-date="${d.date}">
                <span class="pacey-drag-handle" title="${tr('Drag to rearrange')}" aria-hidden="true">
                    <svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor"><circle cx="4" cy="2" r="1.5"/><circle cx="8" cy="2" r="1.5"/><circle cx="4" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="4" cy="14" r="1.5"/><circle cx="8" cy="14" r="1.5"/></svg>
                </span>
                <div class="pacey-cal-card-body">
                    <div class="pacey-cal-card-title-row">
                        <span class="pacey-cal-card-title">${escapeHtml(formatWorkoutTitle(w.title || w.type))}</span>
                        <span class="pacey-run-tag ${tagClass}">${escapeHtml(workoutTypeName(w.type))}</span>
                        ${missed ? `<span class="pacey-cal-missed-label">${tr('Missed')}</span>`
                            : synced ? `<span class="pacey-plan-scheduled-badge">${tr('Synced')}</span>` : ''}
                    </div>
                    <div class="pacey-cal-card-row">
                        <span class="pacey-cal-card-meta">${w.distance_km ? `${escapeHtml(planKm(w.distance_km))} km · ` : ''}${escapeHtml(pace)}/km</span>
                    </div>
                </div>
            </div>
        `;
    }

    function updatePlanDay(dateKey, field, value) {
        if (!coachPlanData || !coachPlanData.plan) return;
        const day = coachPlanData.plan.days.find(x => x.date === dateKey);
        if (!day || !day.workout) return;
        if (field === 'date') {
            day.date = value;
        } else if (field === 'distance_km' || field === 'duration_min') {
            day.workout[field] = value === '' || value === null ? null : Number(value);
            // The workout changed — any previously generated insight is stale.
            day.workout.insight = null;
        } else if (field === 'type') {
            day.workout.type = value;
            // The workout changed — any previously generated insight is stale.
            day.workout.insight = null;
        } else {
            day.workout[field] = value;
        }
        renderCoachCalendar(coachPlanData);
        // Recompile server-side so the paces, distances, durations, totals and
        // step breakdown are all recomputed from the edit. The card, the detail
        // sheet and the Garmin upload read the compiled structure, so they must
        // move together — editing only the raw field would let them drift.
        if (field !== 'date') recompileDay(dateKey, field);
    }

    // Ask the server to recompile one edited workout and swap in the result.
    // Uses the day's own week pace zones so the recomputed paces still reflect
    // the runner's current fitness at that point in the block.
    // "edited" names the changed field: the server builds from the workout's
    // segments, so without it an edited distance would snap back.
    async function recompileDay(dateKey, edited) {
        if (window.__demoMode) return;
        const plan = coachPlanData && coachPlanData.plan;
        const day = plan ? plan.days.find(x => x.date === dateKey) : null;
        if (!day || !day.workout) return;
        const zones = (plan.zones_by_date || {})[dateKey] || plan.pace_zones || {};
        try {
            const resp = await apiCall('POST', 'coach-plan', { action: 'compile', workout: day.workout, zones, edited });
            const data = await resp.json();
            if (resp.ok && data.workout) {
                data.workout.insight = null;
                day.workout = data.workout;
                renderCoachCalendar(coachPlanData);
            }
        } catch (err) {
            console.warn('Workout recompile failed:', err);
        }
    }

    // Event delegation — edits re-render the whole calendar, keyed by date
    coachCalendarEl.addEventListener('change', (e) => {
        const input = e.target.closest('[data-field]');
        if (!input) return;
        updatePlanDay(input.getAttribute('data-date'), input.getAttribute('data-field'), input.value);
    });

    // Drag-and-drop: rearrange suggested workouts across the upcoming week.
    let dragDate = null;
    let coachLastDragEnd = 0;

    coachCalendarEl.addEventListener('dragstart', (e) => {
        const card = e.target.closest('.pacey-cal-card[draggable="true"]');
        if (!card) return;
        dragDate = card.getAttribute('data-date');
        card.classList.add('pacey-cal-card--dragging');
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', dragDate); } catch (err) {}
    });

    coachCalendarEl.addEventListener('dragend', (e) => {
        const card = e.target.closest('.pacey-cal-card');
        if (card) card.classList.remove('pacey-cal-card--dragging');
        coachLastDragEnd = Date.now();
        dragDate = null;
    });

    coachCalendarEl.addEventListener('dragover', (e) => {
        const row = e.target.closest('.pacey-cal-row');
        if (!row || !dragDate) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        row.classList.add('pacey-cal-row--drop-target');
    });

    coachCalendarEl.addEventListener('dragleave', (e) => {
        const row = e.target.closest('.pacey-cal-row');
        if (row) row.classList.remove('pacey-cal-row--drop-target');
    });

    coachCalendarEl.addEventListener('drop', (e) => {
        const row = e.target.closest('.pacey-cal-row');
        if (!row) return;
        row.classList.remove('pacey-cal-row--drop-target');
        const targetDate = row.getAttribute('data-date');
        const sourceDate = dragDate || e.dataTransfer.getData('text/plain');
        if (sourceDate && targetDate) moveWorkout(sourceDate, targetDate);
        dragDate = null;
    });

    // --- Touch drag ---------------------------------------------------------
    // The HTML5 drag-and-drop above is mouse-only, so on a phone the browser's
    // own gestures (scroll, text selection, the long-press callout) win and the
    // drag never starts. Touch therefore uses Pointer Events with a
    // press-and-hold activation, started from the drag handle — the one region
    // that opts out of the browser's touch behaviour via `touch-action: none`
    // (putting that on the whole card would break scrolling over the calendar).
    const TOUCH_DRAG_HOLD_MS = 300;      // press-and-hold before a drag begins
    const TOUCH_DRAG_TOLERANCE_PX = 8;   // movement allowed during the hold
    let touchDrag = null;

    function clearDropHighlight() {
        coachCalendarEl.querySelectorAll('.pacey-cal-row--drop-target')
            .forEach(r => r.classList.remove('pacey-cal-row--drop-target'));
    }

    coachCalendarEl.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse') return;   // mouse keeps the HTML5 path
        const handle = e.target.closest('.pacey-drag-handle');
        if (!handle) return;
        const card = handle.closest('.pacey-cal-card[draggable="true"]');
        if (!card) return;
        // Stop the native drag from also starting on a long-press
        card.setAttribute('draggable', 'false');
        // Keep receiving moves even if the finger leaves the handle
        try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        touchDrag = {
            pointerId: e.pointerId,
            startX: e.clientX, startY: e.clientY,
            card, date: card.getAttribute('data-date'),
            timer: null, active: false, targetRow: null,
        };
        touchDrag.timer = setTimeout(() => {
            if (!touchDrag) return;
            touchDrag.active = true;
            touchDrag.timer = null;
            touchDrag.card.classList.add('pacey-cal-card--dragging');
            dragDate = touchDrag.date;
            // Clear any text selection the long-press may have already started
            const sel = window.getSelection && window.getSelection();
            if (sel) sel.removeAllRanges();
            // A short buzz confirms the drag has engaged, where supported
            if (navigator.vibrate) { try { navigator.vibrate(10); } catch (err) { /* ignore */ } }
        }, TOUCH_DRAG_HOLD_MS);
    });

    coachCalendarEl.addEventListener('pointermove', (e) => {
        if (!touchDrag || e.pointerId !== touchDrag.pointerId) return;
        if (!touchDrag.active) {
            // Moved before the hold completed — the runner meant to scroll
            if (Math.abs(e.clientX - touchDrag.startX) > TOUCH_DRAG_TOLERANCE_PX
                    || Math.abs(e.clientY - touchDrag.startY) > TOUCH_DRAG_TOLERANCE_PX) {
                clearTimeout(touchDrag.timer);
                touchDrag.card.setAttribute('draggable', 'true');
                touchDrag = null;
            }
            return;
        }
        e.preventDefault();
        // Highlight whichever day row sits under the finger
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const row = el && el.closest ? el.closest('.pacey-cal-row') : null;
        if (row !== touchDrag.targetRow) {
            clearDropHighlight();
            if (row) row.classList.add('pacey-cal-row--drop-target');
            touchDrag.targetRow = row;
        }
    });

    function endTouchDrag(e, commit) {
        if (!touchDrag || (e && e.pointerId !== touchDrag.pointerId)) return;
        const state = touchDrag;
        touchDrag = null;
        if (state.timer) clearTimeout(state.timer);
        state.card.classList.remove('pacey-cal-card--dragging');
        state.card.setAttribute('draggable', 'true');
        clearDropHighlight();
        dragDate = null;
        if (!state.active) return;
        // A drag just ended — swallow the click that follows, so releasing
        // doesn't also open the workout sheet.
        coachLastDragEnd = Date.now();
        if (commit) {
            const targetDate = state.targetRow && state.targetRow.getAttribute('data-date');
            if (targetDate) moveWorkout(state.date, targetDate);
        }
    }

    coachCalendarEl.addEventListener('pointerup', (e) => endTouchDrag(e, true));
    coachCalendarEl.addEventListener('pointercancel', (e) => endTouchDrag(e, false));

    // Long-pressing the handle on Android would otherwise raise the context menu
    coachCalendarEl.addEventListener('contextmenu', (e) => {
        if (e.target.closest('.pacey-drag-handle')) e.preventDefault();
    });

    // One move is saved at a time, so the account's copy always ends up in the
    // order the runner made them.
    let planMoveSaving = false;

    async function moveWorkout(sourceDate, targetDate) {
        if (!coachPlanData || !coachPlanData.plan || sourceDate === targetDate) return;
        const toast = (text) => window.PaceyOverlays?.toast(text, { tone: 'error' });
        const plan = coachPlanData.plan;
        const sourceDay = plan.days.find(x => x.date === sourceDate);
        const targetDay = plan.days.find(x => x.date === targetDate);
        if (!sourceDay || !targetDay || !sourceDay.workout) return;
        if (coachGenerating) { toast(tr('Your plan is still loading. Try again once every week is in.')); return; }
        if (planMoveSaving) { toast(tr('Still saving your last move. Try again in a moment.')); return; }
        if ([sourceDay, targetDay].some(d => d.workout && d.workout.type === 'Race')) {
            toast(tr("Race day can't be moved."));
            return;
        }
        if (targetDate < localDateKey(demoClockNow())) { toast(tr("That day has already passed.")); return; }

        // Swap the workout and rest state between the two days
        const swap = () => {
            [sourceDay.workout, targetDay.workout] = [targetDay.workout, sourceDay.workout];
            [sourceDay.is_rest, targetDay.is_rest] = [targetDay.is_rest, sourceDay.is_rest];
        };
        const repaint = () => {
            if (coachPlanData && coachPlanData.plan === plan) renderCoachCalendar(coachPlanData);
        };
        swap();
        repaint();
        if (window.__demoMode) return;

        planMoveSaving = true;
        const cacheKey = getCoachCacheKey();
        try {
            const resp = await apiCallWithAuthRetry('POST', 'coach-plan', {
                action: 'move', date: sourceDate, to_date: targetDate, today: localDateIso(),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data.error || data.detail || `Status ${resp.status}`);
            plan.moved_at = data.moved_at;
            // Only while this is still the account and plan on this device.
            if (coachPlanData && coachPlanData.plan === plan && getCoachCacheKey() === cacheKey) {
                writeCoachCache(coachPlanData);
            }
        } catch (err) {
            console.warn('Workout move failed:', err);
            swap();
            repaint();
            toast(tr("Couldn't save that move, so the workout is back where it was."));
        } finally {
            planMoveSaving = false;
        }
    }

    // Take over moves made on another device. The session check carries the
    // account's saved plan; only the days change, and only within the same plan.
    function adoptServerPlanMoves(data) {
        const theirs = data && data.cached_coach_plan && data.cached_coach_plan.plan;
        const mine = coachPlanData || readCoachCache();
        if (!theirs || !theirs.moved_at || !mine || !mine.plan || planMoveSaving || coachGenerating) return;
        const same = ['plan_start', 'review_week_start', 'total_plan_days', 'race_date']
            .every(k => theirs[k] === mine.plan[k]) && (theirs.days || []).length === (mine.plan.days || []).length;
        if (!same || theirs.moved_at <= (mine.plan.moved_at || '')) return;
        const next = { ...mine, plan: { ...mine.plan, days: theirs.days, moved_at: theirs.moved_at } };
        writeCoachCache(next);
        if (!coachPlanData) return;
        coachPlanData = next;
        if (coachLoaded && getPageFromHash() === 'plan' && !coachEditingDate) renderCoachCalendar(coachPlanData);
    }

    coachCalendarEl.addEventListener('click', (e) => {
        if (Date.now() - coachLastDragEnd < 250) return; // suppress click after a drag
        const btn = e.target.closest('[data-action]');
        if (!btn || !coachPlanData || !coachPlanData.plan) return;
        const dateKey = btn.getAttribute('data-date');
        const action = btn.getAttribute('data-action');

        if (action === 'view') {
            openWorkoutSheet(dateKey);
            return;
        }
        if (action === 'edit') {
            coachEditingDate = dateKey;
            renderCoachCalendar(coachPlanData);
            return;
        }
        if (action === 'save') {
            coachEditingDate = null;
            renderCoachCalendar(coachPlanData);
            return;
        }

        const day = coachPlanData.plan.days.find(x => x.date === dateKey);
        if (!day) return;
        if (action === 'mark-rest') {
            day.is_rest = true;
            day.workout = null;
            coachEditingDate = null;
        } else if (action === 'add-workout') {
            const zones = (coachPlanData.plan.zones_by_date || {})[dateKey]
                || coachPlanData.plan.pace_zones || {};
            day.is_rest = false;
            day.workout = { type: 'Easy', title: 'Easy Run', description: 'Easy aerobic run.', distance_km: 5, duration_min: 35, intensity: 'easy', target_pace_min_per_km: zones['Easy'] || '6:30' };
        }
        renderCoachCalendar(coachPlanData);
    });

    coachCalendarEl.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (!e.target.matches('.pacey-cal-card[data-action="view"]')) return;
        e.preventDefault();
        openWorkoutSheet(e.target.getAttribute('data-date'));
    });

    // Workout detail sheet — slides up from the bottom when a suggested
    // workout is tapped.
    function openWorkoutSheet(dateKey) {
        const day = coachPlanData && coachPlanData.plan ? coachPlanData.plan.days.find(x => x.date === dateKey) : null;
        if (!day || !day.workout) return;
        const w = day.workout;
        const pace = w.target_pace_min_per_km || '--';
        const tagClass = WORKOUT_TAG_CLASS[w.type] || 'pacey-run-tag--easy';
        const sheetDate = parseDate(dateKey + 'T00:00:00').toLocaleDateString(siteLang.locale, { weekday: 'short', month: 'short', day: 'numeric' });

        // Build a numbered procedure: top-level steps get a step number, steps
        // inside a repeat group are indented beneath the "Repeat N×" marker.
        // Each step's pace is rendered as a separate element with its own
        // spacing so the time/distance and pace don't run together.
        const steps = w.steps || [];
        let stepNum = 0;
        const stepsHtml = steps.map(s => {
            const paceHtml = s.pace ? `<span class="pacey-sheet-step-pace">${escapeHtml(s.pace)}/km</span>` : '';
            if (s.level === 1) {
                return `<div class="pacey-sheet-step pacey-sheet-step--sub"><span class="pacey-sheet-step-type">↳ ${escapeHtml(tr(s.type || 'Run'))}</span><span class="pacey-sheet-step-detail">${escapeHtml(coach(s.detail || ''))}</span>${paceHtml}</div>`;
            }
            stepNum += 1;
            const isRepeat = s.type === 'Repeat';
            return `<div class="pacey-sheet-step ${isRepeat ? 'pacey-sheet-step--repeat' : ''}"><span class="pacey-sheet-step-num">${stepNum}</span><span class="pacey-sheet-step-type">${escapeHtml(tr(s.type || 'Run'))}</span><span class="pacey-sheet-step-detail">${escapeHtml(coach(s.detail || ''))}</span>${paceHtml}</div>`;
        }).join('');

        // Workout description — the short 1-2 sentence intent summary that
        // is also sent to Garmin as the workout description. Shown before
        // the AI coach insight so the runner sees the session purpose first.
        const descriptionHtml = w.description ? `
            <div class="pacey-sheet-section">
                <span class="pacey-sheet-section-title">${tr('Description')}</span>
                <p class="pacey-sheet-description">${escapeHtml(coach(w.description))}</p>
            </div>` : '';

        // Coach insight is lazy: the full-block plan carries no insight text,
        // so the sheet shows a placeholder and fills it on demand from
        // /api/coach-plan (action "insight") (canned text in demo mode).
        const insightHtml = `
            <div class="pacey-sheet-section" id="pacey-sheet-insight-slot">
                <span class="pacey-sheet-section-title">${tr('Coach insight')}</span>
                ${w.insight
                    ? `<p class="pacey-sheet-insight">${escapeHtml(coach(w.insight))}</p>`
                    : `<p class="pacey-sheet-insight pacey-sheet-insight--loading pacey-ai-insight-loading">${skeletonCopy(window.__demoMode ? mockInsight(dateKey, w) : 300)}</p>`}
            </div>`;

        workoutSheetBody.innerHTML = `
            <div class="pacey-sheet-header">
                <h3 class="pacey-sheet-title">${escapeHtml(formatWorkoutTitle(w.title || w.type))}</h3>
                <span class="pacey-run-tag ${tagClass}">${escapeHtml(workoutTypeName(w.type))}</span>
            </div>
            <div class="pacey-sheet-meta">
                ${w.distance_km ? `<span class="pacey-sheet-meta-item"><strong>${escapeHtml(planKm(w.distance_km))}</strong> km</span>` : ''}
                ${w.duration_min ? `<span class="pacey-sheet-meta-item">${tr('{n} min', { n: `<strong>${escapeHtml(w.duration_min)}</strong>` })}</span>` : ''}
                <span class="pacey-sheet-meta-item"><strong>${escapeHtml(pace)}</strong>/km</span>
                <span class="pacey-sheet-meta-item">${sheetDate}</span>
            </div>
            ${descriptionHtml}
            ${insightHtml}
            ${stepsHtml ? `<div class="pacey-sheet-section"><span class="pacey-sheet-section-title">${tr('Workout breakdown')}</span><div class="pacey-sheet-steps">${stepsHtml}</div></div>` : ''}
        `;
        cancelSheetHide();
        workoutSheet.hidden = false;
        // Fill the insight slot when the plan did not carry one.
        if (!w.insight) loadWorkoutInsight(dateKey, w);
        // Force reflow so the initial transform applies before the slide-up
        void workoutSheet.offsetHeight;
        workoutSheet.classList.add('pacey-sheet-overlay--open');
        workoutSheetClose.focus();
    }

    // Lazy coach insight — called when a workout card opens without one.
    // Writes the paragraph from the workout spec; keeps the sheet open and
    // swaps the placeholder when the text arrives.
    async function loadWorkoutInsight(dateKey, w) {
        if (window.__demoMode) {
            setTimeout(() => {
                w.insight = mockInsight(dateKey, w);
                renderSheetInsight(w);
            }, 500);
            return;
        }
        // Plan context — where this session sits in the block, so the insight
        // is written for the week (week number, previous session) and not the
        // workout in isolation. The backend derives phase from the session
        // date itself.
        const context = {};
        const plan = coachPlanData && coachPlanData.plan ? coachPlanData.plan : null;
        if (plan && plan.plan_start) {
            const weekIndex = trainingWeekNumber(dateKey, plan);
            if (weekIndex >= 1) {
                context.week_index = weekIndex;
                context.total_weeks = trainingWeekNumber(plan.race_date || plan.plan_end, plan);
            }
            const idx = plan.days.findIndex(x => x.date === dateKey);
            for (let i = idx - 1; i >= 0; i--) {
                const pd = plan.days[i];
                if (pd && pd.workout) {
                    context.prev_workout = `${pd.workout.type}${pd.workout.distance_km ? ' ' + pd.workout.distance_km + ' km' : ''} — ${pd.workout.title || ''}`;
                    break;
                }
            }
        }
        const body = {
            date: dateKey,
            workout: {
                type: w.type,
                title: w.title,
                description: w.description,
                distance_km: w.distance_km,
                duration_min: w.duration_min,
                intensity: w.intensity,
                target_pace_min_per_km: w.target_pace_min_per_km,
                // The compiled structure — the insight describes the exact
                // session that will be sent to the watch, not a re-imagined one.
                totals: w.totals,
                segments: w.segments,
            },
            context,
        };
        try {
            const resp = await apiCall('POST', 'coach-plan', { action: 'insight', ...body });
            const data = await resp.json();
            if (!resp.ok) {
                w.insight = '';
                renderSheetInsight(w, coach(limitMessage(resp, data)));
                return;
            }
            await coachReady([data.insight]);
            w.insight = data.insight;
        } catch (err) {
            w.insight = '';
        }
        renderSheetInsight(w);
    }

    // Swap the placeholder insight section for the real text (or an error).
    function renderSheetInsight(w, message = '') {
        const slot = document.getElementById('pacey-sheet-insight-slot');
        if (!slot) return;
        const wasLoading = !!slot.querySelector('.pacey-sheet-insight--loading');
        if (wasLoading) fadeInContent(slot);
        if (w.insight) {
            slot.innerHTML = `<span class="pacey-sheet-section-title">${tr('Coach insight')}</span><p class="pacey-sheet-insight">${escapeHtml(coach(w.insight))}</p>`;
        } else {
            slot.innerHTML = `<span class="pacey-sheet-section-title">${tr('Coach insight')}</span><p class="pacey-sheet-insight pacey-sheet-insight--error">` + escapeHtml(message || tr('Could not write your insight right now. Try again later.')) + '</p>';
        }
    }

    let cancelPendingSheetHide = null;

    function cancelSheetHide() {
        if (cancelPendingSheetHide) cancelPendingSheetHide();
        cancelPendingSheetHide = null;
    }

    function closeWorkoutSheet() {
        cancelSheetHide();
        workoutSheet.classList.remove('pacey-sheet-overlay--open');
        // Hide once the slide-down (mobile) or scale-out (desktop) has ended
        const sheet = workoutSheet.querySelector('.pacey-workout-sheet');
        const hide = () => {
            cancelSheetHide();
            workoutSheet.hidden = true;
        };
        // Transitions on the sheet's children bubble here and do not count
        const onEnd = (e) => {
            if (e.target === sheet && e.propertyName === 'transform') hide();
        };
        sheet.addEventListener('transitionend', onEnd);
        // In case transitionend never fires
        const timer = setTimeout(hide, 400);
        cancelPendingSheetHide = () => {
            clearTimeout(timer);
            sheet.removeEventListener('transitionend', onEnd);
        };
    }

    workoutSheetClose.addEventListener('click', closeWorkoutSheet);
    workoutSheet.addEventListener('click', (e) => {
        if (e.target === workoutSheet) closeWorkoutSheet();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !workoutSheet.hidden) closeWorkoutSheet();
    });

    // The 3-position distance slider maps to a direction, not a raw number
    const DISTANCE_ADJ = ['reduce', 'keep', 'increase'];

    function openPlanPrefsModal() {
        // Pre-fill the form from the persisted preferences
        prefDaysEl.value = String(coachPrefs.days_per_week || 3);
        prefIntensityEl.value = coachPrefs.intensity || 'moderate';
        const sliderIdx = DISTANCE_ADJ.indexOf(coachPrefs.distance_adj);
        prefDistanceEl.value = String(sliderIdx >= 0 ? sliderIdx : 1);
        planPrefsModal.hidden = false;
        planPrefsModalClose.focus();
    }

    function closePlanPrefsModal() {
        planPrefsModal.hidden = true;
    }

    planEditBtn.addEventListener('click', openPlanPrefsModal);
    planPrefsModalClose.addEventListener('click', closePlanPrefsModal);
    planPrefsCancelBtn.addEventListener('click', closePlanPrefsModal);
    planPrefsModal.addEventListener('click', (e) => {
        if (e.target === planPrefsModal) closePlanPrefsModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !planPrefsModal.hidden) closePlanPrefsModal();
    });

    planPrefsForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const prefs = {
            days_per_week: Number(prefDaysEl.value) || 3,
            intensity: prefIntensityEl.value || 'moderate',
            distance_adj: DISTANCE_ADJ[Number(prefDistanceEl.value)] || 'keep',
        };
        coachPrefs = prefs;
        writeCoachPrefs(prefs);
        closePlanPrefsModal();
        window.PaceyOverlays?.toast(tr('Preferences saved.'), { tone: 'success' });
        generateCoachPlan(prefs, true);
    });

    // Weekly Garmin send — a button under each week block pushes that
    // week's unscheduled workouts. Delegated on the calendar element since
    // the calendar re-renders after every send.
    coachCalendarEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.pacey-cal-week-send-btn');
        if (btn) scheduleWeek(btn.dataset.weekStart, btn);
    });

    async function scheduleWeek(weekStart, btn) {
        if (!coachPlanData || !coachPlanData.plan) return;
        const todayKey = localDateKey(demoClockNow());
        const weekStartDate = parseDate(weekStart + 'T00:00:00');
        const weekEndDate = new Date(weekStartDate);
        weekEndDate.setDate(weekEndDate.getDate() + 6);
        const weekEnd = localDateKey(weekEndDate);
        const days = coachPlanData.plan.days
            .filter(d => !d.is_rest && d.workout
                && coachSyncedDates.get(d.date) !== workoutFingerprint(d.workout)
                && d.date >= todayKey && d.date >= weekStart && d.date <= weekEnd)
            // The fingerprint goes with each day so the server can record it
            // in the sync receipt — a later edit changes it and makes the
            // workout sendable again.
            .map(d => ({ date: d.date, workout: d.workout, fingerprint: workoutFingerprint(d.workout) }));
        // Days whose synced workout has moved away. Sent without a workout, so
        // the server takes the old one off the Garmin calendar.
        const emptied = coachPlanData.plan.days
            .filter(d => (d.is_rest || !d.workout) && coachSyncedDates.has(d.date)
                && d.date >= todayKey && d.date >= weekStart && d.date <= weekEnd)
            .map(d => ({ date: d.date, workout: null }));
        const statusEl = btn.nextElementSibling;
        // The status line now only carries messages that need explaining, so
        // it is shown in the error tone rather than the old success green.
        const setStatus = (msg) => {
            statusEl.textContent = msg;
            statusEl.classList.add('pacey-coach-schedule-status--error');
            statusEl.hidden = false;
        };

        if (!days.length && !emptied.length) {
            statusEl.textContent = tr('Nothing to send for this week.');
            statusEl.classList.remove('pacey-coach-schedule-status--error');
            statusEl.hidden = false;
            return;
        }

        // The upload only takes a second or two, so the in-progress state is a
        // spinner on the button rather than a status line — the button label is
        // swapped out while it spins. Text is reserved for outcomes that need
        // explaining (nothing to send, or a failure).
        const btnText = btn.querySelector('.pacey-btn-text');
        const btnSpinner = btn.querySelector('.pacey-btn-spinner');
        const setSyncing = (on) => {
            btn.disabled = on;
            if (btnText) btnText.hidden = on;
            if (btnSpinner) btnSpinner.hidden = !on;
        };
        statusEl.hidden = true;
        setSyncing(true);

        // Demo mode: simulate success without touching Garmin
        if (window.__demoMode) {
            emptied.forEach(d => coachSyncedDates.delete(d.date));
            days.forEach(d => coachSyncedDates.set(d.date, workoutFingerprint(d.workout)));
            btn.hidden = true;
            renderCoachCalendar(coachPlanData);
            return;
        }

        try {
            const resp = await apiCall('POST', 'coach-plan', { action: 'schedule', days: [...days, ...emptied], today: localDateIso() });
            const data = await resp.json();
            if (!resp.ok) {
                console.warn('Schedule request failed:', data.error || resp.status);
                setStatus(coach(limitMessage(resp, data)) || tr('Could not send workouts to Garmin. Please try again.'));
            } else {
                // The server's persisted receipts are canonical — reloads and
                // other devices read the same "Synced" badges from them.
                applyCoachSyncHistory(data);
                if (!data.sync_history) {
                    // Defensive fallback for a response without receipts —
                    // record the fingerprints we just sent so badges update.
                    days.forEach(d => coachSyncedDates.set(d.date, d.fingerprint));
                }
                const leftCount = (data.not_removed || []).length;
                if (leftCount) {
                    window.PaceyOverlays?.toast(leftCount !== 1
                        ? tr('{n} old workouts are still on your Garmin calendar. Delete them in Garmin Connect.', { n: leftCount })
                        : tr('{n} old workout is still on your Garmin calendar. Delete it in Garmin Connect.', { n: leftCount }), { tone: 'error', duration: 8000 });
                }
                const errorCount = (data.errors || []).length;
                if (errorCount) {
                    // Leave the button up so the runner can retry; a re-render
                    // here would wipe this message.
                    setStatus(errorCount !== 1
                        ? tr('{n} workouts could not be sent. Please try again.', { n: errorCount })
                        : tr('{n} workout could not be sent. Please try again.', { n: errorCount }));
                } else {
                    // Silent success — the "Synced" badges on the cards are the
                    // feedback, and the week's button disappears.
                    btn.hidden = true;
                    renderCoachCalendar(coachPlanData);
                }
            }
        } catch (err) {
            setStatus(tr('Network error. Please try again.'));
        } finally {
            setSyncing(false);
        }
    }

    // Load the plan when the Plan page is navigated to — openPlanPage
    // resets to 2 weeks of history and scrolls to today on every open
    window.addEventListener('hashchange', () => {
        if (getPageFromHash() === 'plan') openPlanPage();
    });

    // Compare full goal records because race results, readiness and recaps can
    // also be updated on another device without changing the goal's saved_at.
    function raceGoalsMatch(currentGoal, serverGoal) {
        return JSON.stringify(currentGoal || null) === JSON.stringify(serverGoal || null);
    }

    // Make the server's email-keyed goal authoritative over the browser cache.
    // Returns true when the visible dashboard was rebuilt for changed state.
    function reconcileServerRaceGoal(data) {
        const serverGoal = data && data.has_race_goal && data.race_goal
            ? data.race_goal
            : null;
        // The mode is part of the canonical state: switching to or from the
        // no-goal tombstone changes the dashboard even though raceGoal is null
        // on both sides of the comparison. Only that flip counts as a change —
        // a ''→'race' label arriving beside an identical goal (older response,
        // first reconciled session) must not wipe the caches it would only
        // have to refetch.
        const serverMode = data && data.goal_mode === 'no_goal' ? 'no_goal'
            : (serverGoal ? 'race' : '');
        const noGoalFlip = (serverMode === 'no_goal') !== (goalMode === 'no_goal');
        // A race result this device could not save yet belongs to this same
        // goal: send it again and keep it.
        if (raceGoal && raceGoal.race_result_unsaved && serverGoal
                && serverGoal.saved_at === raceGoal.saved_at) {
            if (serverMode !== goalMode) setGoalMode(serverMode);
            pushRaceResult();
            return false;
        }
        if (!noGoalFlip && raceGoalsMatch(raceGoal, serverGoal)) {
            if (serverMode !== goalMode) setGoalMode(serverMode);
            return false;
        }

        raceGoal = serverGoal;
        setGoalMode(serverMode);
        // The canonical goal moved — even with the mode unchanged the race
        // history behind any in-flight suggestions fetch has changed.
        invalidateGoalSuggestions();
        // A goal changed on another device ends a pointed-at archive view the
        // same way a local save does — the readiness page resumes the current
        // race's own readiness or recap.
        clearPastRaceSelection();
        if (raceGoal) {
            localStorage.setItem('pacey_race_goal', JSON.stringify(raceGoal));
        } else {
            localStorage.removeItem('pacey_race_goal');
        }

        clearAICache();
        clearCoachCache();
        cancelCoachBuild();
        coachLoaded = false;
        coachLoadedWeekKey = '';
        coachPlanData = null;
        coachEditingDate = null;
        coachSyncedDates.clear();
        lastRadarData = null;
        lastMileageWeeks = null;
        lastPaceDistActivities = null;
        lastHrPaceActivities = null;
        raceGoalPaceMs = 0;

        // Drop only this browser's old course. The canonical remote course may
        // already belong to the newer goal and must never be deleted here.
        resetCourseLocal(true);

        if (!raceGoal) {
            // A tombstone lands on the dashboard's no-goal note; a genuinely
            // absent goal still means onboarding, exactly as before.
            if (goalMode === 'no_goal') {
                showDashboard();
                return true;
            }
            openOnboardingScreen();
            return true;
        }
        showDashboard(true);
        return true;
    }

    // Reconcile only when the runner returns to the tab; goal changes are rare,
    // so there is deliberately no timer or polling loop.
    async function refreshRaceGoalOnReturn() {
        if (window.__demoMode || !sessionToken || sessionToken === 'demo') return false;
        try {
            const resp = await apiCall('GET', 'check-session');
            const data = await resp.json();
            if (!resp.ok || !data.valid) return false;
            // The reference is synced before reconcile can return early — a
            // corrected result elsewhere must repaint even when the goal
            // itself did not change. Older responses without the field leave
            // the mirror alone.
            if ('pace_reference' in data) syncPaceReference(data.pace_reference);
            // Reconcile first: if the canonical goal changed it drops the
            // local course copy, and releasing the deferred insight before
            // that could read the obsolete course.
            const changed = reconcileServerRaceGoal(data);
            // A successful check-session doubles as the auth-confirmed seam —
            // covers a startup check that failed on a transient network error.
            courseAuthReady();
            // Receipts update the badges without touching the loaded plan.
            applyCoachSyncHistory(data);
            if (!changed) adoptServerPlanMoves(data);
            return changed;
        } catch (err) {
            console.warn('Goal refresh failed — keeping the cached goal', err);
            return false;
        }
    }

    // =========================================================================
    // Restore session or default to demo mode
    // =========================================================================

    const savedToken = savedSessionToken;
    // entryParam and the ephemeral-demo flag were already resolved at the top
    // of this file (before initCourseCard's restore) — demoVisitOnly here is
    // simply that decision, kept under its own name so the branch reads
    // clearly: a ?entry=demo visit over a saved account runs the showcase in
    // memory and writes nothing, so the stored session and goal are exactly
    // as the account left them on the next visit.
    const demoVisitOnly = demoEphemeral;
    if (savedToken && savedToken !== 'demo' && !demoVisitOnly) {
        // Real Garmin session — restore cached profile data for instant render
        sessionToken = savedToken;
        demoEphemeral = false;
        displayName = localStorage.getItem('pacey_display_name') || 'Runner';
        profileImageUrl = localStorage.getItem('pacey_profile_image_url') || '';
        const cachedRaceGoal = localStorage.getItem('pacey_race_goal');
        const hasCachedRaceGoal = cachedRaceGoal && cachedRaceGoal !== 'null';
        window.__demoMode = false;
        // Hide demo CTAs since we have a real session
        const demoCta = $('#pacey-demo-cta');
        if (demoCta) demoCta.hidden = true;

        // Show dashboard immediately from cached data — no flash of demo mode
        // while waiting for the check-session network round-trip. A persisted
        // no-goal choice lands on the dashboard too — only a genuinely absent
        // goal (legacy state, no tombstone) still opens onboarding.
        if (hasCachedRaceGoal) {
            try { raceGoal = JSON.parse(cachedRaceGoal); } catch (e) {}
            showDashboard();
        } else if (goalMode === 'no_goal') {
            showDashboard();
        } else {
            openOnboardingScreen();
        }

        // Verify session in the background — if invalid, fall back to demo mode
        apiCall('GET', 'check-session').then(async (resp) => {
            const data = await resp.json();
            // Only a clear "not valid" ends the session. Anything else is the
            // server having trouble, handled like a lost connection below.
            const expired = resp.status === 401 || (resp.ok && data.valid === false);
            if (!expired && !(resp.ok && data.valid)) throw new Error(`Session check failed: ${resp.status}`);
            if (!expired) {
                // Update with fresh data from the server
                displayName = data.display_name || displayName;
                profileImageUrl = data.profile_image_url || profileImageUrl;
                // Update cache with latest profile data
                localStorage.setItem('pacey_display_name', displayName);
                localStorage.setItem('pacey_profile_image_url', profileImageUrl);
                // Refresh avatar + greeting in case the data changed
                greetingEl.textContent = tr(displayName);
                updateAvatar();
                // The reference mirrors ahead of reconcile so an unchanged
                // goal cannot skip a pace correction made on another device.
                if ('pace_reference' in data) syncPaceReference(data.pace_reference);
                // Local storage paints immediately, but the email-keyed server
                // goal is canonical and replaces any stale browser copy.
                reconcileServerRaceGoal(data);
                // Sync receipts ride check-session so the plan's "Synced"
                // badges stay current across devices even when the plan
                // itself comes from the local or server cache.
                applyCoachSyncHistory(data);
                // The session is now proven — release the course insight the
                // early restore deferred rather than requesting unauthenticated.
                courseAuthReady();
                // Pre-seed AI insights and coach plan caches from the server's
                // persistent store if the frontend doesn't have them. This
                // covers the new-device case where localStorage is empty but
                // the server has cached data from another device.
                if (data.cached_ai_insights && !readAICache()) {
                    writeAICache(data.cached_ai_insights);
                }
                if (data.cached_coach_plan && !readCoachCache()) {
                    writeCoachCache(data.cached_coach_plan);
                }
                adoptServerPlanMoves(data);
            } else {
                // Session expired — clear the account keys. An explicit
                // ?entry=login visit keeps the login modal it was promised
                // (over the demo backdrop); every other visit came here
                // through the landing's saved-token hint, so it bounces
                // back there flagged signed-out rather than silently
                // dropping into the demo.
                sessionToken = '';
                clearAccountStorage();
                forgetAccountState();
                // The mode travels with the account — an expired session
                // leaves nothing to show it against in demo mode.
                setGoalMode('');
                setPaceReference(null);
                clearSWRCaches();
                clearAICache();
                clearCoachCache();
                coachLoadedWeekKey = '';
                if (entryParam === 'login') {
                    startDemoMode();
                    openLoginModal();
                } else {
                    // Keep the app page hash on the bounce — the landing's
                    // entry links carry it through so a fresh sign-in still
                    // lands on the page the runner was on.
                    const bouncedHash = /#(overview|activities|readiness|plan)$/.test(window.location.hash)
                        ? window.location.hash : '';
                    window.location.replace('/pacey/?signed-out=1' + bouncedHash);
                }
            }
        }).catch(() => {
            // Network or server error — keep showing the cached dashboard.
            // The user can still see their data; API calls will retry on the
            // next interaction. Don't flash demo mode for a transient error.
            console.warn('Session check failed — showing cached data');
        });
    } else {
        // No usable saved session — run the demo as the backdrop either
        // way (it owns no data requests), but only an explicit demo entry
        // or a returning demo visitor lands on it silently. A direct app
        // visit with no session is asked to sign in, since the demo is a
        // deliberate choice on the landing, not the app's default door.
        startDemoMode({ persist: !demoVisitOnly });
    }

    // Sign-in opens whenever there is no real account behind this visit and
    // the visit didn't explicitly ask for the demo: the landing's
    // "Open Pacey" (?entry=login) always does, and so does a plain
    // first-time /pacey/app.html hit. A restored real account never sees
    // it, and a returning demo session isn't nagged.
    const realAccountBehindVisit = !!(savedToken && savedToken !== 'demo' && !demoVisitOnly);
    if (!realAccountBehindVisit && (entryParam === 'login' || (!isDemoEntry && !savedToken))) {
        openLoginModal();
    }

    // =========================================================================
    // Auto-refresh — re-fetch training vitals when the tab regains focus
    // or on a periodic interval, so a user who stays logged in sees fresh
    // data without manually reloading the page. Skipped in demo mode (no
    // real API to call) and only triggers if at least 1 hour has passed
    // since the last fetch, avoiding redundant calls on rapid tab switches.
    // =========================================================================

    const AUTO_REFRESH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour — matches SWR TTL
    const FAILED_LOAD_RETRY_MS = 5 * 60 * 1000;

    // The "last fetched" time that makes the next refresh due in five minutes.
    function dataRetryTime() {
        return Date.now() - AUTO_REFRESH_INTERVAL_MS + FAILED_LOAD_RETRY_MS;
    }

    // Re-fetch if enough time has passed since the last fetch, then let
    // readiness catch up with any run that arrived.
    function refreshDataIfStale() {
        if (window.__demoMode || garminRefresh) return;
        if (Date.now() - lastDataFetchTime < AUTO_REFRESH_INTERVAL_MS) return;
        refreshGarminData().then(checkReadiness);
    }

    // Never rejects. A call made while one is running shares it, so two can
    // never sign in to Garmin at once.
    let garminRefresh = null;
    function refreshGarminData() {
        if (garminRefresh) return garminRefresh;
        lastDataFetchTime = Date.now();
        // Silently re-fetch — no overlay, just update the data in place.
        // loadAllData shows the overlay which is disruptive for a background
        // refresh, so we fetch metrics + activities + mileage directly and
        // re-render without the loading state.
        garminRefresh = (async () => {
            try {
                // Metrics first (it stocks the shared cache), then the two
                // readers in parallel — same sequencing as loadAllData so a
                // background refresh can never trip the concurrent-login race.
                const metricsResp = await apiCallWithAuthRetry('GET', 'metrics');
                const metricsData = await metricsResp.json();
                if (metricsResp.ok && metricsData.metrics) {
                    renderMetrics(metricsData.metrics);
                    writeSWRCache(METRICS_CACHE_KEY, metricsData.metrics);
                }
                const [activitiesResp, mileageResp] = await Promise.all([
                    apiCallWithAuthRetry('GET', `activities?limit=${ACTIVITIES_PAGE_SIZE}&offset=0`),
                    apiCallWithAuthRetry('GET', 'activities?mode=mileage&weeks=12'),
                ]);
                const activitiesData = await activitiesResp.json();
                const mileageData = await mileageResp.json();
                if (activitiesResp.ok && activitiesData.activities) {
                    const acts = activitiesData.activities;
                    // Every activity page carries the account baseline — the
                    // background refresh is a sync seam like the first load.
                    if ('pace_reference' in activitiesData) {
                        syncPaceReference(activitiesData.pace_reference);
                    }
                    fullActivitiesLoaded = acts;
                    activitiesLoaded = true;
                    activitiesOffset = activitiesData.next_offset;
                    const more = $('#pacey-load-more-activities');
                    if (more) more.hidden = activitiesOffset == null;
                    renderActivities(acts);
                    renderCalendar(acts);
                    renderPaceDistribution(acts);
                    renderHrPaceScatter(acts);
                    // Same recovery as the foreground load — a post-race Plan
                    // page opened before the list landed gets its history now.
                    repaintPlanIfVisible();
                }
                if (mileageResp.ok && mileageData.weeks) {
                    renderMileageChart(mileageData.weeks);
                    writeSWRCache(MILEAGE_CACHE_KEY, mileageData.weeks);
                }
                if (metricsResp.ok && activitiesResp.ok && mileageResp.ok) showDataLoadNote('');
                else lastDataFetchTime = dataRetryTime();
            } catch (err) {
                lastDataFetchTime = dataRetryTime();
                // Network error during background refresh — silently skip.
                // The user still sees the cached data; next manual reload
                // or tab switch will retry.
                console.warn('Background refresh failed:', err);
            } finally {
                garminRefresh = null;
            }
        })();
        return garminRefresh;
    }

    // Re-fetch when the tab becomes visible again (user switches back
    // from another tab or app). This is the primary refresh trigger for
    // most users — they leave the tab open, check other things, come back.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !dashboardScreen.hidden) {
            refreshRaceGoalOnReturn().then(goalChanged => {
                if (goalChanged) return;
                // A calendar-week boundary crossed while the tab was hidden —
                // the loaded plan belongs to the old week, so the Plan page
                // regenerates the remaining forecast. coachGenerating already
                // guards against a second build landing in parallel.
                if (getPageFromHash() === 'plan' && coachLoadedWeekKey !== currentPlanWeekKey()) {
                    openPlanPage();
                    return;
                }
                refreshDataIfStale();
            });
        }
    });

    // Periodic fallback — if the user never switches tabs, re-fetch every
    // hour. This covers long idle sessions where the tab stays visible.
    setInterval(refreshDataIfStale, AUTO_REFRESH_INTERVAL_MS);

});
