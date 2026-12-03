// Flight HUD for the dispatcher globe's follow (chase) view.
//
// Every value comes from the selected aircraft's FlightTick item. The simulation models
// position, nose heading, planned heading, ground track, ground speed, altitude, cross-track
// distance, progress and status, so those are what the HUD shows. There is no pitch ladder,
// bank angle, airspeed, vertical-speed number, fuel or thrust because none of those exist in
// the tick. The only derived value is the climb / level / descend trend, taken from the sign
// of recent altitude changes (the simulation time scale is not known to the page, so no rate
// is shown).
//
// Sign convention: crossTrackKm > 0 means the aircraft is RIGHT of the planned route
// (FlightRuntime.Project calls it "crossRight").
//
// Data freshness is explicit. The HUD dims and says STALE when the last FlightTick is older
// than STALE_MS, LINK LOST when the SignalR socket is down, and NO LIVE POSITION when the
// selected flight is missing from the tick.
//
// Usage (see follow-controls.js):
//   const hud = new FlightHud(document.getElementById('flight-hud'));
//   hud.show(true);
//   hud.update({ flight, receivedAt, connected, callsign, status, origin, destination, routeKm });

class FlightHud {
    static COLORS = {
        planned: '#4aa8ff',
        heading: '#3fd0a0',
        track: '#ff8a3d',
        warn: '#f0b429',
        bad: '#ef5b5b',
        ink: '#dbe7f3',
        dim: '#8aa0b4',
        panel: 'rgba(8, 14, 20, 0.72)'
    };

    static STALE_MS = 2000;            // ticks arrive every 50 ms by default
    static HEADING_SPAN = 60;          // degrees across the heading tape
    static SPEED_SPAN = 80;            // knots across the speed tape
    static ALTITUDE_SPAN = 4000;       // feet across the altitude tape
    static TREND_WINDOW_MS = 2500;
    static TREND_MIN_MS = 600;
    static TREND_DEADBAND_FT = 5;
    static CROSS_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500];

    // ----- pure helpers (unit-testable without a DOM) --------------------------------

    static norm(deg) {
        return ((deg % 360) + 360) % 360;
    }

    /** Smallest signed difference a - b in degrees (-180..180). */
    static diff(a, b) {
        return ((((a - b + 540) % 360) + 360) % 360) - 180;
    }

    /** Great-circle length in km of ordered {lat, lon} waypoints, or null with fewer than two. */
    static pathKm(points) {
        if (!points || points.length < 2) return null;
        const rad = Math.PI / 180;
        let km = 0;
        for (let i = 1; i < points.length; i++) {
            const a = points[i - 1];
            const b = points[i];
            const dLat = (b.lat - a.lat) * rad;
            const dLon = (b.lon - a.lon) * rad;
            const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
            km += 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
        }
        return km;
    }

    /** Smallest cross-track half-range (km) that keeps |km| on the scale with some headroom. */
    static crossScale(km) {
        const need = Math.abs(km) * 1.15;
        const steps = FlightHud.CROSS_STEPS;
        return steps.find(step => step >= need) || steps[steps.length - 1];
    }

    /** 'climbing' | 'level' | 'descending', or null while there is not enough history. */
    static trend(samples) {
        if (samples.length < 2) return null;
        const first = samples[0];
        const last = samples[samples.length - 1];
        if (last.t - first.t < FlightHud.TREND_MIN_MS) return null;
        const delta = last.alt - first.alt;
        if (delta > FlightHud.TREND_DEADBAND_FT) return 'climbing';
        if (delta < -FlightHud.TREND_DEADBAND_FT) return 'descending';
        return 'level';
    }

    static linkState(connected, hasData, ageMs) {
        if (!connected) return { key: 'lost', text: 'LINK LOST' };
        if (!hasData) return { key: 'none', text: 'NO LIVE POSITION' };
        if (ageMs > FlightHud.STALE_MS) return { key: 'stale', text: `STALE ${Math.min(99, Math.round(ageMs / 1000))}s` };
        return { key: 'live', text: 'LIVE' };
    }

    // ----- construction ---------------------------------------------------------------

    /** @param {HTMLElement} root  absolutely positioned container; the HUD fills it */
    constructor(root) {
        this.root = root;
        this.visible = false;
        this.data = null;
        this.samples = [];
        this.sampleId = null;
        this.lastSampleAt = 0;
        this.timer = 0;
        this.pending = false;
        this.width = 0;
        this.height = 0;
        this.ratio = 1;

        const make = (tag, className, text) => {
            const element = document.createElement(tag);
            element.className = className;
            if (text) element.textContent = text;
            return element;
        };
        this.canvas = document.createElement('canvas');
        this.ctx = this.canvas.getContext('2d');
        this.el = {
            callsign: make('b', 'hud-callsign'),
            route: make('span', 'hud-route'),
            status: make('span', 'hud-status badge'),
            note: make('div', 'hud-note'),
            link: make('div', 'hud-link none'),
            hint: make('div', 'hud-hint', 'Scroll to zoom \u00b7 drag to orbit \u00b7 F or Esc to leave follow view')
        };
        this.el.note.hidden = true;
        const identity = make('div', 'hud-id');
        identity.append(this.el.callsign, this.el.route, this.el.status);
        root.setAttribute('aria-hidden', 'true');
        root.append(this.canvas, identity, this.el.note, this.el.link, this.el.hint);

        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(root);
    }

    // ----- public API -----------------------------------------------------------------

    show(on) {
        this.visible = on;
        this.root.classList.toggle('on', on);
        this.root.setAttribute('aria-hidden', String(!on));
        clearInterval(this.timer);
        this.timer = 0;
        if (on) {
            this.resize();
            // Re-evaluates data age even when no new tick arrives, which is exactly when it matters.
            this.timer = setInterval(() => this.schedule(), 500);
            this.schedule();
        }
    }

    /**
     * @param {{flight: object|null, receivedAt: number, connected: boolean, callsign?: string,
     *          status?: string, origin?: string, destination?: string, routeKm?: number|null,
     *          notice?: string}} data
     *   flight is the selected aircraft's latest FlightTick item; receivedAt is performance.now()
     *   when that tick arrived.
     */
    update(data) {
        this.data = data;
        const flight = data.flight;
        if (!flight || this.sampleId !== flight.id) {
            this.samples = [];
            this.sampleId = flight ? flight.id : null;
            this.lastSampleAt = 0;
        }
        if (flight && data.receivedAt !== this.lastSampleAt) {
            this.lastSampleAt = data.receivedAt;
            this.samples.push({ t: data.receivedAt, alt: flight.altitudeFt });
            while (this.samples.length > 2 && data.receivedAt - this.samples[0].t > FlightHud.TREND_WINDOW_MS) this.samples.shift();
        }
        if (this.visible) this.schedule();
    }

    dispose() {
        clearInterval(this.timer);
        this.resizeObserver.disconnect();
        this.root.replaceChildren();
    }

    // ----- scheduling -----------------------------------------------------------------

    resize() {
        const rect = this.root.getBoundingClientRect();
        if (!rect.width || !rect.height) return; // hidden workspace; resize again when it shows
        this.width = Math.round(rect.width);
        this.height = Math.round(rect.height);
        this.ratio = Math.min(window.devicePixelRatio || 1, 2);
        this.canvas.width = Math.round(this.width * this.ratio);
        this.canvas.height = Math.round(this.height * this.ratio);
        this.schedule();
    }

    schedule() {
        if (this.pending) return;
        this.pending = true;
        requestAnimationFrame(() => {
            this.pending = false;
            if (!this.visible) return;
            this.updateText();
            this.draw();
        });
    }

    updateText() {
        const d = this.data;
        const f = d ? d.flight : null;
        const e = this.el;
        e.callsign.textContent = (f && f.callsign) || (d && d.callsign) || '--';
        e.route.textContent = d && d.origin ? `${d.origin} \u2192 ${d.destination}` : '';
        const status = (f && f.status) || (d && d.status) || '';
        e.status.textContent = status;
        e.status.className = `hud-status badge ${status}`;

        const hasData = !!f && d.receivedAt > 0;
        const link = FlightHud.linkState(!!(d && d.connected), hasData, hasData ? performance.now() - d.receivedAt : 0);
        e.link.textContent = link.text;
        e.link.className = `hud-link ${link.key}`;

        const notes = [];
        if (status === 'Holding') notes.push('HOLDING: the simulation is not advancing this aircraft. Speed and heading are the last computed values.');
        if (f && f.nonCompliant) notes.push('Aircraft is off the approved route.');
        if (d && !f) notes.push(status === 'Landed' ? 'Flight has landed. Exit follow view to return to the globe.' : 'No live position for this flight.');
        if (d && d.notice) notes.push(d.notice);
        e.note.textContent = notes.join(' ');
        e.note.hidden = notes.length === 0;
    }

    // ----- drawing --------------------------------------------------------------------

    draw() {
        const ctx = this.ctx;
        const W = this.width;
        const H = this.height;
        if (!W || !H) return;
        ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        ctx.clearRect(0, 0, W, H);
        const d = this.data;
        const f = d ? d.flight : null;
        if (!f || !(d.receivedAt > 0)) return;

        const C = FlightHud.COLORS;
        const live = FlightHud.linkState(d.connected, true, performance.now() - d.receivedAt).key === 'live';
        ctx.globalAlpha = live ? 1 : 0.38; // frozen values must not read as current ones

        const tapeW = 62;
        const cx = W / 2;
        const centerWidth = Math.max(180, Math.min(460, W - 2 * (tapeW + 16)));
        this.drawHeadingTape(ctx, f, cx, 30, centerWidth);

        const tapeH = Math.max(120, Math.min(250, H - 290));
        const midY = H / 2;
        this.drawVerticalTape(ctx, {
            x: 0, cy: midY, w: tapeW, h: tapeH, side: 'left', value: f.groundSpeedKts,
            span: FlightHud.SPEED_SPAN, minor: 10, major: 20, color: C.heading,
            title: 'GS kt', label: v => String(v), boxText: String(Math.round(f.groundSpeedKts))
        });
        this.drawVerticalTape(ctx, {
            x: W - tapeW, cy: midY, w: tapeW, h: tapeH, side: 'right', value: f.altitudeFt,
            span: FlightHud.ALTITUDE_SPAN, minor: 200, major: 1000, color: C.heading,
            title: 'ALT ft', label: v => v.toLocaleString('en-US'), boxText: Math.round(f.altitudeFt).toLocaleString('en-US')
        });
        this.drawTrend(ctx, W - tapeW / 2, midY + tapeH / 2 + 14);

        this.drawProgress(ctx, f, d, cx, H - 86);
        this.drawCrossTrack(ctx, f, cx, H - 46);
        ctx.globalAlpha = 1;
    }

    drawHeadingTape(ctx, f, cx, y, width) {
        const C = FlightHud.COLORS;
        const span = FlightHud.HEADING_SPAN;
        const h = 30;
        const px = width / span;
        const left = cx - width / 2;
        const center = f.heading;

        ctx.save();
        ctx.fillStyle = C.panel;
        ctx.fillRect(left, y, width, h);
        ctx.beginPath();
        ctx.rect(left, y, width, h);
        ctx.clip();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 1;
        const cardinals = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
        const start = Math.floor((center - span / 2) / 5) * 5;
        for (let d = start; d <= center + span / 2 + 5; d += 5) {
            const x = cx + (d - center) * px;
            const n = FlightHud.norm(d);
            const major = n % 10 === 0;
            ctx.strokeStyle = major ? '#b4c6d8' : '#5b7388';
            ctx.beginPath();
            ctx.moveTo(x, y + h);
            ctx.lineTo(x, y + h - (major ? 10 : 5));
            ctx.stroke();
            if (major) {
                const cardinal = cardinals[n];
                ctx.font = cardinal ? 'bold 13px "Segoe UI", sans-serif' : '11px "Segoe UI", sans-serif';
                ctx.fillStyle = cardinal ? '#ffffff' : '#9fb3c6';
                ctx.fillText(cardinal || String(n).padStart(3, '0'), x, y + 11);
            }
        }
        ctx.restore();

        // Bugs under the tape: hollow blue = planned route direction, filled orange = ground track.
        // A bug outside the window sticks to the edge so its direction is still readable.
        const limit = span / 2 - 1.5;
        const bug = (bearing, color, filled) => {
            const delta = FlightHud.diff(bearing, center);
            const clamped = Math.max(-limit, Math.min(limit, delta));
            const x = cx + clamped * px;
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(x, y + h + 1);
            ctx.lineTo(x - 5, y + h + 9);
            ctx.lineTo(x + 5, y + h + 9);
            ctx.closePath();
            if (filled) ctx.fill();
            else ctx.stroke();
        };
        bug(f.plannedHeading, C.planned, false);
        bug(f.track, C.track, true);

        // Nose heading readout and caret.
        ctx.fillStyle = 'rgba(5, 8, 12, 0.92)';
        ctx.strokeStyle = C.heading;
        ctx.lineWidth = 1.4;
        ctx.fillRect(cx - 40, y - 26, 80, 20);
        ctx.strokeRect(cx - 40, y - 26, 80, 20);
        ctx.fillStyle = C.heading;
        ctx.beginPath();
        ctx.moveTo(cx - 5, y - 6);
        ctx.lineTo(cx + 5, y - 6);
        ctx.lineTo(cx, y);
        ctx.closePath();
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold 13px "Segoe UI", sans-serif';
        ctx.fillText(`HDG ${String(Math.round(FlightHud.norm(center)) % 360).padStart(3, '0')}\u00b0`, cx, y - 16);

        // Legend with the numbers for the two bugs.
        ctx.font = '11px "Segoe UI", sans-serif';
        const pad = value => `${String(Math.round(FlightHud.norm(value)) % 360).padStart(3, '0')}\u00b0`;
        ctx.textAlign = 'right';
        ctx.fillStyle = C.planned;
        ctx.fillText(`ROUTE ${pad(f.plannedHeading)}`, cx - 8, y + h + 24);
        ctx.textAlign = 'left';
        ctx.fillStyle = C.track;
        ctx.fillText(`TRACK ${pad(f.track)}`, cx + 8, y + h + 24);
    }

    drawVerticalTape(ctx, o) {
        const C = FlightHud.COLORS;
        const px = o.h / o.span;
        const top = o.cy - o.h / 2;
        const inner = o.side === 'left' ? o.x + o.w : o.x; // edge facing the screen centre
        const dir = o.side === 'left' ? -1 : 1;

        ctx.save();
        ctx.fillStyle = C.panel;
        ctx.fillRect(o.x, top, o.w, o.h);
        ctx.beginPath();
        ctx.rect(o.x, top, o.w, o.h);
        ctx.clip();
        ctx.textBaseline = 'middle';
        ctx.textAlign = o.side === 'left' ? 'right' : 'left';
        ctx.font = '11px "Segoe UI", sans-serif';
        ctx.lineWidth = 1;
        const first = Math.ceil(Math.max(0, o.value - o.span / 2) / o.minor) * o.minor;
        for (let v = first; v <= o.value + o.span / 2; v += o.minor) {
            const y = o.cy - (v - o.value) * px;
            const major = v % o.major === 0;
            ctx.strokeStyle = major ? '#b4c6d8' : '#5b7388';
            ctx.beginPath();
            ctx.moveTo(inner, y);
            ctx.lineTo(inner + dir * (major ? 11 : 6), y);
            ctx.stroke();
            if (major) {
                ctx.fillStyle = '#9fb3c6';
                ctx.fillText(o.label(v), inner + dir * 15, y);
            }
        }
        ctx.restore();

        const boxH = 22;
        ctx.fillStyle = 'rgba(5, 8, 12, 0.92)';
        ctx.strokeStyle = o.color;
        ctx.lineWidth = 1.4;
        ctx.fillRect(o.x, o.cy - boxH / 2, o.w, boxH);
        ctx.strokeRect(o.x, o.cy - boxH / 2, o.w, boxH);
        ctx.fillStyle = o.color;
        ctx.beginPath();
        ctx.moveTo(inner, o.cy - 5);
        ctx.lineTo(inner - dir * 7, o.cy);
        ctx.lineTo(inner, o.cy + 5);
        ctx.closePath();
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold 13px "Segoe UI", sans-serif';
        ctx.fillText(o.boxText, o.x + o.w / 2, o.cy + 1);
        ctx.font = '11px "Segoe UI", sans-serif';
        ctx.fillStyle = C.dim;
        ctx.fillText(o.title, o.x + o.w / 2, top - 9);
    }

    drawTrend(ctx, x, y) {
        const trend = FlightHud.trend(this.samples);
        const C = FlightHud.COLORS;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '11px "Segoe UI", sans-serif';
        ctx.fillStyle = trend === 'level' || trend === null ? C.dim : C.warn;
        const text = trend === 'climbing' ? '\u25b2 climbing' : trend === 'descending' ? '\u25bc descending' : trend === 'level' ? '\u25ac level' : '--';
        ctx.fillText(text, x, y);
    }

    drawProgress(ctx, f, d, cx, y) {
        const C = FlightHud.COLORS;
        const width = Math.max(160, Math.min(300, this.width * 0.5));
        const left = cx - width / 2;
        const progress = Math.max(0, Math.min(1, f.progress));
        ctx.font = '11px "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = C.dim;
        ctx.textAlign = 'left';
        ctx.fillText(`ROUTE ${Math.round(progress * 100)}%`, left, y - 9);
        if (typeof d.routeKm === 'number') {
            ctx.textAlign = 'right';
            ctx.fillText(`${Math.round((1 - progress) * d.routeKm).toLocaleString('en-US')} km to go`, left + width, y - 9);
        }
        ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.fillRect(left, y, width, 4);
        ctx.fillStyle = C.heading;
        ctx.fillRect(left, y, width * progress, 4);
    }

    drawCrossTrack(ctx, f, cx, y) {
        const C = FlightHud.COLORS;
        const width = Math.max(180, Math.min(320, this.width * 0.55));
        const half = width / 2;
        const scale = FlightHud.crossScale(f.crossTrackKm);
        const color = f.nonCompliant ? C.bad : C.heading;

        ctx.strokeStyle = '#5b7388';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx - half, y);
        ctx.lineTo(cx + half, y);
        for (const t of [-1, -0.5, 0, 0.5, 1]) {
            const x = cx + t * half;
            ctx.moveTo(x, y - (t === 0 ? 6 : 3));
            ctx.lineTo(x, y + (t === 0 ? 6 : 3));
        }
        ctx.stroke();

        ctx.font = '10px "Segoe UI", sans-serif';
        ctx.fillStyle = C.dim;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillText(`L ${scale} km`, cx - half, y + 14);
        ctx.textAlign = 'right';
        ctx.fillText(`${scale} km R`, cx + half, y + 14);

        const x = cx + Math.max(-1, Math.min(1, f.crossTrackKm / scale)) * half;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, y - 2);
        ctx.lineTo(x - 5, y - 11);
        ctx.lineTo(x + 5, y - 11);
        ctx.closePath();
        ctx.fill();

        const abs = Math.abs(f.crossTrackKm);
        const side = abs < 0.05 ? '' : f.crossTrackKm > 0 ? ' right' : ' left';
        ctx.textAlign = 'center';
        ctx.font = 'bold 12px "Segoe UI", sans-serif';
        ctx.fillText(`XTK ${abs.toFixed(1)} km${side}${f.nonCompliant ? ' \u00b7 OFF ROUTE' : ''}`, cx, y - 22);
    }
}
