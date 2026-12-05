// Dispatcher conflict pane: the snapshot from GET /api/conflicts and ConflictsChanged, one card per
// conflict, and the hold / release actions. Cards are updated in place (the server repeats the snapshot
// while conflicts are open, and rebuilding the buttons each time would swallow clicks).
// The 2D map and the globe receive what to mark through onChange(list, selectedConflictId).

class ConflictPanel {
    static RECENT_MS = 60000;   // how long a resolved conflict stays marked on the map and globe

    /**
     * @param {{list: HTMLElement, summary: HTMLElement, badge: HTMLElement,
     *          flight: (id: number) => object|undefined, onSelectFlight: (id: number) => void,
     *          onChange: (list: object[], selectedId: number|null) => void,
     *          onFocus: (conflict: object) => void,
     *          onNotice: (text: string, kind: string, flightId: number) => void,
     *          toast: (text: string) => void}} options
     */
    constructor(options) {
        Object.assign(this, options);
        this.at = 0;                // server time of the newest snapshot applied
        this.skew = 0;              // local clock minus server clock
        this.items = [];
        this.cards = new Map();
        this.known = null;          // key -> { state, held } of the previous snapshot
        this.selectedKey = null;
        this.busy = false;
        this.published = '';
        this.list.addEventListener('click', event => this.click(event));
    }

    static key(c) {
        return `${c.id}:${c.flightA}:${c.flightB}`;
    }

    static callsign(c, flightId) {
        return flightId === c.flightA ? c.callsignA : c.callsignB;
    }

    async load() {
        try {
            this.apply(await Api.get('/api/conflicts'));
        } catch (error) {
            this.toast(`Conflicts unavailable: ${error.message}`);
        }
    }

    /** Applies a snapshot; one older than what is already shown (a slow GET behind a push) is ignored. */
    apply(snapshot) {
        const at = Util.date(snapshot.at).getTime();
        if (at < this.at) return;
        this.at = at;
        this.skew = Date.now() - at;
        const resolved = [...snapshot.resolved].sort((a, b) => Util.date(b.resolvedAt) - Util.date(a.resolvedAt));
        this.items = [...[...snapshot.active].sort((a, b) => a.id - b.id), ...resolved];
        const t = snapshot.thresholds;
        this.summary.textContent = `Separation minima ${t.horizontalKm} km / ${t.verticalFt} ft. Look-ahead ${Math.round(t.lookaheadSec / 60)} simulated min. `
            + (t.autoHold ? 'Automatic holds are on.' : 'Automatic holds are off.');
        this.announce();
        this.render();
    }

    announce() {
        const next = new Map();
        for (const c of this.items) {
            const key = ConflictPanel.key(c);
            next.set(key, { state: c.state, held: c.holdInForce ? c.heldFlightId : null, conflict: c });
        }
        if (this.known) {
            for (const [key, now] of next) {
                const before = this.known.get(key);
                const c = now.conflict;
                const pair = `${c.callsignA} / ${c.callsignB}`;
                if (!before) {
                    if (c.state !== 'Resolved') this.onNotice(`Conflict ${c.state.toLowerCase()}: ${pair}`, c.state === 'Active' ? 'danger' : 'warn', c.flightA);
                } else if (before.state !== c.state) {
                    this.onNotice(`Conflict ${c.state.toLowerCase()}: ${pair}`, c.state === 'Active' ? 'danger' : c.state === 'Predicted' ? 'warn' : '', c.flightA);
                }
                const heldBefore = before ? before.held : null;
                if (now.held !== null && now.held !== heldBefore) {
                    this.onNotice(`${ConflictPanel.callsign(c, now.held)} is holding for conflict ${pair}`, 'warn', now.held);
                } else if (now.held === null && heldBefore !== null) {
                    this.onNotice(`${ConflictPanel.callsign(c, heldBefore)} conflict hold ended`, '', heldBefore);
                }
            }
        }
        this.known = next;
    }

    selectedId() {
        const found = this.items.find(c => ConflictPanel.key(c) === this.selectedKey);
        return found ? found.id : null;
    }

    /** Conflicts to mark: open ones, resolved ones still holding a flight, recently resolved and the selected one. */
    marked() {
        const now = Date.now() - this.skew;
        return this.items.filter(c => c.state !== 'Resolved' || c.holdInForce
            || ConflictPanel.key(c) === this.selectedKey
            || now - Util.date(c.resolvedAt).getTime() < ConflictPanel.RECENT_MS);
    }

    publish() {
        const list = this.marked();
        const selected = this.selectedId();
        const signature = JSON.stringify([selected, list]);
        if (signature === this.published) return;
        this.published = signature;
        this.onChange(list, selected);
    }

    /** Called once a second: button states follow the flights, and old resolved marks drop off. */
    tick() {
        this.render();
    }

    createCard() {
        const card = document.createElement('li');
        card.className = 'conflict';
        card.innerHTML = `
            <div class="conflict-head">
                <span class="badge" data-part="state"></span>
                <button type="button" class="small" data-do="flightA"></button>
                <button type="button" class="small" data-do="flightB"></button>
                <span class="tag" data-part="held" hidden></span>
            </div>
            <div data-part="facts"></div>
            <div class="muted" data-part="advice"></div>
            <div class="actions">
                <button type="button" class="small" data-do="show">Show on map</button>
                <button type="button" class="small" data-do="holdA"></button>
                <button type="button" class="small" data-do="holdB"></button>
                <button type="button" class="small primary" data-do="release"></button>
            </div>`;
        return card;
    }

    updateCard(card, c) {
        const part = name => card.querySelector(`[data-part="${name}"]`);
        const action = name => card.querySelector(`[data-do="${name}"]`);
        const text = (element, value) => { if (element.textContent !== value) element.textContent = value; };
        const open = c.state !== 'Resolved';
        const key = ConflictPanel.key(c);
        card.dataset.key = key;
        card.classList.toggle('selected', key === this.selectedKey);
        card.classList.toggle('resolved', !open);

        const state = part('state');
        text(state, c.state);
        state.className = `badge ${c.state}`;
        text(action('flightA'), c.callsignA);
        text(action('flightB'), c.callsignB);

        const held = part('held');
        held.hidden = !c.holdInForce;
        if (c.holdInForce) text(held, `${ConflictPanel.callsign(c, c.heldFlightId)} holding`);

        const when = c.state === 'Predicted' ? `Loss of separation in ${(c.timeToLossSec / 60).toFixed(1)} simulated min. `
            : c.state === 'Active' ? 'Separation is lost now. ' : '';
        text(part('facts'), `${when}Closest ${c.minHorizontalKm} km / ${c.minVerticalFt} ft at ${c.location.lat.toFixed(2)}, ${c.location.lon.toFixed(2)}.`);
        text(part('advice'), open ? c.recommendation : `${c.resolution || ''} ${Util.time(c.resolvedAt)}`);

        for (const [name, flightId] of [['holdA', c.flightA], ['holdB', c.flightB]]) {
            const button = action(name);
            button.hidden = !open || c.holdInForce;
            const tick = this.flight(flightId);
            button.disabled = this.busy || !tick || tick.status !== 'Airborne';
            text(button, `Hold ${ConflictPanel.callsign(c, flightId)}`);
        }
        const release = action('release');
        release.hidden = !c.holdInForce;
        release.disabled = this.busy;
        if (c.holdInForce) text(release, `Release ${ConflictPanel.callsign(c, c.heldFlightId)}`);
    }

    render() {
        const keys = new Set(this.items.map(c => ConflictPanel.key(c)));
        for (const [key, card] of this.cards) {
            if (keys.has(key)) continue;
            card.remove();
            this.cards.delete(key);
        }
        const empty = this.list.querySelector('.empty');
        if (empty) empty.remove();
        this.items.forEach((c, index) => {
            const key = ConflictPanel.key(c);
            let card = this.cards.get(key);
            if (!card) this.cards.set(key, card = this.createCard());
            this.updateCard(card, c);
            if (this.list.children[index] !== card) this.list.insertBefore(card, this.list.children[index] || null);
        });
        if (!this.items.length) this.list.innerHTML = '<li class="muted empty">No predicted, active or resolved conflicts.</li>';

        const attention = this.items.filter(c => c.state !== 'Resolved' || c.holdInForce).length;
        this.badge.hidden = attention === 0;
        this.badge.textContent = attention;
        this.publish();
    }

    async click(event) {
        const button = event.target.closest('[data-do]');
        if (!button) return;
        const card = button.closest('[data-key]');
        const c = this.items.find(item => ConflictPanel.key(item) === card.dataset.key);
        if (!c) return;
        switch (button.dataset.do) {
            case 'flightA':
                this.onSelectFlight(c.flightA);
                break;
            case 'flightB':
                this.onSelectFlight(c.flightB);
                break;
            case 'show': {
                const key = ConflictPanel.key(c);
                this.selectedKey = this.selectedKey === key ? null : key;
                this.render();
                if (this.selectedKey) this.onFocus(c);
                break;
            }
            case 'holdA':
                await this.act(`/api/conflicts/${c.id}/hold/${c.flightA}`, `${c.callsignA} held. Its approved route is unchanged.`);
                break;
            case 'holdB':
                await this.act(`/api/conflicts/${c.id}/hold/${c.flightB}`, `${c.callsignB} held. Its approved route is unchanged.`);
                break;
            case 'release':
                await this.act(`/api/conflicts/release/${c.heldFlightId}`, `${ConflictPanel.callsign(c, c.heldFlightId)} released on its approved route.`);
                break;
        }
    }

    async act(url, done) {
        if (this.busy) return;
        this.busy = true;
        this.render();
        try {
            await Api.post(url);
            this.toast(done);
        } catch (error) {
            this.toast(error.message);
        }
        await this.load();
        this.busy = false;
        this.render();
    }
}
