/* Pacey's Chinese layer for words that arrive while the app runs.
 *
 * tr() in js/site-lang.js covers text written in our own files. This file adds
 * coach(): the coach's sentences, which the server writes and saves in English.
 * The saved English is never changed. In Chinese, coach() answers from, in turn,
 * the dictionary, a pattern (sentences the server fills in from a template), or
 * a Chinese version fetched from the server and remembered on this device. A
 * text with none of these yet is shown in English and swapped when it arrives.
 */
(function () {
    'use strict';

    const API_URL = '/pacey/api/coach-plan';
    const TOKEN_KEY = 'pacey_session_token';
    const STORE_KEY = 'pacey_coach_zh_v2'; // [[english, chinese], …], oldest first; pacey.js clears it on sign-out
    const STORE_LIMIT = 800;
    // Within the server's caps (TRANSLATE_* in api/coach-plan.py). Fewer
    // characters than it allows, so a long page is written by several requests
    // at once instead of one slow one.
    const BATCH_TEXTS = 40;
    const BATCH_CHARS = 4000;
    const MAX_CHARS = 4000; // the six summaries joined into one read are the longest
    const BATCH_DELAY_MS = 50;
    const READY_TIMEOUT_MS = 12000;
    const RETRY_AFTER_MS = 10 * 60 * 1000;

    // -------------------------------------------------------------------------
    // Sentences the server builds from a template
    // -------------------------------------------------------------------------

    const P = '([\\d:–-]+)'; // a pace, or a range of two
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    // 'Aug 30' (the server's own short form) -> 8月30日
    function shortDate(text) {
        const [month, day] = text.split(' ');
        return new Date(2024, MONTHS.indexOf(month), Number(day))
            .toLocaleDateString(siteLang.locale, { month: 'long', day: 'numeric' });
    }

    // '2026-03-01' -> 2026年3月1日
    function isoDate(text) {
        const [year, month, day] = text.split('-').map(Number);
        return new Date(year, month - 1, day)
            .toLocaleDateString(siteLang.locale, { year: 'numeric', month: 'long', day: 'numeric' });
    }

    // The run that proves goal pace, inside a trajectory note.
    function goalPaceProof(text) {
        let m = text.match(/^already held goal pace for ([\d.]+) km \(([\d:]+)\/km on (\w{3} \d+)\)$/);
        if (m) return `${shortDate(m[3])}你已经用目标配速跑过 ${m[1]} 公里（配速 ${m[2]}）`;
        m = text.match(/^already covered ([\d.]+) km at ([\d:]+)\/km — within (\d+)s\/km of goal pace — on (\w{3} \d+)$/);
        return m && `${shortDate(m[4])}你已经以 ${m[2]} 的配速跑过 ${m[1]} 公里，与目标配速每公里只差 ${m[3]} 秒`;
    }

    // What a goal suggestion calls a race the runner never named.
    const UNNAMED_RACES = {
        'Saved race': '保存的比赛', '5K': ' 5K 比赛', '10K': ' 10K 比赛', 'Half Marathon': '半程马拉松', 'Marathon': '全程马拉松',
    };

    // How each trajectory note ends: as training goes on, or in race week.
    const BEHIND_ENDS = {
        'The plan ramps toward it, but the gap is large — a more conservative goal time or a longer block is worth considering.':
            '计划会逐步向目标推进，但目前差距较大，可以考虑放宽目标成绩，或延长备赛周期。',
        'The race is days away, so there is no time to close that gap — treat the goal as a stretch and run to current fitness.':
            '距离比赛只剩几天，已经来不及弥补这个差距。可以把目标当作一次挑战，比赛时按目前的体能来跑。',
    };
    const AHEAD_ENDS = {
        'The goal may be conservative.': '你的目标可能定得偏保守。',
        'The work is banked — race week is about arriving fresh, not adding more.': '训练已经到位，比赛周的重点是养足体力，不需要再加量。',
    };
    const MIXED_ENDS = {
        'Build the long runs toward that shape before race day.': '在比赛日之前，逐步把长距离提升到这个水平。',
        'With the race days away, that is about even pacing and fuelling on the day, not more training.':
            '距离比赛只剩几天，关键在于比赛当天保持匀速并做好补给，而不是继续加练。',
    };
    const ON_TRACK_ENDS = {
        'Keep the block moving.': '按照计划继续训练即可。',
        'The block is done — race week is about arriving fresh and executing the plan.': '训练已经完成，比赛周的重点是养足体力，并按计划完成比赛。',
    };

    // [pattern, (match) => Chinese] for sentences the server builds itself. A
    // writer that cannot place part of the sentence returns nothing, and the
    // text is fetched like any other.
    const PATTERNS = [
        // Workout steps (_segment_detail, _flatten_workout_steps). km and m stay
        // as they are beside a number.
        [/^(?:[\d.]+|--) k?m$/, m => m[0]],
        [/^([\d.]+) min$/, m => `${m[1]} 分钟`],
        [/^(\d+) s$/, m => `${m[1]} 秒`],
        [/^(\d+)×$/, m => `${m[1]} 组`],
        // Workout titles (_attach_workout_details)
        [/^Long run, ([\d.]+) km at goal pace$/, m => `长距离，含 ${m[1]} 公里目标配速`],
        // Demo plan titles, and the demo's own trajectory note (pacey.js)
        [/^Long ([\d.]+) ?km$/, m => `长距离 ${m[1]} 公里`],
        [new RegExp(`^Your recent quality work \\(${P}/km\\) is where the plan expects it, and your long runs sit at a sustainable aerobic shape — keep the block moving\\.$`), m =>
            `你最近的强度课（${m[1]}）符合计划的预期，长距离也保持在可持续的有氧强度。按照计划继续训练即可。`],
        // Goal suggestions (api/lib/_goal_suggestions.py)
        [/^Estimated from (.+) \((\d{4}-\d\d-\d\d)\)$/, m =>
            `根据${UNNAMED_RACES[m[1]] || (/^[A-Za-z\d]/.test(m[1]) ? ' ' : '') + m[1]}（${isoDate(m[2])}）推算`],
        // Trajectory notes (_build_trajectory)
        [new RegExp(`^Your recent quality work \\(${P}\\) is off the ~${P}/km tempo your ${P}/km goal demands, and your long runs \\(${P}\\) sit short of the ~${P}/km aerobic base this goal expects\\. (.+)$`), m =>
            BEHIND_ENDS[m[6]] && `你最近的强度课（${m[1]}）还没有达到目标配速 ${m[3]} 所需的节奏跑配速（约 ${m[2]}），长距离（${m[4]}）与目标所需的有氧基础（约 ${m[5]}）也有差距。${BEHIND_ENDS[m[6]]}`],
        [new RegExp(`^Your recent quality work \\(${P}\\) is off the ~${P}/km tempo your ${P}/km goal demands\\. (.+)$`), m =>
            BEHIND_ENDS[m[4]] && `你最近的强度课（${m[1]}）还没有达到目标配速 ${m[3]} 所需的节奏跑配速（约 ${m[2]}）。${BEHIND_ENDS[m[4]]}`],
        [new RegExp(`^Your long runs \\(${P}\\) sit short of the ~${P}/km aerobic base your ${P}/km goal expects\\. (.+)$`), m =>
            BEHIND_ENDS[m[4]] && `你的长距离（${m[1]}）与目标配速 ${m[3]} 所需的有氧基础（约 ${m[2]}）还有差距。${BEHIND_ENDS[m[4]]}`],
        [new RegExp(`^Your recent quality work \\(${P}\\) is quicker than the ~${P}/km tempo your ${P}/km goal demands(?:\\. You've (.+)|, and your long runs \\(${P}\\) sit at goal shape)?\\. (The goal .+|The work .+)$`), m => {
            const proof = m[4] && goalPaceProof(m[4]);
            if (!AHEAD_ENDS[m[6]] || (m[4] && !proof)) return '';
            const also = proof ? `，而且 ${proof}` : m[5] ? `，长距离（${m[5]}）也达到了目标所需的水平` : '';
            return `你最近的强度课（${m[1]}）比目标配速 ${m[3]} 所需的节奏跑配速（约 ${m[2]}）更快${also}。${AHEAD_ENDS[m[6]]}`;
        }],
        [new RegExp(`^Your speed is ahead of the goal — recent quality work at ${P} is quicker than the ${P}/km tempo it demands\\. But the endurance to hold ${P}/km for the race distance isn't proven: no recent run has held goal pace for a meaningful distance, and your long runs \\(${P}\\) aren't yet at the ~${P}/km shape this goal expects\\. (.+)$`), m =>
            MIXED_ENDS[m[6]] && `你的速度已经超过目标的要求：最近的强度课跑到 ${m[1]}，比所需的节奏跑配速 ${m[2]} 更快。但你能否以 ${m[3]} 的配速跑完全程，还有待验证：你近期还没有以目标配速跑过足够长的距离，长距离（${m[4]}）也还没有达到目标所需的水平（约 ${m[5]}）。${MIXED_ENDS[m[6]]}`],
        [new RegExp(`^Your recent quality work \\(${P}\\) is where the plan expects it(?:, and you've (.+)|, and your long runs \\(${P}\\) sit at a sustainable aerobic shape)?\\. (Keep .+|The block .+)$`), m => {
            const proof = m[2] && goalPaceProof(m[2]);
            if (!ON_TRACK_ENDS[m[4]] || (m[2] && !proof)) return '';
            const also = proof ? `，而且 ${proof}` : m[3] ? `，长距离（${m[3]}）也保持在可持续的有氧强度` : '';
            return `你最近的强度课（${m[1]}）符合计划的预期${also}。${ON_TRACK_ENDS[m[4]]}`;
        }],
    ];

    // -------------------------------------------------------------------------
    // Chinese fetched from the server
    // -------------------------------------------------------------------------

    let account = null;         // the session token everything below belongs to
    let known = new Map();      // english -> chinese
    let failed = new Map();     // english -> when it may be asked for again
    let pending = new Set();    // queued or on its way
    let queue = [];
    let queueTimer = null;
    let waiters = [];           // { left: Set, resolve } from coachReady
    let unkept = new Set();     // english whose Chinese is not to be saved anywhere

    function readStore() {
        try {
            const pairs = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
            return Array.isArray(pairs)
                ? pairs.filter(p => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string')
                : [];
        } catch (e) { return []; }
    }

    function writeStore(added) {
        try {
            const merged = new Map(readStore()); // another tab may have added some
            for (const [en, zh] of added) { merged.delete(en); merged.set(en, zh); }
            localStorage.setItem(STORE_KEY, JSON.stringify([...merged].slice(-STORE_LIMIT)));
        } catch (e) { /* storage full or blocked: kept in memory only */ }
    }

    // The signed-in session, or '' for none and the demo. A different one than
    // last time drops everything held for the last.
    function session() {
        let token = '';
        try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { /* no storage, no session */ }
        if (token === 'demo' || window.__demoMode) token = '';
        if (token !== account) {
            account = token;
            clearTimeout(queueTimer);
            queue = [];
            failed = new Map();
            pending = new Set();
            unkept = new Set();
            waiters.splice(0).forEach(w => w.resolve());
            known = new Map(token ? readStore() : []);
        }
        return token;
    }

    function settle(keys) {
        keys.forEach(key => pending.delete(key));
        waiters = waiters.filter(w => {
            keys.forEach(key => w.left.delete(key));
            if (w.left.size) return true;
            w.resolve();
            return false;
        });
    }

    // Put the new Chinese on screen wherever its English is showing.
    function swapInPlace() {
        const content = document.getElementById('pacey-content');
        const dialogs = document.querySelectorAll('[role="dialog"]:not([hidden]):not([inert])');
        [content, ...dialogs].forEach(node => { if (node) siteLang.translate(node); });
    }

    async function fetchBatch(token, keys) {
        const keep = !unkept.has(keys[0]); // sendQueue never mixes the two
        let added = [];
        try {
            const resp = await fetch(API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'translate', texts: keys, token, ...(keep ? {} : { keep: false }) }),
            });
            const zh = resp.ok ? (await resp.json()).zh : null;
            added = keys.filter(key => zh && typeof zh[key] === 'string' && zh[key]).map(key => [key, zh[key]]);
        } catch (e) { /* offline or an unreadable answer: the English stays */ }
        if (session() !== token) return; // signed out meanwhile
        const got = new Set(added.map(pair => pair[0]));
        keys.forEach(key => { if (!got.has(key)) failed.set(key, Date.now() + RETRY_AFTER_MS); });
        if (added.length) {
            added.forEach(([en, zh]) => known.set(en, zh));
            if (keep) writeStore(added);
            siteLang.add(Object.fromEntries(added));
            try { swapInPlace(); } catch (e) { console.error(e); }
        }
        settle(keys);
    }

    function sendQueue() {
        const token = session();
        const keys = queue;
        queue = [];
        sendBatches(token, keys.filter(key => !unkept.has(key)));
        sendBatches(token, keys.filter(key => unkept.has(key)));
    }

    function sendBatches(token, keys) {
        let batch = [];
        let chars = 0;
        keys.forEach(key => {
            if (batch.length && (batch.length >= BATCH_TEXTS || chars + key.length > BATCH_CHARS)) {
                fetchBatch(token, batch);
                batch = [];
                chars = 0;
            }
            batch.push(key);
            chars += key.length;
        });
        if (batch.length) fetchBatch(token, batch);
    }

    function request(key) {
        if (pending.has(key) || key.length > MAX_CHARS || !/[A-Za-z]{2}/.test(key)) return;
        if ((failed.get(key) || 0) > Date.now()) return;
        pending.add(key);
        queue.push(key);
        clearTimeout(queueTimer);
        queueTimer = setTimeout(sendQueue, BATCH_DELAY_MS);
    }

    // -------------------------------------------------------------------------

    // Text that is Chinese already, though it may hold Garmin, km or a run's name;
    // an English sentence may equally hold a Chinese race name. Whichever has more
    // words wins, a Chinese word being about two characters.
    const SHARED_WORDS = /\b(?:Garmin|Connect|Strava|Pacey|GPX|HRV|LSD|PB|VO2max|km|bpm|ms)\b/gi;
    function isChinese(text) {
        const characters = (text.match(/[\u4e00-\u9fff]/g) || []).length;
        if (!characters) return false;
        const words = (text.replace(SHARED_WORDS, ' ').match(/[A-Za-z][A-Za-z'’]+/g) || []).length;
        return characters / 2 >= words;
    }

    const squash = text => text.replace(/\s+/g, ' ').trim();

    function coach(text) {
        if (!window.siteLang || !siteLang.isZh || typeof text !== 'string' || !text.trim()) return text;
        const key = squash(text);
        const token = session();
        if (siteLang.has(key)) return siteLang.tr(key);
        for (const [pattern, write] of PATTERNS) {
            const match = key.match(pattern);
            const zh = match && write(match);
            if (zh) return zh;
        }
        if (known.has(key)) return known.get(key);
        if (token && !isChinese(key)) request(key);
        return text;
    }

    // Resolves once every text has its Chinese, or could not get one, and after
    // 12 seconds at the latest. Await it before replacing a loading state, so
    // the runner rarely sees the swap. Never rejects. `keep` false, for the
    // chat, saves the Chinese neither here nor on the server.
    function coachReady(texts, keep = true) {
        if (!window.siteLang || !siteLang.isZh) return Promise.resolve();
        const list = [texts].flat(Infinity).filter(text => typeof text === 'string');
        session();
        if (!keep) list.forEach(text => unkept.add(squash(text)));
        list.forEach(coach);
        const left = new Set(list.map(squash).filter(key => pending.has(key)));
        if (!left.size) return Promise.resolve();
        return new Promise(resolve => {
            const waiter = { left, resolve };
            waiters.push(waiter);
            setTimeout(() => {
                waiters = waiters.filter(w => w !== waiter);
                resolve();
            }, READY_TIMEOUT_MS);
        });
    }

    window.coach = coach;
    window.coachReady = coachReady;
})();
