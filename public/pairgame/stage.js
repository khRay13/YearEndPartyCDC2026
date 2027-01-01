'use strict';
// The big screen of 翻牌對對碰: what a spectator sees on a television. Every player has a small table where the cards turn
// over live, the standings on the left change places, and the line on top calls out what happens.
// Everybody plays the same layout, so the server tells this screen only shuffled places: it cannot give an answer away.
const stage = (() => {
    const wide = matchMedia('(min-width: 900px) and (min-height: 480px)'); // smaller screens keep the plain ranking
    const on = s => !!s?.spectator && wide.matches;
    const SECOND_CARD_MS = 260; // the two cards of a pair turn one after the other
    const MISS_OPEN_MS = 1000;

    let key = ''; // which game, round and players the tables belong to
    let seats = new Map(); // uid → { box, grid, cards, note, settle }
    let rows = new Map(); // uid → row in the standings
    let before = null; // the players as of the last state, to see what changed
    let leader = null;
    let lastTick = 0;
    let lastMatchSound = 0;

    function reset() {
        for (const seat of seats.values()) seat.settle();
        key = '';
        seats = new Map();
        rows = new Map();
        before = leader = null;
        calls = [];
        clearTimeout(callTimer);
        callTimer = null;
        $('stage').hidden = true;
        $('tables').replaceChildren();
        $('standings').replaceChildren();
        document.body.classList.remove('is-rush');
    }

    // ---- tables ------------------------------------------------------------------------------------------------
    function build(s) {
        for (const seat of seats.values()) seat.settle();
        seats = new Map();
        for (const p of s.players.filter(q => !q.spectator)) {
            const cards = Array.from({ length: s.pairs * 2 }, () => el('div', 'card', el('span', 'sheet', el('span', 'side back'), el('span', 'side face'))));
            const note = el('span', 'seat-note');
            const grid = el('div', 'mini', ...cards);
            const box = el('div', 'seat', el('div', 'seat-head', el('b', '', p.nickname), note), grid);
            seats.set(p.uid, { box, grid, cards, note, settle: () => {} });
        }
        $('tables').className = `tables fit-${s.roundTheme.fit}`;
        $('tables').replaceChildren(...[...seats.values()].map(seat => seat.box));
        layout();
    }

    /** The biggest cards for this many players: tries every arrangement of tables, and of cards on a table. */
    function layout() {
        const n = seats.size;
        if (!n) return;
        const { clientWidth: w, clientHeight: h } = $('tables');
        const count = [...seats.values()][0].cards.length;
        const gap = 12; // between tables
        const head = Math.max(22, innerHeight * .04);
        let best = { cell: 0 };
        for (let across = 1; across <= n; across++) for (const cols of [2, 4, 5, 8]) {
            if (count % cols) continue;
            const down = Math.ceil(n / across);
            const cell = Math.floor(Math.min(((w - gap * (across - 1)) / across - 16 - 5 * (cols - 1)) / cols, ((h - gap * (down - 1)) / down - head - 20 - 6 * (count / cols - 1)) / (count / cols), 130));
            if (cell > best.cell) best = { cell, cols, across };
        }
        $('tables').style.setProperty('--cell', `${best.cell}px`);
        $('tables').style.setProperty('--head', `${head}px`);
        $('tables').style.gridTemplateColumns = `repeat(${best.across}, auto)`;
        for (const seat of seats.values()) seat.grid.style.gridTemplateColumns = `repeat(${best.cols}, var(--cell))`;
    }
    new ResizeObserver(layout).observe($('tables'));

    function open(card, face) {
        const side = card.querySelector('.face');
        if (!side.firstChild) { const img = el('img'); img.src = face.src; img.alt = face.label; side.append(img); }
        card.classList.add('is-open');
    }

    function move(m) {
        const seat = seats.get(m.uid);
        if (!seat || !on(state) || !state.faces.length) return;
        seat.settle(); // the last two cards, if they are still on their way
        const [[a, faceA], [b, faceB]] = m.cards;
        const first = seat.cards[a];
        const second = seat.cards[b];
        const faces = state.faces;
        const timers = [];
        const done = () => {
            timers.forEach(clearTimeout);
            seat.settle = () => {};
            for (const c of [first, second]) c.classList.remove('is-miss');
            if (m.match) { open(first, faces[faceA]); open(second, faces[faceB]); first.classList.add('is-matched'); second.classList.add('is-matched'); }
            else { first.classList.remove('is-open'); second.classList.remove('is-open'); }
        };
        seat.settle = done;
        open(first, faces[faceA]);
        timers.push(setTimeout(() => open(second, faces[faceB]), SECOND_CARD_MS));
        timers.push(setTimeout(() => {
            seat.box.style.setProperty('--heat', Math.min(m.combo - 1, 5));
            seat.box.classList.toggle('is-hot', m.combo >= 3);
            if (!m.match) return [first, second].forEach(c => c.classList.add('is-miss'));
            for (const c of [first, second]) { c.classList.add('is-hit'); setTimeout(() => c.classList.remove('is-hit'), 600); }
            if (performance.now() - lastMatchSound > 300) { lastMatchSound = performance.now(); sounds.match(m.combo); } // ten players: not every one at once
            done();
        }, SECOND_CARD_MS + 260));
        if (!m.match) timers.push(setTimeout(done, SECOND_CARD_MS + MISS_OPEN_MS));
    }

    // ---- standings: rows slide to their new place -------------------------------------------------------------------
    function renderStandings(s) {
        const list = ranked(s);
        const box = $('standings');
        const tops = new Map([...rows].map(([uid, row]) => [uid, row.offsetTop]));
        rows = new Map(list.map(p => {
            const row = rows.get(p.uid) ?? el('div', 'standing');
            row.classList.toggle('is-first', p.rank === 1 && p.score > 0);
            row.replaceChildren(el('b', '', String(p.rank)), el('span', 'who', p.nickname), el('span', 'pts', String(p.score)), bar(p.pairs / s.pairs));
            return [p.uid, row];
        }));
        box.replaceChildren(...rows.values());
        if (reduceMotion.matches) return;
        for (const [uid, row] of rows) {
            const by = (tops.get(uid) ?? row.offsetTop) - row.offsetTop;
            if (by) row.animate([{ transform: `translateY(${by}px)`, zIndex: by > 0 ? 2 : 1 }, { transform: 'none', zIndex: by > 0 ? 2 : 1 }], { duration: 550, easing: 'cubic-bezier(.3, .8, .3, 1)' });
        }
    }

    // ---- calling out what happens: one line at a time, the most important first ----------------------------------------
    let calls = [];
    let callTimer = null;
    function call(weight, text, sound) {
        calls.push({ weight, text, sound, at: performance.now() });
        if (!callTimer) nextCall();
    }
    function nextCall() {
        calls = calls.filter(c => performance.now() - c.at < 2500).sort((a, b) => b.weight - a.weight); // old news is no news
        const c = calls.shift();
        const line = $('announce');
        callTimer = null;
        if (!c) { line.className = 'announce'; line.textContent = `看誰先配完 ${state?.pairs ?? ''} 對！`; return; }
        line.textContent = c.text;
        line.className = 'announce';
        void line.offsetWidth; // restart the animation
        line.className = 'announce is-call';
        c.sound?.();
        callTimer = setTimeout(nextCall, 1500);
    }

    function watch(s) {
        const now = new Map(s.players.filter(p => !p.spectator).map(p => [p.uid, p]));
        if (before) for (const [uid, p] of now) {
            const was = before.get(uid);
            if (!was || p.pairs <= was.pairs) continue;
            if (p.place) call(4, `${p.nickname} 第 ${p.place} 個完成！`, sounds.clear);
            else if (p.combo >= 3) call(2, `${p.nickname} ${p.combo} 連擊！`);
            else if (p.pairs === s.pairs - 1) call(1, `${p.nickname} 只剩最後一對！`);
        }
        before = now;
        const top = ranked(s).filter(p => p.rank === 1);
        if (top.length === 1 && top[0].score > 0) {
            if (leader && leader !== top[0].uid) call(3, `${top[0].nickname} 反超，衝上第一！`);
            leader = top[0].uid;
        }
    }

    function clock(s, playing, left) {
        const rush = on(s) && playing && left > 0 && left <= 10_000;
        document.body.classList.toggle('is-rush', rush);
        const second = Math.ceil(left / 1000);
        if (rush && second !== lastTick) sounds.tick();
        lastTick = rush ? second : 0;
    }

    // ---- before and after a round --------------------------------------------------------------------------------------
    const picture = (f) => { const img = el('img'); img.src = f.src; img.alt = ''; return el('figure', '', img, el('figcaption', '', f.label)); };
    const gallery = s => el('div', 'gallery', ...s.faces.map(picture));

    function recap(r, prefix = '') {
        const item = (title, ...body) => el('div', 'fact', el('span', 'fact-title', title), ...body);
        const c = r?.confused;
        return el('div', 'recap',
            c ? item(prefix + (c.similar ? '最容易搞混' : '最常一起翻錯'), el('div', 'versus', picture(c.a), picture(c.b)), el('span', '', `共翻錯 ${c.count} 次`)) : item(`${prefix}最容易搞混`, el('b', '', '沒有人翻錯！')),
            item(`${prefix}最快完成`, el('b', '', r?.fastest ? `${r.fastest.nickname}　${r.fastest.seconds} 秒` : '這回合沒有人完成')),
            item(`${prefix}最高連擊`, el('b', '', r?.combo ? `${r.combo.nicknames.slice(0, 2).join('、')}${r.combo.nicknames.length > 2 ? ` 等 ${r.combo.nicknames.length} 人` : ''}　${r.combo.combo} 連擊` : '這回合沒有連擊')));
    }

    function render(s) {
        document.body.classList.toggle('is-stage', on(s));
        $('stage').hidden = !on(s);
        if (!on(s)) return;
        const now = `${s.gameNo}:${s.round}:${s.players.filter(p => !p.spectator).map(p => p.uid)}`;
        if (now !== key || resyncStage) {
            if (key.split(':')[0] !== String(s.gameNo)) leader = null;
            key = now;
            before = null;
            resyncStage = false;
            build(s);
            for (const [uid, cards] of Object.entries(s.tables ?? {})) for (const [at, face] of cards) {
                const card = seats.get(uid)?.cards[at];
                if (card) { open(card, s.faces[face]); card.classList.add('is-matched'); }
            }
            if (!callTimer) nextCall();
        }
        for (const p of s.players) {
            const seat = seats.get(p.uid);
            if (!seat) continue;
            seat.note.textContent = p.place ? `第 ${p.place} 個完成` : p.connected ? `${p.pairs} / ${s.pairs}` : '離線';
            seat.box.classList.toggle('is-done', p.place > 0);
        }
        renderStandings(s);
        if (s.phase === 'PLAY') watch(s);
    }
    let resyncStage = false; // after a reconnect: some moves were missed

    return { on, wide, render, reset, move, clock, recap, gallery, resync: () => { resyncStage = true; } };
})();

stage.wide.addEventListener('change', () => { if (state) { resync = true; render(state); } });

connect();
