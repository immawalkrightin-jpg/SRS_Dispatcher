// Compass rose for the selected flight. North is up and bearings run clockwise.
//
// It shows the three directions FlightTick keeps separate, with the same colours the 3D globe
// uses for the arrows at the aircraft:
//   planned direction (blue)  - plannedHeading: route direction at the aircraft, drawn as a rail
//   nose heading (green)      - heading: where the aircraft is pointing
//   ground track (orange)     - track: where it is actually moving over the ground
// The arcs between them show the deviation. Nothing here interprets the cause of a deviation.
class CompassRose {
    static COLORS = { planned: '#4aa8ff', heading: '#3fd0a0', track: '#ff8a3d' };

    static PLANE = new Path2D(
        'M0 -12C1.3 -12 1.7 -9 1.7 -6L1.7 -2L11.5 4.5L11.5 6.8L1.7 3.2L1.5 8L4.8 10.2L4.8 11.8L0.9 10.6L0 12' +
        'L-0.9 10.6L-4.8 11.8L-4.8 10.2L-1.5 8L-1.7 3.2L-11.5 6.8L-11.5 4.5L-1.7 -2L-1.7 -6C-1.7 -9 -1.3 -12 0 -12Z');

    /** Smallest signed difference a - b in degrees (-180..180). */
    static diff(a, b) {
        return ((a - b + 540) % 360) - 180;
    }

    static norm(deg) {
        return ((deg % 360) + 360) % 360;
    }

    static pad(deg) {
        return String(Math.round(CompassRose.norm(deg)) % 360).padStart(3, '0') + '\u00b0';
    }

    /** "6 deg right of route" / "on route" for a signed difference. */
    static side(delta, rightWord, leftWord, zeroWord) {
        const abs = Math.abs(delta);
        if (abs < 0.5) return zeroWord;
        return `${abs.toFixed(abs < 10 ? 1 : 0)}\u00b0 ${delta > 0 ? rightWord : leftWord}`;
    }

    /**
     * @param {HTMLCanvasElement} canvas  square canvas; its CSS size sets the dial size
     * @param {HTMLElement} readout       container filled with the numeric readout
     */
    constructor(canvas, readout) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.flight = null;
        this.emptyText = 'Select an aircraft';
        this.pending = false;
        this.size = 0;
        this.rows = {};
        this.buildReadout(readout);
        this.resize();
        window.addEventListener('resize', () => this.resize());
    }

    buildReadout(readout) {
        const spec = [
            ['planned', 'Planned route'],
            ['heading', 'Nose heading'],
            ['track', 'Ground track'],
            ['cross', 'Cross-track'],
            ['motion', 'Speed / altitude']
        ];
        readout.textContent = '';
        for (const [key, label] of spec) {
            const row = document.createElement('div');
            row.className = `compass-row ${key}`;
            const name = document.createElement('span');
            name.className = 'compass-label';
            name.textContent = label;
            const value = document.createElement('b');
            const note = document.createElement('span');
            note.className = 'compass-note';
            row.append(name, value, note);
            readout.append(row);
            this.rows[key] = { value, note };
        }
    }

    resize() {
        const rect = this.canvas.getBoundingClientRect();
        if (!rect.width) return; // hidden (panel collapsed); resize again when it opens
        const css = Math.max(160, Math.round(rect.width));
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        this.size = css;
        this.ratio = ratio;
        this.canvas.width = Math.round(css * ratio);
        this.canvas.height = Math.round(css * ratio);
        this.schedule();
    }

    /**
     * Pass the selected flight's latest FlightTick item, or null when nothing is selected.
     * `emptyText` replaces the placeholder shown when there is no flight data.
     */
    set(flight, emptyText) {
        this.flight = flight || null;
        this.emptyText = emptyText || 'Select an aircraft';
        this.schedule();
    }

    schedule() {
        if (this.pending) return;
        this.pending = true;
        requestAnimationFrame(() => {
            this.pending = false;
            this.draw();
            this.updateReadout();
        });
    }

    updateReadout() {
        const f = this.flight;
        const r = this.rows;
        if (!f) {
            for (const row of Object.values(r)) {
                row.value.textContent = '--';
                row.note.textContent = '';
            }
            return;
        }
        const headingVsPlan = CompassRose.diff(f.heading, f.plannedHeading);
        const trackVsHeading = CompassRose.diff(f.track, f.heading);
        const trackVsPlan = CompassRose.diff(f.track, f.plannedHeading);
        r.planned.value.textContent = CompassRose.pad(f.plannedHeading);
        r.planned.note.textContent = 'route direction here';
        r.heading.value.textContent = CompassRose.pad(f.heading);
        r.heading.note.textContent = CompassRose.side(headingVsPlan, 'right of route', 'left of route', 'on route direction');
        r.track.value.textContent = CompassRose.pad(f.track);
        r.track.note.textContent = `${CompassRose.side(trackVsHeading, 'right of nose', 'left of nose', 'same as nose')}; ` +
            CompassRose.side(trackVsPlan, 'right of route', 'left of route', 'on route');
        r.cross.value.textContent = `${Math.abs(f.crossTrackKm).toFixed(1)} km`;
        r.cross.note.textContent = f.nonCompliant ? 'not following approved route' : 'from planned route';
        r.motion.value.textContent = `${Math.round(f.groundSpeedKts)} kt`;
        r.motion.note.textContent = `${Math.round(f.altitudeFt).toLocaleString('en-US')} ft`;
    }

    // ----- drawing --------------------------------------------------------------------

    static angle(bearing) {
        return (bearing * Math.PI) / 180 - Math.PI / 2; // canvas angle for a compass bearing
    }

    draw() {
        if (!this.size) return;
        const ctx = this.ctx;
        const s = this.size;
        ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        ctx.clearRect(0, 0, s, s);
        const cx = s / 2;
        const cy = s / 2;
        const ro = s / 2 - 5;

        ctx.fillStyle = 'rgba(8, 14, 20, 0.92)';
        ctx.beginPath();
        ctx.arc(cx, cy, ro + 3, 0, Math.PI * 2);
        ctx.fill();

        this.drawDial(ctx, cx, cy, ro);
        if (!this.flight) {
            ctx.fillStyle = '#7d8fa1';
            ctx.font = '12px "Segoe UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(this.emptyText, cx, cy + 4);
            ctx.textAlign = 'start';
            return;
        }

        const f = this.flight;
        const inner = ro - 46;
        this.drawDeviation(ctx, cx, cy, inner - 12, f.plannedHeading, f.heading, CompassRose.COLORS.heading);
        this.drawDeviation(ctx, cx, cy, inner - 20, f.heading, f.track, CompassRose.COLORS.track);
        this.drawRail(ctx, cx, cy, inner, f.plannedHeading);
        this.drawNeedle(ctx, cx, cy, inner + 8, f.track, CompassRose.COLORS.track, 2.2);
        this.drawAircraft(ctx, cx, cy, f.heading, s / 240);
    }

    drawDial(ctx, cx, cy, ro) {
        ctx.strokeStyle = '#3d556b';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(cx, cy, ro, 0, Math.PI * 2);
        ctx.stroke();

        for (let deg = 0; deg < 360; deg += 5) {
            const length = deg % 90 === 0 ? 13 : deg % 30 === 0 ? 10 : deg % 10 === 0 ? 7 : 4;
            const a = CompassRose.angle(deg);
            ctx.strokeStyle = deg % 90 === 0 ? '#b4c6d8' : '#4a6479';
            ctx.lineWidth = deg % 90 === 0 ? 1.6 : 1;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(a) * ro, cy + Math.sin(a) * ro);
            ctx.lineTo(cx + Math.cos(a) * (ro - length), cy + Math.sin(a) * (ro - length));
            ctx.stroke();
        }

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '9px "Segoe UI", sans-serif';
        ctx.fillStyle = '#6d8296';
        for (let deg = 30; deg < 360; deg += 30) {
            if (deg % 90 === 0) continue;
            const a = CompassRose.angle(deg);
            ctx.fillText(String(deg).padStart(3, '0'), cx + Math.cos(a) * (ro - 22), cy + Math.sin(a) * (ro - 22));
        }
        const cardinals = [['N', 0], ['E', 90], ['S', 180], ['W', 270]];
        ctx.font = 'bold 14px "Segoe UI", sans-serif';
        ctx.fillStyle = '#dbe7f3';
        for (const [label, deg] of cardinals) {
            const a = CompassRose.angle(deg);
            ctx.fillText(label, cx + Math.cos(a) * (ro - 26), cy + Math.sin(a) * (ro - 26));
        }
        ctx.font = '10px "Segoe UI", sans-serif';
        ctx.fillStyle = '#8aa0b4';
        for (const [label, deg] of [['NE', 45], ['SE', 135], ['SW', 225], ['NW', 315]]) {
            const a = CompassRose.angle(deg);
            ctx.fillText(label, cx + Math.cos(a) * (ro - 40), cy + Math.sin(a) * (ro - 40));
        }
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
    }

    /** Planned direction as a pair of rails through the centre with chevrons pointing along it. */
    drawRail(ctx, cx, cy, length, bearing) {
        const a = CompassRose.angle(bearing);
        const ux = Math.cos(a);
        const uy = Math.sin(a);
        const px = -uy;
        const py = ux;
        const gap = 6;
        ctx.strokeStyle = CompassRose.COLORS.planned;
        ctx.lineWidth = 1.6;
        for (const side of [-1, 1]) {
            ctx.beginPath();
            ctx.moveTo(cx - ux * length + px * gap * side, cy - uy * length + py * gap * side);
            ctx.lineTo(cx + ux * length + px * gap * side, cy + uy * length + py * gap * side);
            ctx.stroke();
        }
        ctx.fillStyle = '#bfe0ff';
        for (const d of [-0.55, -0.1, 0.35, 0.8]) {
            const x = cx + ux * length * d;
            const y = cy + uy * length * d;
            ctx.beginPath();
            ctx.moveTo(x + ux * 6, y + uy * 6);
            ctx.lineTo(x - ux * 3 + px * 5, y - uy * 3 + py * 5);
            ctx.lineTo(x - ux * 3 - px * 5, y - uy * 3 - py * 5);
            ctx.closePath();
            ctx.fill();
        }
        // Arrow head at the rim so the planned direction is readable against the scale.
        ctx.fillStyle = CompassRose.COLORS.planned;
        const tip = length + 10;
        ctx.beginPath();
        ctx.moveTo(cx + ux * (tip + 8), cy + uy * (tip + 8));
        ctx.lineTo(cx + ux * tip + px * 5, cy + uy * tip + py * 5);
        ctx.lineTo(cx + ux * tip - px * 5, cy + uy * tip - py * 5);
        ctx.closePath();
        ctx.fill();
    }

    drawNeedle(ctx, cx, cy, length, bearing, color, width) {
        const a = CompassRose.angle(bearing);
        const ux = Math.cos(a);
        const uy = Math.sin(a);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + ux * length, cy + uy * length);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx + ux * (length + 7), cy + uy * (length + 7));
        ctx.lineTo(cx + ux * (length - 3) - uy * 4.5, cy + uy * (length - 3) + ux * 4.5);
        ctx.lineTo(cx + ux * (length - 3) + uy * 4.5, cy + uy * (length - 3) - ux * 4.5);
        ctx.closePath();
        ctx.fill();
    }

    drawAircraft(ctx, cx, cy, heading, scale) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((heading * Math.PI) / 180);
        ctx.scale(2.1 * scale, 2.1 * scale);
        ctx.shadowColor = CompassRose.COLORS.heading;
        ctx.shadowBlur = 6;
        ctx.fillStyle = CompassRose.COLORS.heading;
        ctx.fill(CompassRose.PLANE);
        ctx.shadowBlur = 0;
        ctx.lineWidth = 0.6;
        ctx.strokeStyle = 'rgba(5, 8, 12, 0.85)';
        ctx.stroke(CompassRose.PLANE);
        ctx.restore();
    }

    /** Arc along the shorter way from bearing `from` to bearing `to`. */
    drawDeviation(ctx, cx, cy, radius, from, to, color) {
        const delta = CompassRose.diff(to, from);
        if (Math.abs(delta) < 0.3) return;
        const start = CompassRose.angle(from);
        const end = CompassRose.angle(from + delta);
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, start, end, delta < 0);
        ctx.stroke();
        ctx.globalAlpha = 1;
    }
}
