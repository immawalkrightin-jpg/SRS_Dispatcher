(function () {
    const form = document.getElementById('login-form');
    const message = document.getElementById('message');

    const existing = Api.user();
    if (existing) {
        location.href = Api.pages[existing.role];
        return;
    }

    async function signIn(path, credentials) {
        const result = await Api.post(path, credentials);
        Api.store(result);
        location.href = Api.pages[result.user.role];
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        message.textContent = '';
        const credentials = { username: form.username.value.trim(), password: form.password.value };

        try {
            await signIn('/api/auth/login', credentials);
        } catch (error) {
            if (error.status !== 409) {
                message.textContent = error.message;
                return;
            }
            if (!confirm(error.message)) {
                message.textContent = 'Sign-in cancelled.';
                return;
            }
            try {
                await signIn('/api/auth/session/takeover', credentials);
            } catch (takeoverError) {
                message.textContent = takeoverError.message;
            }
        }
    });
})();
