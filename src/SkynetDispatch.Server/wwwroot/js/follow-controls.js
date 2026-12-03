// Dispatcher-side wiring for the follow view: the Follow flight button, F / Esc keys and the
// flight HUD. Holds no flight state of its own beyond the last known labels of the HUD flight;
// everything else is read from the dispatcher's existing state through the callbacks.

class FollowControls {
    /**
     * @param {{button: HTMLButtonElement, hud: FlightHud, globe: () => object|null,
     *          visible: () => boolean, selectedId: () => number|null,
     *          flight: (id: number) => object|undefined, info: (id: number) => object}} options
     */
    constructor({ button, hud, globe, visible, selectedId, flight, info }) {
        this.button = button;
        this.hud = hud;
        this.globe = globe;
        this.visible = visible;
        this.selectedId = selectedId;
        this.flight = flight;
        this.info = info;
        this.connected = false;
        this.receivedAt = 0;
        this.shown = false;
        this.known = {};
        this.knownId = null;
        this.landed = new Set();

        button.addEventListener('click', () => {
            this.toggle();
            button.blur();
        });
        document.addEventListener('keydown', event => this.key(event));
    }

    followId() {
        const globe = this.globe();
        return globe ? globe.followId : null;
    }

    toggle() {
        const globe = this.globe();
        if (!globe) return;
        if (globe.followId != null) globe.exitFollow();
        else if (this.selectedId() != null && this.visible()) globe.follow(this.selectedId());
        this.refresh();
    }

    exit(immediate) {
        const globe = this.globe();
        if (globe) globe.exitFollow(immediate);
        this.refresh();
    }

    key(event) {
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
        if (!this.visible()) return;
        const target = event.target;
        if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
        if (event.key === 'f' || event.key === 'F') {
            event.preventDefault();
            this.toggle();
        } else if (event.key === 'Escape' && this.followId() != null) {
            event.preventDefault();
            this.exit();
        }
    }

    tick() {
        this.receivedAt = performance.now();
        this.refresh();
    }

    setConnected(connected) {
        this.connected = connected;
        this.refresh();
    }

    markLanded(id) {
        this.landed.add(id);
        this.refresh();
    }

    refresh() {
        const id = this.followId();
        const following = id != null;
        const selected = this.selectedId();
        const available = selected != null && this.flight(selected) !== undefined;

        const button = this.button;
        const hidden = !(this.visible() && (following || selected != null));
        const disabled = !following && !available;
        const label = following ? 'Exit follow' : 'Follow flight';
        if (button.hidden !== hidden) button.hidden = hidden;
        if (button.disabled !== disabled) button.disabled = disabled;
        if (button.textContent !== label) {
            button.textContent = label;
            button.setAttribute('aria-pressed', String(following));
            button.classList.toggle('active', following);
        }
        button.title = disabled ? 'The selected flight has no live position' : following ? 'Return to the globe (F or Esc)' : 'Chase the selected aircraft (F)';

        if (following !== this.shown) {
            this.shown = following;
            this.hud.show(following);
        }
        if (following) this.feed(id);
    }

    feed(id) {
        if (this.knownId !== id) {
            this.knownId = id;
            this.known = {};
        }
        // Keep the last non-empty labels: a landed flight drops out of both the tick and the list.
        for (const [key, value] of Object.entries(this.info(id))) {
            if (value !== undefined) this.known[key] = value;
        }
        const flight = this.flight(id) || null;
        const known = this.known;
        // Landed when the server said so, or when the globe is holding the aircraft at its airport.
        const globe = this.globe();
        const landed = this.landed.has(id) || Boolean(globe && globe.isLanded && globe.isLanded(id));
        this.hud.update({
            flight,
            receivedAt: this.receivedAt,
            connected: this.connected,
            callsign: known.callsign,
            status: flight ? flight.status : landed ? 'Landed' : known.status,
            origin: known.origin,
            destination: known.destination,
            routeKm: flight && flight.nonCompliant ? null : known.routeKm,
            notice: known.notice
        });
        if (flight) this.known.callsign = flight.callsign;
    }
}
