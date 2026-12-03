const Realtime = (() => {
    const SEPARATOR = '\u001e';
    const handlers = {};
    let socket = null;
    let pingTimer = null;
    let stopped = false;
    let ready = false;
    let attempts = 0;

    function on(event, handler) {
        (handlers[event] = handlers[event] || []).push(handler);
    }

    function emit(event, ...args) {
        (handlers[event] || []).forEach(handler => {
            try {
                handler(...args);
            } catch (error) {
                console.error(error);
            }
        });
    }

    function retry() {
        if (stopped) return;
        attempts += 1;
        setTimeout(connect, Math.min(1000 * attempts, 5000));
    }

    function handle(raw) {
        const message = JSON.parse(raw);
        if (!ready) {
            ready = true;
            attempts = 0;
            pingTimer = setInterval(() => {
                if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 6 }) + SEPARATOR);
            }, 10000);
            emit('connected');
            return;
        }
        if (message.type === 1) emit(message.target, ...(message.arguments || []));
        else if (message.type === 7) socket.close();
    }

    async function connect() {
        if (stopped) return;
        ready = false;
        const token = sessionStorage.getItem('token') || '';
        try {
            const negotiation = await fetch('/hubs/notifications/negotiate?negotiateVersion=1', { method: 'POST' });
            const info = await negotiation.json();
            const id = info.connectionToken || info.connectionId;
            const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
            socket = new WebSocket(`${scheme}://${location.host}/hubs/notifications?id=${encodeURIComponent(id)}&access_token=${encodeURIComponent(token)}`);
        } catch {
            retry();
            return;
        }

        socket.onopen = () => socket.send(JSON.stringify({ protocol: 'json', version: 1 }) + SEPARATOR);
        socket.onmessage = event => event.data.split(SEPARATOR).filter(Boolean).forEach(handle);
        socket.onclose = () => {
            clearInterval(pingTimer);
            emit('disconnected');
            retry();
        };
    }

    on('SessionTerminated', () => {
        stopped = true;
        Api.clear();
        alert('Your session was ended because this account signed in from another location.');
        location.href = '/index.html';
    });

    return { on, connect };
})();
