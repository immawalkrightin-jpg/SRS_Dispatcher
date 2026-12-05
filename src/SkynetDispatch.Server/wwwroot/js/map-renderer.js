class MapRenderer {
    static PLANE = new Path2D(
        'M0 -12C1.3 -12 1.7 -9 1.7 -6L1.7 -2L11.5 4.5L11.5 6.8L1.7 3.2L1.5 8L4.8 10.2L4.8 11.8L0.9 10.6L0 12' +
        'L-0.9 10.6L-4.8 11.8L-4.8 10.2L-1.5 8L-1.7 3.2L-11.5 6.8L-11.5 4.5L-1.7 -2L-1.7 -6C-1.7 -9 -1.3 -12 0 -12Z');

    static ENGINES = new Path2D('M4.3 1.2h2.2v3.4h-2.2zM-6.5 1.2h2.2v3.4h-2.2z');

    static COLORS = { Airborne: '#3fd0a0', Holding: '#f0b429', Scheduled: '#7d8fa1' };

    static CONFLICT_COLORS = { Active: '#ff4d6d', Predicted: '#ffd23f', Resolved: '#6fbf9b' };

    // Restrained pulse for conflicts that still need attention. Once per period the ring and cross dip to
    // (1 - dip) of their normal opacity and recover, and a thin halo spreads up to `halo` px beyond the ring and
    // fades out. Predicted is slower and weaker than Active. Resolved conflicts stay still.
    static CONFLICT_PULSE = {
        Active: { period: 1400, dip: 0.4, halo: 8, haloAlpha: 0.4 },
        Predicted: { period: 2400, dip: 0.25, halo: 6, haloAlpha: 0.3 }
    };

    static decode(encoded, precision) {
        const points = [];
        let index = 0;
        let lat = 0;
        let lon = 0;
        while (index < encoded.length) {
            const pair = [0, 0];
            for (let k = 0; k < 2; k++) {
                let shift = 0;
                let result = 0;
                let byte;
                do {
                    byte = encoded.charCodeAt(index++) - 63;
                    result |= (byte & 0x1f) << shift;
                    shift += 5;
                } while (byte >= 0x20);
                pair[k] = result & 1 ? ~(result >> 1) : result >> 1;
            }
            lat += pair[0];
            lon += pair[1];
            points.push([lon / precision, lat / precision]);
        }
        return points;
    }

    constructor(canvas, fpsLabel) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.fpsLabel = fpsLabel;
        this.bounds = { latMin: 15, latMax: 58, lonMin: -14, lonMax: 66 };
        this.airports = [];
        this.hazards = new Map();
        this.flights = new Map();
        this.trails = new Map();
        this.route = null;
        this.preview = null;
        this.selectedId = null;
        this.hoverId = null;
        this.onSelect = null;
        this.onSelectAirport = null;
        this.selectedAirportCode = null;
        this.airportOverlay = new Map();
        this.conflicts = [];
        this.selectedConflictId = null;
        this.motionQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
        this.base = document.createElement('canvas');
        this.countries = typeof WorldData === 'undefined'
            ? []
            : WorldData.countries.map(c => ({
                name: c.name,
                label: c.label,
                rings: c.rings.map(r => MapRenderer.decode(r, WorldData.precision))
            }));
        this.frames = 0;
        this.lastFpsTime = performance.now();
        this.active = true;
        this.looping = true;

        this.resize();
        window.addEventListener('resize', () => this.resize());
        canvas.addEventListener('click', event => this.pick(event));
        canvas.addEventListener('mousemove', event => this.hover(event));
        requestAnimationFrame(time => this.draw(time));
    }

    resize() {
        const rect = this.canvas.getBoundingClientRect();
        this.canvas.width = Math.max(300, Math.floor(rect.width));
        this.canvas.height = Math.max(300, Math.floor(rect.height));
        const b = this.bounds;
        this.kx = Math.cos(((b.latMin + b.latMax) / 2) * Math.PI / 180);
        const width = (b.lonMax - b.lonMin) * this.kx;
        const height = b.latMax - b.latMin;
        this.scale = Math.min(this.canvas.width / width, this.canvas.height / height);
        this.offsetX = (this.canvas.width - width * this.scale) / 2;
        this.offsetY = (this.canvas.height - height * this.scale) / 2;
        this.buildBase();
    }

    project(lat, lon) {
        const b = this.bounds;
        return {
            x: this.offsetX + (lon - b.lonMin) * this.kx * this.scale,
            y: this.offsetY + (b.latMax - lat) * this.scale
        };
    }

    kmToPixels(km) {
        return (km / 110.574) * this.scale;
    }

    buildBase() {
        this.base.width = this.canvas.width;
        this.base.height = this.canvas.height;
        const ctx = this.base.getContext('2d');
        const w = this.canvas.width;
        const h = this.canvas.height;

        const ocean = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.2, w / 2, h / 2, Math.max(w, h) * 0.75);
        ocean.addColorStop(0, '#0b1a28');
        ocean.addColorStop(1, '#050a10');
        ctx.fillStyle = ocean;
        ctx.fillRect(0, 0, w, h);

        this.drawGraticule(ctx);

        const land = new Path2D();
        for (const country of this.countries) {
            for (const ring of country.rings) {
                ring.forEach(([lon, lat], index) => {
                    const p = this.project(lat, lon);
                    if (index === 0) land.moveTo(p.x, p.y);
                    else land.lineTo(p.x, p.y);
                });
                land.closePath();
            }
        }

        ctx.save();
        ctx.shadowColor = '#2f6f9a';
        ctx.shadowBlur = 10;
        ctx.fillStyle = '#16232f';
        ctx.fill(land, 'evenodd');
        ctx.restore();

        ctx.fillStyle = '#17252f';
        ctx.fill(land, 'evenodd');
        ctx.strokeStyle = '#3d556b';
        ctx.lineWidth = 0.8;
        ctx.lineJoin = 'round';
        ctx.stroke(land);

        this.drawCountryLabels(ctx);
    }

    drawGraticule(ctx) {
        const b = this.bounds;
        ctx.strokeStyle = '#0f1c28';
        ctx.fillStyle = '#2c4458';
        ctx.lineWidth = 1;
        ctx.font = '10px sans-serif';
        for (let lat = Math.ceil(b.latMin / 10) * 10; lat <= b.latMax; lat += 10) {
            const a = this.project(lat, b.lonMin);
            const z = this.project(lat, b.lonMax);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(z.x, z.y);
            ctx.stroke();
            ctx.fillText(`${lat}\u00b0N`, a.x + 4, a.y - 3);
        }
        for (let lon = Math.ceil(b.lonMin / 10) * 10; lon <= b.lonMax; lon += 10) {
            const a = this.project(b.latMax, lon);
            const z = this.project(b.latMin, lon);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(z.x, z.y);
            ctx.stroke();
            ctx.fillText(`${lon}\u00b0E`, a.x + 3, a.y + 11);
        }
    }

    drawCountryLabels(ctx) {
        const b = this.bounds;
        ctx.fillStyle = '#4a6479';
        ctx.font = '600 10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const country of this.countries) {
            if (!country.label) continue;
            const [lon, lat] = country.label;
            if (lat < b.latMin || lat > b.latMax || lon < b.lonMin || lon > b.lonMax) continue;
            const p = this.project(lat, lon);
            ctx.fillText(country.name.toUpperCase(), p.x, p.y);
        }
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
    }

    setAirports(airports) {
        this.airports = airports;
    }

    setHazards(hazards) {
        this.hazards = new Map(hazards.map(h => [h.hazardId, h]));
    }

    addHazard(hazard) {
        this.hazards.set(hazard.hazardId, hazard);
    }

    removeHazard(hazardId) {
        this.hazards.delete(hazardId);
    }

    setFlights(list) {
        const seen = new Set();
        for (const flight of list) {
            seen.add(flight.id);
            this.flights.set(flight.id, flight);
            const trail = this.trails.get(flight.id) || [];
            const last = trail[trail.length - 1];
            if (!last || Math.abs(last.lat - flight.lat) + Math.abs(last.lon - flight.lon) > 0.05) {
                trail.push({ lat: flight.lat, lon: flight.lon });
                if (trail.length > 40) trail.shift();
            }
            this.trails.set(flight.id, trail);
        }
        for (const id of [...this.flights.keys()]) {
            if (!seen.has(id)) {
                this.flights.delete(id);
                this.trails.delete(id);
            }
        }
    }

    setSelected(id) {
        this.selectedId = id;
        if (id == null) this.route = null;
    }

    setRoute(points) {
        this.route = points;
    }

    setPreview(points) {
        this.preview = points;
    }

    nearestFlight(event) {
        const rect = this.canvas.getBoundingClientRect();
        const x = (event.clientX - rect.left) * (this.canvas.width / rect.width);
        const y = (event.clientY - rect.top) * (this.canvas.height / rect.height);
        let best = null;
        let bestDistance = 16;
        for (const flight of this.flights.values()) {
            const p = this.project(flight.lat, flight.lon);
            const distance = Math.hypot(p.x - x, p.y - y);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = flight.id;
            }
        }
        return best;
    }

    hover(event) {
        this.hoverId = this.nearestFlight(event);
        this.canvas.style.cursor = this.hoverId === null ? 'crosshair' : 'pointer';
    }

    pick(event) {
        const id = this.nearestFlight(event);
        if (id !== null) {
            if (this.onSelect) this.onSelect(id);
            return;
        }
        const airport = this.nearestAirport(event);
        if (airport && this.onSelectAirport) this.onSelectAirport(airport);
    }

    setSelectedAirport(code) {
        this.selectedAirportCode = code;
    }

    setAirportOverlay(overlay) {
        this.airportOverlay = overlay;
    }

    nearestAirport(event) {
        const rect = this.canvas.getBoundingClientRect();
        const x = (event.clientX - rect.left) * (this.canvas.width / rect.width);
        const y = (event.clientY - rect.top) * (this.canvas.height / rect.height);
        let best = null;
        let bestDistance = 12;
        for (const airport of this.airports) {
            const p = this.project(airport.latitude, airport.longitude);
            const distance = Math.hypot(p.x - x, p.y - y);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = airport;
            }
        }
        return best;
    }

    drawHazards(ctx) {
        const colors = { Tornado: '#ef5b5b', AirPocket: '#b28cff', BirdMigration: '#f0b429', Storm: '#4aa8ff' };
        const letters = { Tornado: 'T', AirPocket: 'A', BirdMigration: 'B', Storm: 'S' };
        for (const hazard of this.hazards.values()) {
            const p = this.project(hazard.lat, hazard.lon);
            const radius = this.kmToPixels(hazard.radiusKm);
            const color = colors[hazard.type] || '#ffffff';
            ctx.beginPath();
            ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
            ctx.fillStyle = color + '24';
            ctx.fill();
            ctx.strokeStyle = color;
            ctx.lineWidth = 1;
            ctx.setLineDash([5, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.fillStyle = '#05080c';
            ctx.font = 'bold 11px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(letters[hazard.type] || '?', p.x, p.y + 0.5);
            ctx.font = '10px sans-serif';
            ctx.fillStyle = color;
            ctx.fillText(`S${hazard.severity}`, p.x, p.y + 20);
            ctx.textAlign = 'start';
            ctx.textBaseline = 'alphabetic';
        }
    }

    drawAirports(ctx) {
        ctx.font = '11px sans-serif';
        for (const airport of this.airports) {
            const p = this.project(airport.latitude, airport.longitude);
            const color = airport.status === 'Closed' ? '#ef5b5b' : airport.isAlternate ? '#f0b429' : '#3fd0a0';
            ctx.beginPath();
            ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = '#05080c';
            ctx.lineWidth = 1;
            ctx.stroke();
            if (airport.code === this.selectedAirportCode) {
                ctx.beginPath();
                ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
                ctx.strokeStyle = '#ffffff';
                ctx.stroke();
            }
            if (airport.status === 'Closed') {
                ctx.beginPath();
                ctx.moveTo(p.x - 5, p.y - 5);
                ctx.lineTo(p.x + 5, p.y + 5);
                ctx.moveTo(p.x + 5, p.y - 5);
                ctx.lineTo(p.x - 5, p.y + 5);
                ctx.strokeStyle = '#ef5b5b';
                ctx.lineWidth = 1.5;
                ctx.stroke();
            }
            const option = this.airportOverlay.get(airport.code);
            if (option) {
                ctx.beginPath();
                ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
                ctx.strokeStyle = '#35e0ff';
                ctx.lineWidth = 1.5;
                ctx.setLineDash([3, 3]);
                ctx.stroke();
                ctx.setLineDash([]);
            }
            ctx.fillStyle = option ? '#35e0ff' : '#b4c6d8';
            ctx.fillText(option ? `${airport.code} +${option.delay} min` : airport.code, p.x + 7, p.y + 4);
        }
    }

    drawPath(ctx, points, color, dash) {
        if (!points || points.length < 2) return;
        ctx.beginPath();
        points.forEach((point, index) => {
            const p = this.project(point.lat, point.lon);
            if (index === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
        });
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(dash);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
    }

    setConflicts(list, selectedId) {
        this.conflicts = list || [];
        this.selectedConflictId = selectedId == null ? null : selectedId;
    }

    /** The affected stretch of both flights' paths, drawn wide under the aircraft. */
    drawConflictPaths(ctx) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const conflict of this.conflicts) {
            if (conflict.state === 'Resolved') continue;
            const color = MapRenderer.CONFLICT_COLORS[conflict.state] || MapRenderer.CONFLICT_COLORS.Predicted;
            const width = conflict.id === this.selectedConflictId ? 7 : 4;
            for (const points of [conflict.pathA, conflict.pathB]) {
                if (!points || points.length < 2) continue;
                ctx.beginPath();
                points.forEach((point, index) => {
                    const p = this.project(point.lat, point.lon);
                    if (index === 0) ctx.moveTo(p.x, p.y);
                    else ctx.lineTo(p.x, p.y);
                });
                ctx.strokeStyle = color + 'aa';
                ctx.lineWidth = width;
                ctx.stroke();
            }
        }
        ctx.restore();
    }

    /**
     * Pulse of one conflict at `time` (ms, the animation frame timestamp): `wave` goes 0 to 1 to 0 once per period,
     * `phase` runs 0 to 1. Null when the state does not pulse or the user prefers reduced motion.
     */
    conflictPulse(state, time) {
        const spec = MapRenderer.CONFLICT_PULSE[state];
        if (!spec || typeof time !== 'number' || (this.motionQuery && this.motionQuery.matches)) return null;
        const phase = (time % spec.period) / spec.period;
        return { spec, phase, wave: 0.5 - 0.5 * Math.cos(phase * Math.PI * 2) };
    }

    /** Intersection marks: separation ring (with a legible minimum size) and a cross, pulsing while unresolved. */
    drawConflictMarks(ctx, time) {
        ctx.save();
        ctx.font = '600 11px "Segoe UI", sans-serif';
        for (const conflict of this.conflicts) {
            const color = MapRenderer.CONFLICT_COLORS[conflict.state] || MapRenderer.CONFLICT_COLORS.Predicted;
            const selected = conflict.id === this.selectedConflictId;
            const p = this.project(conflict.location.lat, conflict.location.lon);
            const radius = Math.max(selected ? 14 : 9, this.kmToPixels(conflict.dangerRadiusKm));
            const pulse = this.conflictPulse(conflict.state, time);
            ctx.strokeStyle = color;
            ctx.lineWidth = selected ? 2.5 : 1.5;
            if (pulse) {
                // The halo fades in and out, so it never pops when the cycle restarts.
                ctx.globalAlpha = pulse.spec.haloAlpha * Math.sin(Math.PI * pulse.phase);
                ctx.beginPath();
                ctx.arc(p.x, p.y, radius + pulse.spec.halo * pulse.phase, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.globalAlpha = pulse ? 1 - pulse.spec.dip * (1 - pulse.wave) : 1;
            ctx.setLineDash(conflict.state === 'Resolved' ? [3, 3] : []);
            ctx.beginPath();
            ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(p.x - 5, p.y - 5);
            ctx.lineTo(p.x + 5, p.y + 5);
            ctx.moveTo(p.x + 5, p.y - 5);
            ctx.lineTo(p.x - 5, p.y + 5);
            ctx.stroke();
            ctx.globalAlpha = 1; // the label stays steady
            if (selected || conflict.state === 'Active') {
                ctx.fillStyle = color;
                ctx.fillText(`${conflict.state}: ${conflict.callsignA} / ${conflict.callsignB}`, p.x + radius + 4, p.y + radius);
            }
        }
        ctx.restore();
    }

    drawAircraft(ctx, flight, color, size) {
        const p = this.project(flight.lat, flight.lon);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((flight.heading * Math.PI) / 180);
        ctx.scale(size, size);

        ctx.save();
        ctx.translate(2.5, 3);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.fill(MapRenderer.PLANE);
        ctx.restore();

        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.fillStyle = color;
        ctx.fill(MapRenderer.PLANE);
        ctx.shadowBlur = 0;

        ctx.lineWidth = flight.nonCompliant ? 1.6 : 0.7;
        ctx.strokeStyle = flight.nonCompliant ? '#ef5b5b' : 'rgba(5, 8, 12, 0.85)';
        ctx.stroke(MapRenderer.PLANE);

        ctx.fillStyle = 'rgba(5, 8, 12, 0.75)';
        ctx.fill(MapRenderer.ENGINES);
        ctx.restore();
    }

    drawFlights(ctx) {
        for (const flight of this.flights.values()) {
            const color = MapRenderer.COLORS[flight.status] || '#7d8fa1';
            const trail = this.trails.get(flight.id);
            if (trail && trail.length > 1) this.drawPath(ctx, trail, color + '55', []);
        }

        for (const flight of this.flights.values()) {
            const color = MapRenderer.COLORS[flight.status] || '#7d8fa1';
            const selected = flight.id === this.selectedId;
            this.drawAircraft(ctx, flight, color, selected ? 1.15 : 0.85);

            if (selected || flight.id === this.hoverId) {
                const p = this.project(flight.lat, flight.lon);
                if (selected) {
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, 17, 0, Math.PI * 2);
                    ctx.strokeStyle = '#ffffff';
                    ctx.lineWidth = 1;
                    ctx.stroke();
                }
                ctx.font = '600 11px "Segoe UI", sans-serif';
                const text = flight.callsign;
                const width = ctx.measureText(text).width;
                ctx.fillStyle = 'rgba(5, 8, 12, 0.85)';
                ctx.fillRect(p.x + 14, p.y - 20, width + 10, 16);
                ctx.fillStyle = '#ffffff';
                ctx.fillText(text, p.x + 19, p.y - 8);
            }
        }
    }

    /** Pause drawing while another view (the 3D globe) is shown; state keeps updating. */
    setActive(active) {
        this.active = active;
        if (active && !this.looping) {
            this.looping = true;
            this.resize();
            this.lastFpsTime = performance.now();
            this.frames = 0;
            requestAnimationFrame(time => this.draw(time));
        }
    }

    draw(time) {
        if (!this.active) {
            this.looping = false;
            return;
        }
        const ctx = this.ctx;
        ctx.drawImage(this.base, 0, 0);
        this.drawHazards(ctx);
        this.drawPath(ctx, this.route, '#4aa8ff', [6, 4]);
        this.drawPath(ctx, this.preview, '#f0b429', [2, 3]);
        this.drawConflictPaths(ctx);
        this.drawAirports(ctx);
        this.drawFlights(ctx);
        this.drawConflictMarks(ctx, time);

        this.frames += 1;
        if (time - this.lastFpsTime >= 1000) {
            if (this.fpsLabel) this.fpsLabel.textContent = `${this.frames} FPS`;
            this.frames = 0;
            this.lastFpsTime = time;
        }
        requestAnimationFrame(next => this.draw(next));
    }
}
