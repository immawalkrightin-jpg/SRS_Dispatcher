(function () {
    const me = Api.requireRole('Dispatcher');
    const { esc, time } = Util;
    const $ = id => document.getElementById(id);

    const state = {
        rows: [],
        airports: [],
        selectedId: null,
        detail: null,
        options: {},
        algorithm: 'AStar'
    };

    const renderer = new MapRenderer($('map'), $('fps'));
    let refreshTimer = null;

    // ----- map views: 2D canvas (always available) and the optional 3D globe -------------------
    const compass = new CompassRose($('compass'), $('compass-readout'));
    document.querySelector('.compass-panel').addEventListener('toggle', () => compass.resize());

    let activeShown = -1;

    // ----- conflicts (ConflictPanel keeps the list; both views mark what it publishes) -------------
    let conflictMarks = [];
    let conflictSelected = null;
    let conflictReload = null;

    const conflicts = new ConflictPanel({
        list: $('conflict-list'),
        summary: $('conflict-summary'),
        badge: $('conflicts-badge'),
        flight: id => renderer.flights.get(id),
        onSelectFlight: id => selectFlight(id),
        onChange: (list, selectedId) => {
            conflictMarks = list;
            conflictSelected = selectedId;
            renderer.setConflicts(list, selectedId);
            if (view.globe) view.globe.setConflicts(list, selectedId);
        },
        onFocus: conflict => {
            if (workspace !== 'map') setWorkspace('map');
            if (view.mode === '3d' && view.globe && view.globe.followId == null) {
                view.globe.focusOn(conflict.location.lat, conflict.location.lon);
            }
        },
        onNotice: (text, kind, flightId) => feed(text, kind, flightId),
        toast: message => toast(message)
    });

    /** A flight change can end a hold without a conflict broadcast (route approval, event response). */
    function scheduleConflictReload() {
        if (conflictReload !== null) return;
        conflictReload = setTimeout(() => {
            conflictReload = null;
            conflicts.load();
        }, 600);
    }

    const VIEW_KEY = 'skynet.dispatcher.view';
    const view = { mode: '2d', globe: null, loading: null };
    let workspace = 'map';
    let activePane = 'flight';
    let unread = 0;
    let airportOverlay = new Map();
    let airportSignature = '';

    // ----- follow view and flight HUD ------------------------------------------------------------
    function hudInfo(id) {
        const row = state.rows.find(r => r.flightId === id);
        const detail = state.detail && state.detail.flight.flightId === id ? state.detail : null;
        const source = detail ? detail.flight : row; // detail is reloaded on route changes
        const destination = source ? source.destination : undefined;
        const airport = destination ? airportByRef(destination) : null;
        return {
            callsign: source ? source.callsign : undefined,
            status: row ? row.status : source ? source.status : undefined,
            origin: source ? source.origin : undefined,
            destination,
            routeKm: detail ? FlightHud.pathKm(detail.route) : undefined,
            notice: airport && airport.status === 'Closed' ? `Destination ${airport.code} is closed.` : ''
        };
    }

    const follow = new FollowControls({
        button: $('view-follow'),
        hud: new FlightHud($('flight-hud')),
        globe: () => view.globe,
        visible: () => view.mode === '3d' && workspace === 'map',
        selectedId: () => state.selectedId,
        flight: id => renderer.flights.get(id),
        info: hudInfo
    });

    function rememberView(mode) {
        try { localStorage.setItem(VIEW_KEY, mode); } catch { /* storage unavailable */ }
    }

    function setViewStatus(text) {
        $('view-status').textContent = text || '';
    }

    function showMode(mode) {
        const three = mode === '3d' && view.globe !== null;
        view.mode = three ? '3d' : '2d';
        $('map').style.display = three ? 'none' : 'block';
        $('globe-wrap').hidden = !three;
        $('view-2d').classList.toggle('active', !three);
        $('view-3d').classList.toggle('active', three);
        $('view-reset').hidden = !three;
        if (!three && view.globe) view.globe.exitFollow(true);
        syncActivity();
    }

    function syncActivity() {
        const onMap = workspace === 'map';
        const three = view.mode === '3d';
        renderer.setActive(onMap && !three);
        if (view.globe) view.globe.setActive(onMap && three);
        follow.refresh();
    }

    function setWorkspace(name) {
        workspace = name;
        const onMap = name === 'map';
        $('stage').hidden = !onMap;
        $('dock').hidden = !onMap;
        $('schedule').hidden = onMap;
        $('ws-map').classList.toggle('active', onMap);
        $('ws-schedule').classList.toggle('active', !onMap);
        syncActivity();
        if (onMap && view.mode === '2d') renderer.resize();
        renderAll();
    }

    function showUnread() {
        const badge = $('alerts-badge');
        badge.hidden = unread === 0;
        badge.textContent = unread;
    }

    function setPane(name) {
        activePane = name;
        for (const button of $('side-tabs').children) button.classList.toggle('active', button.dataset.pane === name);
        for (const pane of document.querySelectorAll('.side .pane')) pane.hidden = pane.dataset.pane !== name;
        if (name === 'alerts') {
            unread = 0;
            showUnread();
        }
    }

    const BUNDLE_URL = '/js/vendor/three/three.module.min.js';

    async function bundleAvailable() {
        try {
            const response = await fetch(BUNDLE_URL, { method: 'HEAD', cache: 'no-store' });
            return response.ok;
        } catch {
            return false;
        }
    }

    function freshGlobeCanvas() {
        const old = $('globe');
        const fresh = old.cloneNode(false);
        old.replaceWith(fresh);
        return fresh;
    }

    function enableGlobe() {
        if (view.globe) return Promise.resolve(view.globe);
        if (!view.loading) {
            view.loading = (async () => {
                setViewStatus('Loading 3D globe');
                if (!(await bundleAvailable())) {
                    const missing = new Error('Local Three.js bundle is missing');
                    missing.reason = 'bundle';
                    throw missing;
                }
                const module = await import('/js/globe/globe-view.js');
                const globe = await module.GlobeView.create({
                    canvas: freshGlobeCanvas(),
                    labels: $('globe-labels'),
                    fpsLabel: $('fps'),
                    onSelect: selectFlight,
                    onSelectAirport: showAirport,
                    countries: renderer.countries,
                    onFollowChange: () => follow.refresh(),
                    onStatus: setViewStatus,
                    onFailure: reason => fallBackTo2D(reason)
                });
                try {
                    globe.setAirports(renderer.airports);
                    globe.setHazards([...renderer.hazards.values()]);
                    globe.setFlights([...renderer.flights.values()]);
                    globe.setRoute(renderer.route);
                    globe.setPreview(renderer.preview);
                    globe.setSelected(state.selectedId);
                    globe.setSelectedAirport(airportCode);
                    globe.setAirportOverlay(airportOverlay);
                    globe.setConflicts(conflictMarks, conflictSelected);
                } catch (error) {
                    globe.dispose();
                    throw error;
                }
                view.globe = globe;
                syncSimTime();
                return globe;
            })().finally(() => { view.loading = null; });
        }
        return view.loading;
    }

    /** Keeps the globe's sun on the server's simulation clock; the globe runs its own copy between samples. */
    async function syncSimTime() {
        if (!view.globe) return;
        try {
            const sample = await Api.get('/api/climate/sample?lat=0&lon=0');
            if (view.globe) view.globe.setSimTime(Util.date(sample.simulatedAt).getTime());
        } catch (error) {
            console.warn('Simulation time is unavailable; the globe keeps its own clock.', error);
        }
    }

    async function switchTo3D() {
        $('view-3d').disabled = true;
        try {
            await enableGlobe();
            showMode('3d');
            rememberView('3d');
        } catch (error) {
            console.error('3D globe unavailable', error);
            setViewStatus('3D unavailable, using the 2D map');
            toast(error.reason === 'bundle'
                ? '3D globe files are missing. Run npm install and npm run vendor in tools/vendor-three (see README). The 2D map stays active.'
                : '3D globe could not start (WebGL or model loading failed). The 2D map stays active.');
            showMode('2d');
            rememberView('2d');
        } finally {
            $('view-3d').disabled = false;
        }
    }

    function fallBackTo2D(reason) {
        console.warn('Falling back to the 2D map:', reason);
        if (view.globe) {
            view.globe.dispose();
            view.globe = null;
        }
        setViewStatus(`3D stopped: ${reason}`);
        showMode('2d');
        rememberView('2d');
    }

    function updateCompass() {
        if (state.selectedId == null) {
            compass.set(null);
            return;
        }
        const tick = renderer.flights.get(state.selectedId);
        compass.set(tick || null, 'No live position');
    }

    $('view-2d').addEventListener('click', () => {
        showMode('2d');
        rememberView('2d');
    });
    $('view-3d').addEventListener('click', switchTo3D);
    $('view-reset').addEventListener('click', () => { if (view.globe) view.globe.resetView(); });
    window.addEventListener('pagehide', () => {
        if (view.globe) {
            view.globe.dispose();
            view.globe = null;
        }
        follow.refresh();
    });

    $('who').textContent = `${me.fullName} (${me.role})`;
    $('logout').addEventListener('click', () => Api.logout());

    function toast(message) {
        const box = $('toast');
        box.textContent = message;
        box.classList.add('show');
        clearTimeout(toast.timer);
        toast.timer = setTimeout(() => box.classList.remove('show'), 3500);
    }

    async function guard(task) {
        try {
            return await task();
        } catch (error) {
            toast(error.message);
            return null;
        }
    }

    function feed(text, kind, flightId) {
        const item = document.createElement('li');
        item.className = kind || '';
        if (flightId) item.dataset.flight = flightId;
        item.innerHTML = `<time>${new Date().toLocaleTimeString()}</time>${esc(text)}`;
        const list = $('feed');
        list.prepend(item);
        while (list.children.length > 60) list.lastChild.remove();
        if (activePane !== 'alerts') {
            unread++;
            showUnread();
        }
    }

    const STATUS_ORDER = { Holding: 0, Airborne: 1, Scheduled: 2, Landed: 3 };

    function countdown(iso) {
        const seconds = Math.round((Util.date(iso).getTime() - Date.now()) / 1000);
        if (seconds <= 0) return null;
        const minutes = Math.floor(seconds / 60);
        return minutes > 0 ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
    }

    function displayStatus(row) {
        if (row.status === 'Scheduled' && !countdown(row.departureTime)) return 'Delayed';
        return row.status;
    }

    const FILTER_KEYS = ['all', 'Holding', 'Airborne', 'Scheduled', 'Delayed', 'Landed'];
    const HORIZON_MIN = 30;
    const HORIZON_LANES = 4;
    const schedule = { filter: 'all', airport: '', search: '' };
    const painted = { schedule: '', horizon: '', dock: '', card: '' };

    function paint(key, id, html) {
        if (painted[key] === html) return;
        painted[key] = html;
        $(id).innerHTML = html;
    }

    function airportByRef(ref) {
        return state.airports.find(a => a.code === ref || a.name === ref) || null;
    }

    function airportTag(ref) {
        const airport = airportByRef(ref);
        const closed = airport !== null && airport.status === 'Closed';
        return `${esc(ref)}${closed ? ' <span class="tag closed">closed</span>' : ''}`;
    }

    function usesAirport(row, airport) {
        return row.origin === airport.code || row.origin === airport.name
            || row.destination === airport.code || row.destination === airport.name;
    }

    function progressOf(id) {
        const tick = renderer.flights.get(id);
        return tick ? Math.round(tick.progress * 100) : null;
    }

    function renderSchedule() {
        const counts = {};
        for (const key of FILTER_KEYS) counts[key] = 0;
        for (const row of state.rows) {
            const shown = displayStatus(row);
            counts.all++;
            counts[shown] = (counts[shown] || 0) + 1;
        }
        $('ws-schedule-count').textContent = counts.Delayed || '';
        if (workspace !== 'schedule') return;

        for (const button of $('schedule-filters').children) {
            button.classList.toggle('active', button.dataset.filter === schedule.filter);
            button.querySelector('.n').textContent = counts[button.dataset.filter] || 0;
        }
        const airport = schedule.airport ? state.airports.find(a => a.code === schedule.airport) : null;
        const needle = schedule.search.trim().toLowerCase();
        const rows = state.rows
            .filter(r => (schedule.filter === 'all' || displayStatus(r) === schedule.filter)
                && (!airport || usesAirport(r, airport))
                && (!needle || r.callsign.toLowerCase().includes(needle)))
            .sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || (Util.date(a.departureTime) - Util.date(b.departureTime)));

        paint('schedule', 'schedule-list', rows.map(r => {
            const shown = displayStatus(r);
            const wait = r.status === 'Scheduled' ? countdown(r.departureTime) : null;
            const pct = progressOf(r.flightId);
            return `
            <tr data-flight="${r.flightId}" class="${r.flightId === state.selectedId ? 'selected' : ''}">
                <td><b>${esc(r.callsign)}</b></td>
                <td>${airportTag(r.origin)} &rarr; ${airportTag(r.destination)}</td>
                <td>${time(r.departureTime)}${wait ? ` <span class="muted">in ${wait}</span>` : ''}</td>
                <td><span class="badge ${esc(shown)}">${esc(shown)}</span></td>
                <td>${pct === null ? '<span class="muted">-</span>' : `<span class="bar-track"><i style="width:${pct}%"></i></span>${pct}%`}</td>
                <td>${r.isSimulated ? 'SIM' : 'PILOT'}</td>
                <td><button type="button" class="small" data-locate="${r.flightId}">Locate</button></td>
            </tr>`;
        }).join('') || '<tr><td colspan="7" class="muted">No flights match the filters.</td></tr>');
        renderHorizon();
    }

    function renderHorizon() {
        const now = Date.now();
        const marks = state.rows
            .filter(r => r.status === 'Scheduled')
            .map(r => ({ row: r, min: (Util.date(r.departureTime).getTime() - now) / 60000 }))
            .filter(m => m.min <= HORIZON_MIN)
            .sort((a, b) => a.min - b.min);
        const ticks = [0, 10, 20, 30].map(m =>
            `<span class="tick" style="left:${(m / HORIZON_MIN) * 100}%">${m === 0 ? 'now' : `+${m}m`}</span>`).join('');
        const items = marks.map((m, i) => {
            const late = m.min <= 0;
            const left = late ? 0 : Math.round((m.min / HORIZON_MIN) * 200) / 2;
            const lane = i % HORIZON_LANES;
            const drop = (HORIZON_LANES - lane) * 22 - 12;
            return `<button type="button" class="mark${late ? ' late' : ''}${m.row.flightId === state.selectedId ? ' selected' : ''}"
                data-flight="${m.row.flightId}" title="${esc(m.row.origin)} to ${esc(m.row.destination)}"
                style="left:clamp(40px, ${left}%, calc(100% - 40px));top:${lane * 22}px;--drop:${drop}px">${esc(m.row.callsign)}</button>`;
        }).join('');
        paint('horizon', 'horizon', `<div class="horizon-axis">${ticks}</div>${items}${marks.length ? '' : '<span class="muted empty">No departures in the next 30 minutes.</span>'}`);
    }

    function renderDockCard() {
        const row = state.rows.find(r => r.flightId === state.selectedId);
        $('dock-card').classList.toggle('empty', !row);
        if (!row) {
            paint('card', 'dock-card', 'Select an aircraft on the map or a flight below to see its status here.');
            return;
        }
        const tick = renderer.flights.get(row.flightId);
        const pct = progressOf(row.flightId);
        const shown = displayStatus(row);
        paint('card', 'dock-card', `
            <div>
                <span class="label">Selected</span>
                <b class="big">${esc(row.callsign)}</b>
                <span>${esc(row.origin)} &rarr; ${esc(row.destination)}</span>
            </div>
            <div class="dock-num"><b>${pct === null ? '--' : pct}</b><span>% of route</span></div>
            <div class="dock-meta">
                <span class="badge ${esc(shown)}">${esc(shown)}</span>
                <span>${tick ? `${Math.round(tick.groundSpeedKts)} kt &middot; ${Math.round(tick.altitudeFt).toLocaleString('en-US')} ft` : 'No live position'}</span>
                ${tick && tick.nonCompliant ? '<span class="tag closed">off approved route</span>' : ''}
            </div>`);
    }

    function renderDock() {
        const active = state.rows
            .filter(r => r.status === 'Holding' || r.status === 'Airborne')
            .sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || a.callsign.localeCompare(b.callsign));
        paint('dock', 'dock-strip', active.length
            ? active.map(r => `<button type="button" class="chip ${esc(r.status)}${r.flightId === state.selectedId ? ' selected' : ''}" data-flight="${r.flightId}"><b>${esc(r.callsign)}</b><span>${esc(r.origin)} &rarr; ${esc(r.destination)}</span></button>`).join('')
            : '<span class="muted">No airborne flights.</span>');
        renderDockCard();
    }

    function renderAll() {
        renderSchedule();
        renderDock();
        renderAirportCard();
    }

    function openOnMap(id) {
        selectFlight(id);
        setWorkspace('map');
    }

    async function loadFlights() {
        const rows = await guard(() => Api.get('/api/flights'));
        if (!rows) return;
        state.rows = rows;
        renderAll();
    }

    let airportCode = null;

    function airportFlights(airport) {
        const matches = value => value === airport.code || value === airport.name;
        return state.rows
            .filter(r => r.status !== 'Landed' && (matches(r.origin) || matches(r.destination)))
            .sort((a, b) => Util.date(a.departureTime) - Util.date(b.departureTime))
            .slice(0, 8);
    }

    function renderAirportCard() {
        const card = $('airport-card');
        const airport = airportCode === null ? null : state.airports.find(a => a.code === airportCode);
        card.hidden = !airport;
        if (!airport) return;
        $('airport-title').textContent = `${airport.code} ${airport.name}`;
        const status = airport.status === 'Closed' ? 'Closed' : (airport.status || 'Open');
        $('airport-meta').innerHTML = `
            <span>Status <b class="${status === 'Closed' ? 'closed' : ''}">${esc(status)}</b></span>
            <span>Alternate <b>${airport.isAlternate ? 'yes' : 'no'}</b></span>
            <span>${Number(airport.latitude).toFixed(2)}, ${Number(airport.longitude).toFixed(2)}</span>`;
        const flights = airportFlights(airport);
        $('airport-flights').innerHTML = flights.length
            ? flights.map(r => `
                <li data-flight="${r.flightId}">
                    <b>${esc(r.callsign)}</b> ${esc(r.origin)} &rarr; ${esc(r.destination)}
                    <span class="muted">${time(r.departureTime)} ${esc(displayStatus(r))}</span>
                </li>`).join('')
            : '<li class="muted">No scheduled or active flights use this airport.</li>';
    }

    function showAirport(airport) {
        airportCode = airport ? airport.code : null;
        renderer.setSelectedAirport(airportCode);
        if (view.globe) view.globe.setSelectedAirport(airportCode);
        renderAirportCard();
    }

    function clearRoutes() {
        renderer.setRoute(null);
        if (view.globe) view.globe.setRoute(null);
    }

    async function selectFlight(id) {
        if (id !== state.selectedId) clearRoutes();
        state.selectedId = id;
        renderer.setSelected(id);
        renderer.setPreview(null);
        if (view.globe) {
            view.globe.setSelected(id);
            view.globe.setPreview(null);
        }
        updateCompass();
        follow.refresh();
        await loadFlights();
        await loadDetail();
    }

    async function loadDetail() {
        if (state.selectedId == null) {
            state.detail = null;
            renderTerminal();
            return;
        }
        const requested = state.selectedId;
        const detail = await guard(() => Api.get(`/api/flights/${requested}`));
        if (!detail || requested !== state.selectedId) return;
        state.detail = detail;
        renderer.setRoute(detail.route);
        if (view.globe) view.globe.setRoute(detail.route);
        renderTerminal();
        follow.refresh();
    }

    function scheduleRefresh(flightId) {
        if (flightId !== undefined && flightId !== state.selectedId) return;
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(loadDetail, 150);
    }

    function briefingHtml(detail) {
        const b = detail.briefing;
        if (!b) return '<p class="muted">No briefing submitted.</p>';
        return `<p>Heading ${b.headingDeg}&deg; &middot; ${b.altitudeFt} ft &middot; ${b.speedKts} kts${b.notes ? ' &middot; ' + esc(b.notes) : ''}</p>`;
    }

    function passengersHtml(detail) {
        if (!detail.passengers.length) return '<p class="muted">No priority passengers.</p>';
        return detail.passengers.map(p => `
            <div class="item"><b>${esc(p.name)}</b> ${esc(p.category)} &middot; importance ${p.importanceLevel}
            ${p.consequenceNote ? `<div class="muted">${esc(p.consequenceNote)}</div>` : ''}</div>`).join('');
    }

    function alertsHtml(detail, active) {
        if (!detail.alerts.length) return '<p class="muted">No hazard alerts.</p>';
        return detail.alerts.map(a => `
            <div class="item">
                <b>${esc(a.hazard.type)}</b> severity ${a.hazard.severity} &middot; ${Math.round(a.hazard.radiusKm)} km
                <span class="badge ${a.acknowledged ? 'Resolved' : 'Open'}">${esc(a.decision)}</span>
                ${active ? `<div class="actions">
                    <button class="small" data-act="alert" data-alert="${a.alertId}" data-decision="continue">Continue</button>
                    <button class="small" data-act="alert" data-alert="${a.alertId}" data-decision="hold">Hold</button>
                    <button class="small" data-act="alert" data-alert="${a.alertId}" data-decision="reroute">Reroute</button>
                </div>` : ''}
            </div>`).join('');
    }

    function optionsHtml(eventId) {
        const result = state.options[eventId];
        if (!result) return '';
        const rows = result.options.map(o => `
            <tr>
                <td>${esc(o.code)} ${esc(o.country)}${o.isAlternate ? ' (alternate)' : ''}${o.crossBorder ? ' (cross-border)' : ''}</td>
                <td>${o.estDelayMin} min</td>
                <td>${o.estCost}</td>
                <td>${esc(o.impact)}</td>
                <td><button class="small" data-act="send" data-event="${eventId}" data-airport="${o.airportId}">Send</button></td>
            </tr>`).join('');
        const notes = result.passengers.filter(p => p.consequenceNote)
            .map(p => `<div class="muted">${esc(p.name)} (${esc(p.category)}, ${p.importanceLevel}): ${esc(p.consequenceNote)}</div>`).join('');
        return `<table class="grid"><thead><tr><th>Option</th><th>Delay</th><th>Cost</th><th>Impact</th><th></th></tr></thead><tbody>${rows}</tbody></table>${notes}`;
    }

    function eventsHtml(detail, active) {
        if (!detail.events.length) return '<p class="muted">No flight events.</p>';
        return detail.events.map(e => `
            <div class="item">
                <b>${esc(e.type)}</b> severity ${e.severity} <span class="badge ${esc(e.status)}">${esc(e.status)}</span>
                <span class="muted">${time(e.occurredAt)}</span>
                ${e.status === 'Open' ? `<div class="actions">
                    ${active && e.type !== 'PilotNonCompliance' ? `<button class="small" data-act="options" data-event="${e.eventId}">Response options</button>` : ''}
                    <button class="small" data-act="resolve" data-event="${e.eventId}">Resolve</button>
                </div>` : ''}
                ${optionsHtml(e.eventId)}
            </div>`).join('');
    }

    function proposalsHtml(detail) {
        if (!detail.proposals.length) return '<p class="muted">No route proposals.</p>';
        return detail.proposals.map(p => `
            <div class="item">
                <b>${esc(p.kind)}</b> ${esc(p.algorithm || '')} &middot; ${p.estDelayMin} min &middot; cost ${p.estCost}
                <span class="badge ${esc(p.status)}">${esc(p.status)}</span>
                <div class="actions">
                    <button class="small" data-act="preview" data-id="${p.proposalId}">Show on map</button>
                    ${p.status === 'Pending' ? `
                        <button class="small primary" data-act="approve" data-id="${p.proposalId}">Approve</button>
                        <button class="small danger" data-act="reject" data-id="${p.proposalId}">Reject</button>` : ''}
                </div>
            </div>`).join('');
    }

    function chatHtml(detail) {
        const log = detail.messages.map(m => `
            <div class="msg ${esc(m.type)}"><time>${time(m.sentAt)}</time><b>${esc(m.senderName)}</b> ${esc(m.content)}</div>`).join('');
        return `<div class="chat-log" id="chat-log">${log}</div>
            <form class="chat-form" id="chat-form" autocomplete="off">
                <input id="chat-input" placeholder="Message to pilot">
                <button type="submit">Send</button>
            </form>`;
    }

    function scheduleHtml(detail) {
        const f = detail.flight;
        const planned = `Scheduled departure ${Util.dateTime(f.departureTime)}`;
        if (f.status !== 'Scheduled') return `<p class="muted">${planned}</p>`;
        const wait = countdown(f.departureTime);
        if (wait) return `<p class="muted">${planned} &middot; departs in ${wait}</p>`;
        const reason = f.isSimulated ? '.' : ' until the pilot submits the briefing.';
        return `<div class="alert">${planned}. Departure is delayed${reason}</div>`;
    }

    function renderTerminal() {
        const box = $('terminal');
        const detail = state.detail;
        if (!detail) {
            box.innerHTML = '<h2>Flight terminal</h2><p class="muted">Select a flight on the map or in the list.</p>';
            return;
        }

        const previous = $('chat-input');
        const draft = previous ? previous.value : '';
        const hadFocus = previous !== null && document.activeElement === previous;

        const f = detail.flight;
        const active = f.status === 'Airborne' || f.status === 'Holding';
        const algorithms = ['AStar', 'BellmanFord', 'ShortestPath']
            .map(a => `<option value="${a}" ${a === state.algorithm ? 'selected' : ''}>${a}</option>`).join('');

        box.innerHTML = `
            <h2>${esc(f.callsign)} <span class="badge ${esc(f.status)}">${esc(f.status)}</span></h2>
            <p>${esc(f.origin)} &rarr; ${esc(f.destination)} &middot; ${esc(f.aircraft)} &middot;
               ${f.pilot ? esc(f.pilot) : 'Simulated pilot'} &middot; ${Math.round(f.progress * 100)}%</p>
            ${f.nonCompliant ? '<div class="alert danger">Pilot is not following the approved route.</div>' : ''}
            ${scheduleHtml(detail)}
            <div class="toolbar">
                <label for="algorithm" style="margin:0">Routing</label>
                <select id="algorithm">${algorithms}</select>
            </div>
            <h3>Briefing</h3>${briefingHtml(detail)}
            <h3>Priority passengers</h3>${passengersHtml(detail)}
            <h3>Hazard alerts</h3>${alertsHtml(detail, active)}
            <h3>Flight events</h3>${eventsHtml(detail, active)}
            <h3>Route proposals</h3>${proposalsHtml(detail)}
            <h3>Communication</h3>${chatHtml(detail)}`;

        const log = $('chat-log');
        log.scrollTop = log.scrollHeight;
        const input = $('chat-input');
        input.value = draft;
        if (hadFocus) input.focus();
    }

    $('terminal').addEventListener('change', event => {
        if (event.target.id === 'algorithm') state.algorithm = event.target.value;
    });

    $('terminal').addEventListener('click', async event => {
        const button = event.target.closest('[data-act]');
        if (!button) return;
        const flightId = state.selectedId;
        const run = async task => {
            await guard(task);
            await loadDetail();
        };

        switch (button.dataset.act) {
            case 'alert':
                await run(() => Api.post(`/api/flights/${flightId}/alerts/${button.dataset.alert}/respond`,
                    { decision: button.dataset.decision, algorithm: state.algorithm }));
                break;
            case 'options': {
                const eventId = button.dataset.event;
                const result = await guard(() => Api.get(`/api/events/${eventId}/options?algorithm=${state.algorithm}`));
                if (result) {
                    state.options[eventId] = result;
                    renderTerminal();
                }
                break;
            }
            case 'send': {
                const eventId = button.dataset.event;
                await run(async () => {
                    await Api.post(`/api/events/${eventId}/send`,
                        { airportId: Number(button.dataset.airport), algorithm: state.algorithm });
                    delete state.options[eventId];
                });
                break;
            }
            case 'resolve':
                await run(() => Api.post(`/api/events/${button.dataset.event}/resolve`));
                break;
            case 'approve':
                await run(() => Api.post(`/api/proposals/${button.dataset.id}/decide`, { approve: true }));
                break;
            case 'reject': {
                const reason = prompt('Reason for rejection');
                if (reason === null) break;
                await run(() => Api.post(`/api/proposals/${button.dataset.id}/decide`, { approve: false, reason }));
                break;
            }
            case 'preview': {
                const proposal = state.detail.proposals.find(p => p.proposalId === Number(button.dataset.id));
                renderer.setPreview(proposal ? proposal.waypoints : null);
                if (view.globe) view.globe.setPreview(proposal ? proposal.waypoints : null);
                break;
            }
        }
    });

    $('terminal').addEventListener('submit', async event => {
        if (event.target.id !== 'chat-form') return;
        event.preventDefault();
        const input = $('chat-input');
        const content = input.value.trim();
        if (!content) return;
        input.value = '';
        await guard(() => Api.post(`/api/flights/${state.selectedId}/messages`, { content, type: 'Notification' }));
    });

    // Flight selection surfaces that exist in dispatcher.html: schedule rows, horizon marks and dock chips.
    $('schedule-list').addEventListener('click', event => {
        const locate = event.target.closest('button[data-locate]');
        if (locate) {
            openOnMap(Number(locate.dataset.locate));
            return;
        }
        const row = event.target.closest('tr[data-flight]');
        if (row) selectFlight(Number(row.dataset.flight));
    });

    $('horizon').addEventListener('click', event => {
        const mark = event.target.closest('[data-flight]');
        if (mark) selectFlight(Number(mark.dataset.flight));
    });

    $('dock-strip').addEventListener('click', event => {
        const chip = event.target.closest('[data-flight]');
        if (chip) selectFlight(Number(chip.dataset.flight));
    });

    // Workspace, side-panel and schedule-filter controls (the handlers they call are defined above).
    $('ws-map').addEventListener('click', () => setWorkspace('map'));
    $('ws-schedule').addEventListener('click', () => setWorkspace('schedule'));

    $('side-tabs').addEventListener('click', event => {
        const tab = event.target.closest('[data-pane]');
        if (tab) setPane(tab.dataset.pane);
    });

    $('schedule-filters').addEventListener('click', event => {
        const button = event.target.closest('[data-filter]');
        if (!button) return;
        schedule.filter = button.dataset.filter;
        renderSchedule();
    });

    $('schedule-airport').addEventListener('change', event => {
        schedule.airport = event.target.value;
        renderSchedule();
    });

    $('schedule-search').addEventListener('input', event => {
        schedule.search = event.target.value;
        renderSchedule();
    });

    $('feed').addEventListener('click', event => {
        const item = event.target.closest('li[data-flight]');
        if (item) selectFlight(Number(item.dataset.flight));
    });

    renderer.onSelect = selectFlight;
    renderer.onSelectAirport = showAirport;

    $('airport-close').addEventListener('click', () => showAirport(null));

    $('airport-flights').addEventListener('click', event => {
        const item = event.target.closest('li[data-flight]');
        if (item) selectFlight(Number(item.dataset.flight));
    });

    $('create-form').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.target;
        const body = {
            callsign: form.callsign.value,
            aircraftId: Number(form.aircraft.value),
            originAirportId: Number(form.origin.value),
            destAirportId: Number(form.destination.value),
            pilotId: form.pilot.value ? Number(form.pilot.value) : null,
            departureTime: new Date(form.departure.value).toISOString()
        };
        const result = await guard(() => Api.post('/api/flights', body));
        if (!result) return;
        form.callsign.value = '';
        setDefaultDeparture();
        toast(`Flight ${result.callsign} created`);
        await loadAircraft();
        await loadFlights();
    });

    $('sim-event-run').addEventListener('click', async () => {
        if (state.selectedId == null) return toast('Select a flight first');
        await guard(() => Api.post('/api/simulation/event', { flightId: state.selectedId, type: $('sim-event').value }));
    });

    $('sim-hazard-run').addEventListener('click', async () => {
        const flight = renderer.flights.get(state.selectedId);
        if (!flight) return toast('Select an airborne flight first');
        const heading = (flight.heading * Math.PI) / 180;
        const latitude = flight.lat + (150 * Math.cos(heading)) / 110.574;
        const longitude = flight.lon + (150 * Math.sin(heading)) / (111.32 * Math.cos((flight.lat * Math.PI) / 180));
        await guard(() => Api.post('/api/simulation/hazard', {
            type: $('sim-hazard').value,
            latitude,
            longitude,
            radiusKm: 90,
            severity: 4,
            durationSec: 120
        }));
    });

    function fillSelect(id, items, label, empty) {
        const options = items.map(item => `<option value="${item.value}">${esc(label(item))}</option>`).join('');
        $(id).innerHTML = (empty ? `<option value="">${empty}</option>` : '') + options;
    }

    async function loadAircraft() {
        const aircraft = await guard(() => Api.get('/api/aircraft'));
        if (aircraft) fillSelect('aircraft', aircraft.map(a => ({ ...a, value: a.aircraftId })), a => `${a.registration} ${a.model}`);
    }

    async function loadReferenceData() {
        const [airports, hazards, pilots, people] = await Promise.all([
            guard(() => Api.get('/api/airports')),
            guard(() => Api.get('/api/hazards')),
            guard(() => Api.get('/api/pilots')),
            guard(() => Api.get('/api/coworkers'))
        ]);
        if (airports) {
            state.airports = airports;
            renderer.setAirports(airports);
            if (view.globe) view.globe.setAirports(airports);
            renderAirportCard();
            const items = airports.map(a => ({ ...a, value: a.airportId }));
            fillSelect('origin', items, a => `${a.code} ${a.name}`);
            fillSelect('destination', items, a => `${a.code} ${a.name}`);
            const filter = $('schedule-airport');
            const kept = filter.value;
            filter.innerHTML = '<option value="">All airports</option>'
                + airports.map(a => `<option value="${esc(a.code)}">${esc(a.code)} ${esc(a.name)}</option>`).join('');
            filter.value = kept;
        }
        if (hazards) {
            renderer.setHazards(hazards);
            if (view.globe) view.globe.setHazards(hazards);
        }
        if (pilots) fillSelect('pilot', pilots.map(p => ({ ...p, value: p.userId })), p => p.fullName, 'Simulated pilot');
        if (people) renderPeople(people);
        await loadAircraft();
    }

    function renderPeople(people) {
        $('coworkers').innerHTML = people.map(p => `<li>${esc(p.fullName)} <span class="muted">${esc(p.role)}</span></li>`).join('');
    }

    Realtime.on('connected', () => {
        $('link-state').textContent = 'Live';
        follow.setConnected(true);
        scheduleRefresh(); // the route may have changed while the link was down
        conflicts.load();  // initial snapshot, and again after every reconnect
    });

    Realtime.on('ConflictsChanged', snapshot => conflicts.apply(snapshot));

    Realtime.on('disconnected', () => {
        $('link-state').textContent = 'Reconnecting';
        follow.setConnected(false);
    });

    Realtime.on('FlightTick', list => {
        renderer.setFlights(list);
        if (view.globe) view.globe.setFlights(list);
        updateCompass();
        follow.tick();
        let active = 0;
        for (const f of list) {
            if (f.status === 'Airborne' || f.status === 'Holding') active++;
        }
        if (active !== activeShown) {
            activeShown = active;
            $('active-count').textContent = active;
        }
    });

    Realtime.on('HazardReported', hazard => {
        renderer.addHazard(hazard);
        if (view.globe) view.globe.addHazard(hazard);
        feed(`Hazard reported: ${hazard.type}, severity ${hazard.severity}`, 'warn');
    });

    Realtime.on('HazardExpired', ({ hazardId }) => {
        renderer.removeHazard(hazardId);
        if (view.globe) view.globe.removeHazard(hazardId);
    });

    Realtime.on('HazardAlert', alert => {
        feed(`${alert.callsign}: route crosses ${alert.hazard.type} (severity ${alert.hazard.severity})`, 'danger', alert.flightId);
        scheduleRefresh(alert.flightId);
    });

    Realtime.on('AlertUpdated', alert => scheduleRefresh(alert.flightId));

    Realtime.on('EventRaised', event => {
        feed(`${event.callsign}: ${event.type}, severity ${event.severity}`, 'danger', event.flightId);
        scheduleRefresh(event.flightId);
    });

    Realtime.on('EventResolved', event => scheduleRefresh(event.flightId));

    Realtime.on('ProposalUpdated', proposal => {
        if (proposal.status === 'Pending') feed(`Route proposal #${proposal.proposalId} awaits approval`, 'warn', proposal.flightId);
        scheduleRefresh(proposal.flightId);
    });

    Realtime.on('Message', message => {
        if (message.senderId !== me.userId) feed(`${message.senderName}: ${message.content}`, '', message.flightId);
        scheduleRefresh(message.flightId);
    });

    Realtime.on('BriefingSubmitted', info => {
        feed(`${info.callsign}: briefing submitted`, '', info.flightId);
        loadFlights();
        scheduleRefresh(info.flightId);
    });

    Realtime.on('FlightCreated', loadFlights);
    Realtime.on('FlightUpdated', info => {
        loadFlights();
        scheduleRefresh(info.flightId);
        scheduleConflictReload();
    });
    Realtime.on('FlightLanded', info => {
        feed(`${info.callsign} landed`, '', info.flightId);
        follow.markLanded(info.flightId);
        loadFlights();
        scheduleRefresh(info.flightId);
    });
    Realtime.on('OnlineUsers', renderPeople);

    function setDefaultDeparture() {
        const when = new Date(Date.now() + 3 * 60000);
        when.setMinutes(when.getMinutes() - when.getTimezoneOffset());
        $('departure').value = when.toISOString().slice(0, 16);
    }

    renderTerminal();
    setDefaultDeparture();
    conflicts.load();
    loadReferenceData().then(loadFlights).then(() => {
        let saved = null;
        try { saved = localStorage.getItem(VIEW_KEY); } catch { /* storage unavailable */ }
        if (saved === '3d') switchTo3D();
    });
    setInterval(loadFlights, 5000);
    setInterval(syncSimTime, 30000);
    setInterval(() => {
        conflicts.tick();
        renderSchedule();
        renderDock();
        if (state.detail && state.detail.flight.status === 'Scheduled') renderTerminal();
    }, 1000);
    Realtime.connect();
})();
