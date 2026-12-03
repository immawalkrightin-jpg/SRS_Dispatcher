const Util = {
    esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    },

    date(iso) {
        if (!iso) return null;
        return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : iso + 'Z');
    },

    time(iso) {
        const date = Util.date(iso);
        return date ? date.toLocaleTimeString() : '';
    },

    dateTime(iso) {
        const date = Util.date(iso);
        return date ? date.toLocaleString() : '';
    }
};

const Api = (() => {
    const AUTH_PATHS = ['/api/auth/login', '/api/auth/session/takeover'];
    const PAGES = { Admin: 'admin.html', Dispatcher: 'dispatcher.html', Pilot: 'pilot.html', Manager: 'manager.html' };

    const token = () => sessionStorage.getItem('token') || '';
    const user = () => JSON.parse(sessionStorage.getItem('user') || 'null');

    function store(result) {
        sessionStorage.setItem('token', result.token);
        sessionStorage.setItem('user', JSON.stringify(result.user));
    }

    function clear() {
        sessionStorage.removeItem('token');
        sessionStorage.removeItem('user');
    }

    async function request(method, url, body) {
        const response = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json', 'X-Session': token() },
            body: body === undefined ? undefined : JSON.stringify(body)
        });

        const text = await response.text();
        let data = null;
        if (text) {
            try {
                data = JSON.parse(text);
            } catch {
                data = { error: text };
            }
        }

        if (response.status === 401 && !AUTH_PATHS.includes(url)) {
            clear();
            location.href = '/index.html';
        }

        if (!response.ok) {
            const error = new Error((data && data.error) || response.statusText);
            error.status = response.status;
            error.data = data;
            throw error;
        }
        return data;
    }

    function requireRole(...roles) {
        const current = user();
        if (!current || (roles.length && !roles.includes(current.role))) {
            location.href = '/index.html';
            throw new Error('Not authorised');
        }
        return current;
    }

    async function logout() {
        try {
            await request('POST', '/api/auth/logout', {});
        } catch {
        }
        clear();
        location.href = '/index.html';
    }

    return {
        get: url => request('GET', url),
        post: (url, body) => request('POST', url, body === undefined ? {} : body),
        put: (url, body) => request('PUT', url, body),
        del: url => request('DELETE', url),
        user,
        store,
        clear,
        requireRole,
        logout,
        pages: PAGES
    };
})();
