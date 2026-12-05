(() => {
  const tablePath = /^\/games\/([A-Za-z0-9_-]{6,80})\/?$/;
  const activeTable = () => tablePath.exec(location.pathname)?.[1];
  let mounted;
  let detach;
  const initialTable = activeTable();
  let initialLoad = true;

  function reconcile() {
    const table = activeTable();
    if (table === mounted) return;
    detach?.();
    mounted = table;
    detach = table ? mount(table, initialLoad && table === initialTable ? Math.floor(performance.timeOrigin) : Date.now()) : undefined;
    initialLoad = false;
  }

  function mount(table, since) {
    const visit = crypto.randomUUID();
    const nameSelector = '.table-player-name';
    const boxSelector = '.table-player-infos-ctn, .table-player-infos';
    const cardsSelector = '.table-player-cards, .table-player-card, .card';
    const intervalMs = 5500;
    const controller = new AbortController();
    const {signal} = controller;
    const overlay = document.createElement('div');
    overlay.className = 'pn-seat-stats-layer';
    const status = document.createElement('div');
    status.className = 'pn-seat-stats-status';
    status.setAttribute('role', 'status');
    status.hidden = true;
    overlay.append(status);
    document.body.append(overlay);

    const nameOf = node => (node.querySelector('.table-player-name-text')?.textContent ?? node.textContent).trim().normalize('NFC');
    const nameNodes = () => [...document.querySelectorAll('.table-player ' + nameSelector)].filter(node => nameOf(node));
    const badges = new Map();
    const layouts = new Map();
    const defaultLayout = {x: null, y: null, expanded: false};
    let badgeSequence = 0;
    const observed = new Set();
    let statistics = new Map();
    let groupLabel = '';
    let gameLabel = '';
    let sizeLabel = '';
    let viewKey = '';
    let viewRevision = 0;
    let showHud = false;
    let delay = intervalMs;
    let probeHand;
    let probeLiveId;
    let tryReplayer = false;
    let checkedReplayer = false;
    let probeMayBeOld = false;
    let replayerIds = [];
    let replayerHints = [];
    let emptyProbes = 0;
    let checkedLogHead = false;
    let numberedSearch;
    let trustedTip = false;
    const requestedLogs = new Set();
    let siteHandNumber;
    const logPath = '/api/games/' + table + '/log_v3';
    const resourceObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (requestedLogs.delete(entry.name)) continue;
        const url = new URL(entry.name);
        if (url.origin !== location.origin || url.pathname !== logPath) continue;
        const number = Number(url.searchParams.get('hand_number'));
        if (Number.isSafeInteger(number) && number > 0) siteHandNumber = number;
      }
    });
    resourceObserver.observe({type: 'resource', buffered: true});
    let currentLive;
    let savedInVisit = false;
    let frame = 0;
    let timer = 0;

    function tableView(nodes = nameNodes()) {
      const names = [...new Set(nodes.map(nameOf))];
      const seats = new Set(nodes.map(node => node.closest('.table-player')));
      const activeSeats = [...seats].filter(seat => !seat.matches(
        '.away, .sit-out, .sitting-out, .is-sitting-out, [data-sitting-out="true"], [hidden]',
      ) && visibleRect(seat)).length;
      const mode = document.querySelector('.game-infos [data-game-type], .game-infos .game-type, .game-infos .blind-value, #table[data-game-type]');
      const game = (mode?.getAttribute('data-game-type') ?? mode?.textContent ?? '').trim().slice(0, 80);
      return {names, activeSeats, game, key: JSON.stringify([names, activeSeats, game])};
    }

    function note(text) {
      status.hidden = !text;
      if (status.textContent !== text) status.textContent = text;
    }

    function visibleRect(node) {
      const rect = node.getBoundingClientRect();
      return rect.width && rect.height && getComputedStyle(node).visibility !== 'hidden' ? rect : null;
    }

    function layoutFor(name) {
      return layouts.get(name) ?? defaultLayout;
    }

    function saveLayout(name, change) {
      layouts.set(name, {...layoutFor(name), ...change});
      ask({type: 'save-hud-layout', name, change}).catch(() => {
        if (!signal.aborted) note('Seat Stats: Could not save the HUD layout.');
      });
    }

    function place(badge, left, top) {
      const margin = 4;
      const halfWidth = badge.offsetWidth / 2;
      const center = Math.max(halfWidth + margin, Math.min(window.innerWidth - halfWidth - margin, left));
      const y = Math.max(margin, Math.min(window.innerHeight - badge.offsetHeight - margin, top));
      badge.style.left = center + 'px';
      badge.style.top = y + 'px';
      return {left: center, top: y};
    }

    function makeBadge(node) {
      const badge = document.createElement('div');
      const header = document.createElement('div');
      const handle = document.createElement('div');
      const username = document.createElement('span');
      const count = document.createElement('span');
      const scope = document.createElement('span');
      const toggle = document.createElement('button');
      const headline = document.createElement('div');
      const details = document.createElement('div');
      badge.className = 'pn-seat-stats';
      header.className = 'pn-seat-stats-header';
      handle.className = 'pn-seat-stats-handle';
      handle.tabIndex = 0;
      handle.setAttribute('role', 'group');
      handle.title = 'Drag or use the arrow keys to move';
      username.className = 'pn-seat-stats-name';
      count.className = 'pn-seat-stats-count';
      scope.className = 'pn-seat-stats-scope';
      toggle.className = 'pn-seat-stats-toggle';
      toggle.type = 'button';
      headline.className = 'pn-seat-stats-headline';
      details.className = 'pn-seat-stats-details';
      details.id = 'pn-seat-stats-details-' + ++badgeSequence;
      toggle.setAttribute('aria-controls', details.id);
      handle.append(username, count, scope);
      header.append(handle, toggle);
      badge.append(header, headline, details);
      overlay.append(badge);

      const state = {badge, handle, username, count, scope, toggle, headline, details, anchor: null, drag: null, name: nameOf(node)};

      function savePosition(left, top) {
        const point = place(badge, left, top);
        saveLayout(state.name, {
          x: Math.round(point.left - state.anchor.left),
          y: Math.round(point.top - state.anchor.boxTop),
        });
      }

      toggle.addEventListener('click', event => {
        event.stopPropagation();
        saveLayout(state.name, {expanded: !layoutFor(state.name).expanded});
        positionSoon();
      });
      handle.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0 || state.drag || !state.anchor) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = badge.getBoundingClientRect();
        state.drag = {id: event.pointerId, startX: event.clientX, startY: event.clientY,
          left: rect.left + rect.width / 2, top: rect.top};
        handle.setPointerCapture(event.pointerId);
        badge.classList.add('pn-seat-stats-dragging');
      });
      handle.addEventListener('pointermove', event => {
        const drag = state.drag;
        if (drag?.id !== event.pointerId) return;
        drag.x = event.clientX - drag.startX;
        drag.y = event.clientY - drag.startY;
        place(badge, drag.left + drag.x, drag.top + drag.y);
      });
      function endDrag(event) {
        const drag = state.drag;
        if (drag?.id !== event.pointerId) return;
        state.drag = null;
        badge.classList.remove('pn-seat-stats-dragging');
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (event.type === 'pointerup' && Math.hypot(dx, dy) >= 2) {
          savePosition(drag.left + dx, drag.top + dy);
        }
        positionSoon();
      }
      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
      handle.addEventListener('lostpointercapture', endDrag);
      handle.addEventListener('click', event => event.stopPropagation());
      handle.addEventListener('keydown', event => {
        const direction = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key];
        if (!Array.isArray(direction) || !state.anchor) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = badge.getBoundingClientRect();
        const step = event.shiftKey ? 24 : 8;
        savePosition(rect.left + rect.width / 2 + direction[0] * step, rect.top + direction[1] * step);
      });

      return state;
    }

    function renderBadge(state) {
      const {badge, handle, username, count, scope, toggle, headline, details, anchor, drag, name} = state;
      const layout = layoutFor(name);
      const counters = statistics.get(name);
      const rate = key => {
        const pair = counters?.metrics?.[key];
        return pair?.[1] ? Math.round(100 * pair[0] / pair[1]) + '%' : '\u2014';
      };
      const split = key => 'IP ' + rate(key + 'IP') + '  OOP ' + rate(key + 'OOP');
      const hands = '(' + (counters?.hands ?? 0) + ')';
      const basic = 'VPIP ' + rate('vpip') + '  PFR ' + rate('pfr') + '  3B ' + rate('threeBet') + '  4B ' + rate('fourBet');

      if (username.textContent !== name) username.textContent = name;
      if (count.textContent !== hands) count.textContent = hands;
      const bucket = [gameLabel, sizeLabel].filter(Boolean).join(' / ');
      if (scope.textContent !== bucket) scope.textContent = bucket;
      scope.hidden = !bucket;
      if (headline.textContent !== basic) headline.textContent = basic;
      if (details.hidden !== !layout.expanded) details.hidden = !layout.expanded;
      if (layout.expanded) {
        const lines = [
          'Fold 3B ' + split('foldThreeBet') + '  SQZ ' + rate('squeeze'),
          'WTSD ' + rate('wtsd') + '  WSD ' + rate('wsd') + '  WWSF ' + rate('wwsf'),
          'C-Bet SRP ' + split('cbetSRP'),
          'C-Bet 3BP ' + split('cbet3BP'),
          'Fold C-Bet SRP ' + split('foldCbetSRP'),
          'Fold C-Bet 3BP ' + split('foldCbet3BP'),
        ].join('\n');
        if (details.textContent !== lines) details.textContent = lines;
      }
      const expanded = String(layout.expanded);
      if (toggle.getAttribute('aria-expanded') !== expanded) {
        toggle.textContent = layout.expanded ? '\u2212' : '+';
        toggle.setAttribute('aria-expanded', expanded);
      }
      const label = (layout.expanded ? 'Collapse' : 'Expand') + ' stats for ' + name;
      if (toggle.getAttribute('aria-label') !== label) toggle.setAttribute('aria-label', label);
      const handleLabel = 'Move HUD for ' + name;
      if (handle.getAttribute('aria-label') !== handleLabel) handle.setAttribute('aria-label', handleLabel);
      if (badge.title !== groupLabel) badge.title = groupLabel;
      if (drag) {
        place(badge, drag.left + (drag.x ?? 0), drag.top + (drag.y ?? 0));
      } else {
        const left = anchor.left + (layout.x ?? 0);
        const top = layout.y === null ? anchor.top : anchor.boxTop + layout.y;
        place(badge, left, top);
      }
    }

    function position() {
      frame = 0;
      if (signal.aborted) return;

      // Measure the player box and visible cards before updating the overlay.
      const anchors = new Set();
      const nodes = showHud ? nameNodes() : [];
      if (showHud) refreshChangedView(tableView(nodes));
      const positions = nodes.flatMap(node => {
        const seat = node.closest('.table-player');
        const box = node.closest(boxSelector) ?? seat.querySelector(boxSelector) ?? seat;
        const rect = visibleRect(box) ?? visibleRect(node);
        if (!rect) return [];
        anchors.add(box);
        let bottom = rect.bottom;
        for (const cards of seat.querySelectorAll(cardsSelector)) {
          if (cards.closest('.hide, [hidden]')) continue;
          const rect = visibleRect(cards);
          if (!rect) continue;
          anchors.add(cards);
          bottom = Math.max(bottom, rect.bottom);
        }
        return [{node, left: rect.left + rect.width / 2, top: bottom + 4, boxTop: rect.top}];
      });

      for (const node of observed) {
        if (anchors.has(node)) continue;
        resize.unobserve(node);
        observed.delete(node);
      }
      for (const node of anchors) {
        if (observed.has(node)) continue;
        resize.observe(node);
        observed.add(node);
      }

      const visible = new Set(positions.map(({node}) => node));
      for (const [node, state] of badges) {
        if (visible.has(node)) continue;
        state.badge.remove();
        badges.delete(node);
      }
      for (const {node, ...anchor} of positions) {
        let state = badges.get(node);
        if (!state) {
          state = makeBadge(node);
          badges.set(node, state);
        }
        state.anchor = anchor;
        state.name = nameOf(node);
        renderBadge(state);
      }
    }

    function positionSoon() {
      if (!frame) frame = requestAnimationFrame(position);
    }

    const resize = new ResizeObserver(positionSoon);
    const mutations = new MutationObserver(records => {
      if (showHud && records.some(record => !overlay.contains(record.target))) positionSoon();
    });
    mutations.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden'],
    });
    window.addEventListener('resize', positionSoon, {signal});
    window.addEventListener('scroll', positionSoon, {capture: true, passive: true, signal});
    positionSoon();

    async function ask(message) {
      const response = await chrome.runtime.sendMessage({...message, table, visit});
      if (!response || response.error) throw new Error(response?.error ?? 'Extension response missing');
      return response.value;
    }

    function requestJson(url) {
      return fetch(url, {
        headers: {Accept: 'application/json'},
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
    }

    async function requestLog(handNumber, after) {
      const url = new URL(logPath, location.origin);
      if (handNumber) url.searchParams.set('hand_number', handNumber);
      url.searchParams.set('after_at', after);
      if (requestedLogs.size > 40) requestedLogs.clear();
      requestedLogs.add(url.href);
      const response = await requestJson(url);
      if (response.status === 429) return rateLimited(response);
      if (!handNumber && [400, 404, 410, 422].includes(response.status)) return {rows: [], needsHand: true};
      if (response.status === 404 && handNumber) return {rows: []};
      if (!response.ok) throw new Error('Poker Now hand log returned HTTP ' + response.status);

      let data = await response.json();
      if (typeof data === 'string') data = JSON.parse(data);
      const logs = Array.isArray(data) ? data : data?.logs;
      if (!Array.isArray(logs)) throw new Error('Poker Now returned an unexpected hand log format');
      const rows = logs.map(item => {
        const order = Number(item.createdAt ?? item.created_at ?? item.order);
        const entry = item.msg ?? item.entry;
        if (!Number.isSafeInteger(order) || order <= 0 || typeof entry !== 'string') {
          throw new Error('Poker Now returned an invalid hand log entry');
        }
        return {entry, order, at: item.at};
      });
      return {rows};
    }

    async function rateLimited(response) {
      const pause = await ask({type: 'log-rate-limited', retryAfter: response.headers.get('Retry-After')});
      return {rows: [], ...pause};
    }

    function handNumber(hand) {
      const number = Number(hand?.number ?? hand?.handNumber);
      return Number.isSafeInteger(number) && number > 0 ? number : 0;
    }

    function useHandHints(hands, since) {
      let latest = 0;
      let firstNew = Infinity;
      for (const hand of hands) {
        const number = handNumber(hand);
        if (!number) continue;
        latest = Math.max(latest, number);
        if ((Number(hand.startedAt) || Date.parse(hand.startedAt)) >= since) firstNew = Math.min(firstNew, number);
      }
      if (!latest) return false;
      probeMayBeOld = firstNew === Infinity;
      trustedTip = true;
      probeHand = probeMayBeOld ? latest : firstNew;
      return true;
    }

    async function probeReplayer(since) {
      const response = await requestJson('/api/hand-replayer/game/' + table);
      if (response.status === 429) return rateLimited(response);
      tryReplayer = false;
      checkedReplayer = true;
      if (!response.ok) return {rows: []};
      let data = await response.json();
      if (typeof data === 'string') data = JSON.parse(data);
      const list = Array.isArray(data) ? data : data?.hands;
      if (!Array.isArray(list) || useHandHints(list, since)) return {rows: []};
      // The public Replayer list can contain only opaque IDs. Resolve its ends
      // to locate the current hand without importing the older hand bodies.
      const id = entry => typeof entry === 'string' ? entry : entry?.id ?? entry?.handId;
      replayerIds = [...new Set([id(list[0]), id(list.at(-1))])].filter(value =>
        typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value));
      return {rows: []};
    }

    async function probeReplayerHand(since) {
      const response = await requestJson('/api/hand-replayer/hand/' + replayerIds[0]);
      if (response.status === 429) return rateLimited(response);
      replayerIds.shift();
      if (response.ok) {
        let detail = await response.json();
        if (typeof detail === 'string') detail = JSON.parse(detail);
        const hand = detail?.hand ?? detail;
        if (handNumber(hand)) replayerHints.push({number: handNumber(hand), startedAt: hand.startedAt});
      }
      if (!replayerIds.length) useHandHints(replayerHints, since);
      return {rows: []};
    }

    const logTime = row => Number.isFinite(Date.parse(row.at)) ? Date.parse(row.at)
      : row.order > 1e13 ? row.order / 100 : row.order;

    const marker = /^-- (starting|ending) hand #(\d+)\b/i;

    async function seekNumberedLog(since) {
      const {number, low, high, attempts} = numberedSearch;
      const result = await requestLog(number, 0);
      if (result.retryAt) return result;
      const events = result.rows.map(row => ({row, match: marker.exec(row.entry.trim())}))
        .filter(({match}) => Number(match?.[2]) === number);
      const ended = events.find(({match}) => match[1].toLowerCase() === 'ending');
      const beforeVisit = ended && logTime(ended.row) < since;
      const floor = beforeVisit ? number : low;
      const ceiling = beforeVisit ? high : number;
      if (attempts >= 23 || ceiling && ceiling - floor <= 1) {
        probeHand = ceiling ?? floor + 1;
        numberedSearch = null;
      } else {
        numberedSearch = {
          low: floor, high: ceiling, attempts: attempts + 1,
          number: ceiling ? Math.floor((floor + ceiling) / 2) : number * 2,
        };
      }
      return {rows: [], searching: Boolean(numberedSearch)};
    }

    async function fetchRows({cursor, nextHand, loggingEnabled, liveId, since, knownHand}) {
      if (!loggingEnabled) return {rows: []};
      const permit = await ask({type: 'log-permit', foreground: document.visibilityState === 'visible'});
      if (permit.retryAt || permit.loggingEnabled === false) return {rows: [], ...permit};
      if (probeLiveId !== liveId) {
        probeLiveId = liveId;
        probeHand = undefined;
        tryReplayer = false;
        checkedReplayer = false;
        probeMayBeOld = false;
        replayerIds = [];
        replayerHints = [];
        emptyProbes = 0;
        checkedLogHead = false;
        numberedSearch = null;
        trustedTip = false;
      }

      // A numbered request from Poker Now's own ledger is an exact table-local hint.
      if (!nextHand && siteHandNumber) {
        probeHand = siteHandNumber;
        siteHandNumber = undefined;
        probeMayBeOld = true;
        trustedTip = false;
        numberedSearch = null;
      }
      const requestedHand = nextHand ?? probeHand;
      if (!requestedHand && numberedSearch) return seekNumberedLog(since);
      if (!requestedHand && tryReplayer) return probeReplayer(since);
      if (!requestedHand && replayerIds.length) return probeReplayerHand(since);
      const surveying = !requestedHand && checkedReplayer && !checkedLogHead;
      const result = await requestLog(requestedHand, requestedHand || surveying ? cursor : since * 100 - 1);
      if (result.retryAt) return result;
      const rows = result.rows.filter(row => row.order > cursor).sort((a, b) => a.order - b.order);
      if (!requestedHand) {
        const markerNumber = row => Number(marker.exec(row.entry.trim())?.[2] ?? 0);
        probeHand = rows.filter(row => logTime(row) >= since).map(markerNumber).find(Boolean);
        if (surveying) {
          checkedLogHead = true;
          if (!probeHand) {
            const latest = rows.reduce((highest, row) => Math.max(highest, markerNumber(row)), 0);
            const hint = Math.max(latest, knownHand ?? 0);
            if (hint) {
              probeHand = hint;
              probeMayBeOld = true;
            } else {
              numberedSearch = {number: 1, low: 0, high: null, attempts: 0};
            }
          }
        }
        tryReplayer = !probeHand && !checkedReplayer;
        return {rows: [], searching: !probeHand};
      }
      if (!nextHand && probeMayBeOld) {
        const end = rows.find(row => {
          const match = marker.exec(row.entry.trim());
          return match?.[1].toLowerCase() === 'ending' && Number(match[2]) === requestedHand;
        });
        if (end && logTime(end) < since || !rows.length) {
          probeMayBeOld = false;
          if (end && !trustedTip) {
            numberedSearch = {number: requestedHand * 2, low: requestedHand, high: null, attempts: 0};
            probeHand = undefined;
            return {rows: [], searching: true};
          }
          probeHand++;
          if (end) return {rows: [], searching: true};
        }
      }
      if (!nextHand && !rows.length) {
        emptyProbes++;
        if (emptyProbes >= 4) {
          probeHand = undefined;
          checkedReplayer = false;
          checkedLogHead = false;
          emptyProbes = 0;
        }
      } else {
        emptyProbes = 0;
      }
      return {rows, requestedHand};
    }

    function heroName() {
      const own = document.querySelector('.table-player.you .table-player-name, .table-player.is-you .table-player-name, .you-player .table-player-name');
      return own ? nameOf(own) : '';
    }

    function applyProfiles(view, data) {
      viewRevision++;
      viewKey = view.key;
      gameLabel = data.gameLabel ?? '';
      sizeLabel = data.sizeLabel ?? '';
      groupLabel = data.group ? [data.variant, sizeLabel].filter(Boolean).join(' / ') : gameLabel;
      statistics = new Map(view.names.map((name, i) => [name, data.profiles[i]]));
      positionSoon();
    }

    function refreshChangedView(view) {
      if (view.key === viewKey) return;
      viewKey = view.key;
      const revision = ++viewRevision;
      statistics = new Map();
      gameLabel = '';
      sizeLabel = '';
      groupLabel = '';
      ask({type: 'hud-profiles', ...view}).then(data => {
        if (!signal.aborted && showHud && viewRevision === revision) applyProfiles(view, data);
      }).catch(() => {});
    }

    function showStats(view, data) {
      showHud = data.showHud;
      if (view.key === tableView().key) applyProfiles(view, data);
      else positionSoon();
    }

    async function update() {
      if (signal.aborted || activeTable() !== table) return;
      try {
        const cursor = await ask({type: 'cursor', since});
        if (showHud !== cursor.showHud) {
          showHud = cursor.showHud;
          positionSoon();
        }
        if (currentLive !== cursor.liveId) {
          currentLive = cursor.liveId;
          savedInVisit = false;
        }
        if (cursor.loggingEnabled && !savedInVisit) note('Seat Stats: Checking Poker Now for new hands…');
        const {rows, retryAt, pausedUntil, requestedHand, searching} = await fetchRows(cursor);
        if (signal.aborted || activeTable() !== table) return;

        const view = tableView();
        const capture = {hero: heroName(), loggingGeneration: cursor.loggingGeneration, liveId: cursor.liveId, requestedHand};
        const data = await ask({type: 'sync', rows, ...view, ...capture});
        if (signal.aborted) return;
        showStats(view, data);
        savedInVisit ||= data.savedLiveId === currentLive;

        const isPaused = pausedUntil > Date.now();
        const resumes = isPaused ? new Date(pausedUntil).toLocaleTimeString() : '';
        note(!data.loggingEnabled ? 'Seat Stats: Hand logging is off.'
          : isPaused ? 'Seat Stats: Poker Now rate limit. Resuming after ' + resumes + '.'
          : !savedInVisit ? (searching ? 'Seat Stats: Locating the current hand in Poker Now’s log.' : 'Seat Stats: Waiting for Poker Now to publish a completed hand.')
          : data.disk || (view.names.length ? '' : 'Seat Stats: Waiting for players.'));
        delay = retryAt ? Math.min(intervalMs, Math.max(250, retryAt - Date.now())) : intervalMs;
      } catch (error) {
        if (signal.aborted) return;
        note('Seat Stats: ' + error.message);
        delay = Math.min(120000, Math.max(delay, 5000) * 2);
      }
      if (!signal.aborted) timer = setTimeout(update, delay);
    }

    async function start() {
      try {
        const view = tableView();
        const [data, saved] = await Promise.all([
          ask({type: 'sync', rows: [], ...view}), ask({type: 'hud-layout'}).catch(() => []),
          ask({type: 'cursor', since}),
        ]);
        if (!signal.aborted) {
          for (const [name, layout] of saved) layouts.set(name, {...defaultLayout, ...layout});
          showStats(view, data);
        }
      } catch {
        // The regular polling attempt reports errors and handles retries.
      }
      if (!signal.aborted) update();
    }

    start();

    return () => {
      controller.abort();
      ask({type: 'leave'}).catch(() => {});
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      resourceObserver.disconnect();
      resize.disconnect();
      mutations.disconnect();
      overlay.remove();
    };
  }

  reconcile();
  window.addEventListener('popstate', reconcile);
  // Poker Now can create a table using same-document navigation.
  setInterval(reconcile, 1000);
})();
