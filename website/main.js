{
  // From each template's template.config.js in version 0.3.0.
  const TEMPLATES = [
    { id: 'nextjs', short: 'Next.js', name: 'Next.js + react-instantsearch', prefix: 'NEXT_PUBLIC_', dev: 'npm run dev', port: 3000 },
    { id: 'astro', short: 'Astro', name: 'Astro + instantsearch.js', prefix: 'PUBLIC_', dev: 'npm run dev', port: 4321 },
    { id: 'nuxt', short: 'Nuxt', name: 'Nuxt + vue-instantsearch', prefix: 'NUXT_PUBLIC_', dev: 'npm run dev', port: 3000 },
    { id: 'react', short: 'React', name: 'React + react-instantsearch', prefix: 'VITE_', dev: 'npm run dev', port: 5173 },
    { id: 'vue', short: 'Vue', name: 'Vue + vue-instantsearch', prefix: 'VITE_', dev: 'npm run dev', port: 5173 },
    { id: 'sveltekit', short: 'SvelteKit', name: 'SvelteKit + instantsearch.js', prefix: 'PUBLIC_', dev: 'npm run dev', port: 5173 },
    { id: 'angular', short: 'Angular', name: 'Angular + instantsearch.js', prefix: 'NG_APP_', dev: 'npm start', port: 4200 },
    { id: 'solid', short: 'SolidJS', name: 'SolidJS + instantsearch.js', prefix: 'VITE_', dev: 'npm run dev', port: 5173 },
    { id: 'qwik', short: 'Qwik', name: 'Qwik + instantsearch.js', prefix: 'VITE_', dev: 'npm run dev', port: 5173 },
    { id: 'vanilla', short: 'Vanilla JS', name: 'Vanilla JS + instantsearch.js', prefix: 'VITE_', dev: 'npm run dev', port: 5173 },
  ];
  const PUBLIC_VARS = ['TYPESENSE_HOST', 'TYPESENSE_PORT', 'TYPESENSE_PROTOCOL', 'TYPESENSE_COLLECTION', 'TYPESENSE_SEARCH_ONLY_API_KEY'];

  // The "hary potr" results, as the generated page shows them (docs/output.png).
  const HITS = [
    ['Philosopher’s Stone', 'J.K. Rowling, Mary GrandPré', 1997, 4.44],
    ['Prisoner of Azkaban', 'J.K. Rowling, Mary GrandPré, Rufus Beck', 1999, 4.53],
    ['Chamber of Secrets', 'J.K. Rowling, Mary GrandPré', 1998, 4.37],
    ['Goblet of Fire', 'J.K. Rowling, Mary GrandPré', 2000, 4.53],
    ['Deathly Hallows', 'J.K. Rowling, Mary GrandPré', 2007, 4.61],
  ];
  const FACETS = [['J.K. Rowling', 12], ['Mary GrandPré', 8], ['Bob McCabe', 1]];
  const NOTES = {
    queryBy: 'Fields that a query searches.',
    facets: 'Fields that get a filter list on the left.',
    ranges: 'Drag either handle or enter an exact value to narrow the results.',
    sort: 'Choose relevance or order the books by the number of ratings.',
    title: 'The field that titles each hit, with the matches highlighted.',
    image: 'The field with an image URL, or null for no image.',
    display: 'Fields shown under the title, as Label: value.',
  };

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Each cover is cut from the screenshot: 60 x 88 px at x 472, y 361 + 121n.
  function cover(el, i) {
    const s = 40 / 60;
    el.style.backgroundSize = `${1440 * s}px auto`;
    el.style.backgroundPosition = `${-472 * s}px ${-(361 + 121 * i) * s}px`;
  }
  document.querySelectorAll('.cover[data-i]').forEach((el) => cover(el, Number(el.dataset.i)));

  // ---- The demo ----

  const sp = ['◒', '◐', '◓', '◑'];
  let lines = [];
  const draw = (cursor) => {
    const run = $('#run');
    run.innerHTML = lines.join('\n') + (cursor ? '<span class="cur"></span>' : '');
    run.scrollTop = run.scrollHeight;
  };
  const span = (cls, text) => `<span class="${cls}">${esc(text)}</span>`;
  const bar = span('s', '│');

  let runId = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, still ? 0 : ms));

  function commandText(t) {
    return `npx create-typesense-app@latest -t ${t.id}`;
  }

  async function play(t) {
    const id = ++runId;
    const alive = () => id === runId;
    lines = [''];
    $('#url').textContent = `localhost:${t.port}`;
    $('#page').hidden = true;
    $('#wait').hidden = false;
    $('#wait').textContent = 'Waiting for the dev server';
    $('#q').textContent = '';
    $('#count').textContent = '';
    $('#hits').innerHTML = '';
    $('#facets').innerHTML = '';

    const typed = [['$ ', commandText(t)]];
    for (const [pre, text] of typed) {
      lines[lines.length - 1] = span('d', pre);
      for (let i = 1; i <= text.length; i++) {
        if (!alive()) return;
        lines[lines.length - 1] = span('d', pre) + esc(text.slice(0, i));
        draw(true);
        await sleep(28);
      }
      lines.push('');
    }
    lines.pop();
    await sleep(350);

    const add = async (line, ms) => { if (!alive()) return false; lines.push(line); draw(false); await sleep(ms); return alive(); };
    // A clack spinner that ends as a done line.
    const spin = async (busy, done, ms) => {
      lines.push('');
      const end = Date.now() + (still ? 0 : ms);
      let f = 0;
      while (Date.now() < end) {
        if (!alive()) return false;
        lines[lines.length - 1] = `${span('sp', sp[f++ % 4])}  ${esc(busy)}${span('d', '...')}`;
        draw(false);
        await sleep(110);
      }
      lines[lines.length - 1] = `${span('ok', '◇')}  ${done}`;
      lines.push(bar);
      draw(false);
      return alive();
    };

    if (!await add('', 60)) return;
    if (!await add(`${span('s', '┌')}  ${span('t', ' create-typesense-app ')}`, 120)) return;
    if (!await add(bar, 80)) return;
    if (!await add(`${span('ok', '◇')}  Project name`, 60)) return;
    if (!await add(`${bar}  ${span('d', 'my-search-app')}`, 60)) return;
    if (!await add(bar, 200)) return;
    if (!await add(`${span('ok', '◇')}  Typesense server?`, 60)) return;
    if (!await add(`${bar}  ${span('d', 'Spin one up locally with Docker')}`, 60)) return;
    if (!await add(bar, 200)) return;
    if (!await add(`${span('ok', '◇')}  What would you like to search?`, 100)) return;
    if (!await add(`${bar}  ${span('d', 'Use the sample books dataset')}`, 500)) return;
    if (!await add(bar, 100)) return;
    if (!await spin('Scaffolding the project', `Scaffolded ${span('b', t.name)}`, 900)) return;
    if (!await spin('Starting Typesense', 'Typesense is healthy at http://localhost:8108', 800)) return;
    if (!await spin('Setting up search', 'Indexed 9979 documents into "books"', 900)) return;
    if (!await add(`${span('ok', '◆')}  Typo tolerance works: ${span('hl', '"hary potr"')} →`, 0)) return;
    if (!await add(`${bar}  ${span('b', 'Harry Potter and the Philosopher’s Stone')}`, 0)) return;
    if (!await add(bar, 0)) return;
    if (!await add(`${span('s', '└')}  Done in my-search-app.`, 300)) return;
    if (!await add(`${span('ok', '◇')}  Starting ${span('b', t.dev)} in my-search-app.`, 700)) return;

    // The browser opens the page.
    $('#wait').hidden = true;
    $('#page').hidden = false;
    $('#facets').innerHTML = FACETS.map(([n, c]) => `<li><span>${esc(n)}</span><em>${c}</em></li>`).join('');
    await sleep(500);
    const query = 'hary potr';
    for (let i = 1; i <= query.length; i++) {
      if (!alive()) return;
      $('#q').textContent = query.slice(0, i);
      await sleep(i === 5 ? 260 : 120);
    }
    if (!alive()) return;
    $('#count').textContent = '17 results found in 1ms';
    $('#hits').innerHTML = HITS.map(([title, authors, year, rating], i) => `
      <li style="animation-delay:${i * 70}ms">
        <div class="cover" data-i="${i}"></div>
        <div><p class="t"><mark>Harry</mark> <mark>Potter</mark> and the ${esc(title)}</p>
        <p class="m">${esc(authors)} &nbsp; ${year} &nbsp; ${rating}</p></div>
      </li>`).join('');
    document.querySelectorAll('#hits .cover').forEach((el) => cover(el, Number(el.dataset.i)));
  }

  // ---- Framework choice ----

  let current = TEMPLATES[0];
  function select(t) {
    current = t;
    $('#picker').innerHTML = TEMPLATES.map((x) =>
      `<button type="button" role="radio" aria-checked="${x === t}" tabindex="${x === t ? 0 : -1}" data-id="${x.id}">${esc(x.short)}</button>`).join('');
    const hero = $('#hero-cmd');
    hero.dataset.copy = commandText(t);
    hero.querySelector('code').innerHTML = `npx create-typesense-app@latest -t <b>${esc(t.id)}</b>`;
    const agent = `npx create-typesense-app@latest my-search-app --yes -t ${t.id} \\\n  --server-url https://xyz.a1.typesense.net --collections products`;
    $('#agent-cmd').dataset.copy = agent;
    $('#agent-cmd code').textContent = agent;
    $('#env-public').innerHTML = PUBLIC_VARS.map((v) => `<li><code><b>${esc(t.prefix)}</b>${v}</code></li>`).join('');
    play(t);
  }

  $('#picker').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) select(TEMPLATES.find((x) => x.id === b.dataset.id));
  });
  $('#picker').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = TEMPLATES[(TEMPLATES.indexOf(current) + step + TEMPLATES.length) % TEMPLATES.length];
    select(next);
    $(`#picker [data-id="${next.id}"]`).focus();
  });
  $('#replay').addEventListener('click', () => play(current));

  // ---- Config diagram ----

  function focusKey(k) {
    document.querySelectorAll('#json button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === k)));
    $('#mini').classList.toggle('focus', k !== null);
    document.querySelectorAll('#mini [class*=a-]').forEach((el) => el.classList.toggle('on', k !== null && el.classList.contains(`a-${k}`)));
    $('#note').innerHTML = k ? `<b>${k}</b>: ${esc(NOTES[k])}` : 'The CLI fills this in from your schema. Your edits survive a second run.';
  }
  document.querySelectorAll('#json button').forEach((b) => {
    b.addEventListener('mouseenter', () => focusKey(b.dataset.k));
    b.addEventListener('focus', () => focusKey(b.dataset.k));
    b.addEventListener('click', () => focusKey(b.dataset.k));
  });
  focusKey('title');

  // ---- Copy buttons ----

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('.copy');
    if (!btn) return;
    const box = btn.closest('.cmd');
    const text = box.dataset.copy ?? box.querySelector('code').textContent;
    try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; } catch { btn.textContent = 'Select it'; }
    btn.classList.add('done');
    setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('done'); }, 1500);
  });

  select(TEMPLATES[0]);
}
