(() => {
    const vscode = acquireVsCodeApi();
    const LIMIT = 300;
    const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
    const $ = (id) => document.getElementById(id);
    const saved = vscode.getState() || {};
    let verbs = new Set(saved.verbs || []);
    let data = { routes: [], loading: true };
    $('search').value = saved.search || '';
    $('vendor').checked = Boolean(saved.vendor);

    const make = (tag, className, text) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    };

    for (const verb of VERBS) {
        const button = make('button', '', verb);
        const show = () => button.setAttribute('aria-pressed', String(verbs.has(verb)));
        button.addEventListener('click', () => {
            if (!verbs.delete(verb)) verbs.add(verb);
            show();
            render();
        });
        show();
        $('methods').append(button);
    }

    function visible() {
        const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
        return data.routes.filter((route) => (!route.vendor || $('vendor').checked)
            && (!verbs.size || route.methods.includes('ANY') || route.methods.some((verb) => verbs.has(verb)))
            && words.every((word) => route.text.includes(word)));
    }

    function row(route) {
        const node = make('div', 'route');
        node.tabIndex = 0;
        node.title = route.title;
        const main = make('div', 'main');
        main.append(make('span', 'verb ' + route.methods[0], route.methods.join('|')), make('span', 'uri', route.uri));
        node.append(main);
        if (route.name) node.append(make('div', 'info', route.name));
        node.append(make('div', 'info', route.action));
        const open = (target) => vscode.postMessage({ type: 'open', id: route.id, target });
        if (route.file && route.controller) {
            const file = make('button', 'file', 'Файл роутов');
            file.title = route.file;
            file.addEventListener('click', (event) => { event.stopPropagation(); open('route'); });
            file.addEventListener('keydown', (event) => event.stopPropagation());
            node.append(file);
        }
        node.addEventListener('click', () => open('controller'));
        node.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') open('controller');
            const next = event.key === 'ArrowDown' ? node.nextElementSibling : event.key === 'ArrowUp' ? node.previousElementSibling || $('search') : null;
            if (next) { event.preventDefault(); next.focus(); }
        });
        return node;
    }

    function render() {
        vscode.setState({ search: $('search').value, verbs: [...verbs], vendor: $('vendor').checked });
        const routes = visible();
        const nodes = routes.slice(0, LIMIT).map(row);
        if (routes.length > LIMIT) nodes.push(make('div', 'more', `Показаны первые ${LIMIT} из ${routes.length}. Уточните поиск.`));
        if (!routes.length && !data.loading && !data.empty) nodes.push(make('div', 'more', data.routes.length ? 'Ничего не найдено.' : 'Роутов нет.'));
        $('list').replaceChildren(...nodes);

        const status = $('status');
        status.className = data.error ? 'error' : '';
        if (data.error) {
            const link = make('a', '', 'Настроить команду');
            link.href = '#';
            link.addEventListener('click', (event) => { event.preventDefault(); vscode.postMessage({ type: 'settings' }); });
            status.replaceChildren(`artisan не запустился, роуты прочитаны из файлов. ${data.error} `, link);
        } else if (data.empty) {
            status.textContent = 'В открытой папке не найден Laravel-проект: нет файла artisan.';
        } else {
            status.textContent = data.loading ? 'Загружаю роуты…' : `Роутов: ${routes.length}`;
        }
    }

    window.addEventListener('message', ({ data: message }) => { data = message; render(); });
    $('search').addEventListener('input', render);
    $('search').addEventListener('keydown', (event) => {
        const first = $('list').querySelector('.route');
        if (first && event.key === 'ArrowDown') { event.preventDefault(); first.focus(); }
        if (first && event.key === 'Enter') first.click();
    });
    $('vendor').addEventListener('change', render);
    vscode.postMessage({ type: 'ready' });
})();
