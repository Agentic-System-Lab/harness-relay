// Harness Relay website: copy buttons, the GitHub star count, the videos' chapter rails, the mode
// diagrams, the docs' menu and contents, and the language preference. Everything on the page works
// without this file; it only adds behaviour.

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked (private windows, site data off); the page works without it.
  }
  return null;
}

// ---------- Language: remember the visitor's choice; both pages' <head> scripts honour it ----------

for (const link of document.querySelectorAll('[data-lang]')) {
  const keepSection = () => (link.hash = location.hash);
  keepSection();
  window.addEventListener('hashchange', keepSection);
  link.addEventListener('click', () => store('harness-relay.lang', link.dataset.lang));
}

// The header's navigation disclosure also works without JavaScript.
const explore = document.querySelector('.explore');
if (explore) {
  document.addEventListener('click', (event) => {
    if (!explore.contains(event.target) || event.target.closest('a')) explore.open = false;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && explore.open) {
      explore.open = false;
      explore.querySelector('summary').focus();
    }
  });
  explore.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !explore.contains(event.relatedTarget)) explore.open = false;
  });
}

// ---------- Header border once the page scrolls ----------

const header = document.querySelector('.site-header');
if (header) {
  const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

// ---------- Use cases: show the first 6 on desktop until expanded ----------

const casesGrid = document.querySelector('[data-cases]');
const casesToggle = document.querySelector('[data-cases-toggle]');
if (casesGrid && casesToggle) {
  casesToggle.addEventListener('click', () => {
    const expanded = casesGrid.classList.toggle('is-expanded');
    casesToggle.setAttribute('aria-expanded', String(expanded));
    casesToggle.textContent = expanded ? casesToggle.dataset.less : casesToggle.dataset.more;
  });
}

// ---------- Copy buttons ----------

for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const source = document.getElementById(button.dataset.copy);
    if (!source) return;
    const text = source.innerText.replace(/^\$ /gm, '').trim();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    const label = button.getAttribute('aria-label');
    button.classList.add('is-done');
    button.setAttribute('aria-label', button.dataset.done || label);
    clearTimeout(button._timer);
    button._timer = setTimeout(() => {
      button.classList.remove('is-done');
      button.setAttribute('aria-label', label);
    }, 1800);
  });
}

// ---------- The hero's ask box: a preview of the app's chat, the team handing over the example ----------
// An example fills the box with its whole sentence and picks its scenario (the meeting notes, the three quotes,
// the weekly report); a question of the visitor's own gets a reply saying it is a preview. Send question,
// enabled once the box has words, opens a small copy of the app's chat under it: the question, the lead
// member's team design (choosing, then the team it chose with each member's role, open until the visitor
// hides it), the team's status row (Working… then Done, a member at a time), each reply with its result
// card, and the card that waits for the visitor's decision, which the reminder above the box goes back to.
// Nothing is sent: the
// page says it is a preview. The scenarios are templates in the page, in its language. With reduced motion
// everything shows at once; without JavaScript the meeting notes' preview shows as it is.

const ask = document.querySelector('[data-ask]');
const askPreview = document.querySelector('[data-ask-preview]');
if (ask && askPreview) {
  const input = ask.querySelector('[data-ask-input]');
  const send = ask.querySelector('[data-ask-send]');
  const mock = askPreview.querySelector('[data-mock-root]');
  const title = mock.querySelector('[data-mock-title]');
  const question = mock.querySelector('[data-mock-question]');
  const replies = mock.querySelector('[data-mock-replies]');
  const statusRow = mock.querySelector('[data-mock-status]');
  const reminder = mock.querySelector('[data-mock-reminder]');
  const route = mock.querySelector('[data-mock-route]');
  const examples = [...ask.querySelectorAll('[data-ask-fill]')];
  // The meeting notes' scenario is the page's own markup (shown without JavaScript): kept as a template too.
  const scenarios = {
    notes: {
      title: title.textContent,
      members: ['claude'],
      route: route.innerHTML,
      nodes: [...replies.children].map((n) => n.cloneNode(true)),
    },
  };
  for (const template of askPreview.querySelectorAll('template[data-mock]')) {
    scenarios[template.dataset.mock] = {
      title: template.dataset.title,
      members: template.dataset.members.split(','),
      route: `${template.dataset.route} · ${route.querySelector('u')?.outerHTML ?? ''}`,
      nodes: [...template.content.children].map((n) => n.cloneNode(true)),
    };
  }
  const memberRow = statusRow.firstElementChild?.cloneNode(true);
  let timers = [];
  const later = (ms, fn) => timers.push(window.setTimeout(fn, reduceMotion.matches ? 0 : ms));

  const update = () => {
    send.disabled = ask.classList.contains('is-sending') || !input.value.trim();
  };
  const settle = (card, outcome) => {
    card.classList.add('is-settled', `is-${outcome}`);
    for (const button of card.querySelectorAll('[data-decide]')) button.disabled = true;
    const said = card.querySelector('[data-decision-status]');
    if (said) said.textContent = said.dataset[outcome] ?? '';
    // Nothing waits any more: the reminder goes, the route says who answers next.
    reminder.hidden = !replies.querySelector('[data-decision]:not(.is-settled)');
    route.hidden = !reminder.hidden;
  };
  const scenarioOf = (text) => examples.find((e) => e.dataset.askFill === text.trim())?.dataset.askScenario ?? 'own';

  /**
   * Plays a scenario: the lead member choosing a team, its team design (open, as the app shows it until
   * the visitor hides it), then each member working and its reply in turn, then the decision waiting.
   */
  const play = (key, text) => {
    for (const t of timers) window.clearTimeout(t);
    timers = [];
    const s = scenarios[key] ?? scenarios.own;
    title.textContent = s.title;
    question.textContent = text;
    replies.replaceChildren();
    route.innerHTML = s.route;
    reminder.hidden = true;
    route.hidden = false;
    const design = s.nodes.find((node) => node.matches('[data-plan]'))?.cloneNode(true);
    const answers = s.nodes.filter((node) => !node.matches('[data-plan]'));
    if (design) {
      design.classList.remove('is-answered', 'is-folded');
      design.classList.add('is-planning');
      replies.append(design);
    }
    statusRow.replaceChildren(
      ...s.members.map((agent) => {
        const row = memberRow.cloneNode(true);
        const face = row.querySelector('.app-mock-face');
        const name = { claude: 'Claude', codex: 'Codex', grok: 'Grok' }[agent] ?? agent;
        row.dataset.member = agent;
        const faceImg = face.querySelector('img');
        if (faceImg) {
          faceImg.setAttribute('src', (faceImg.getAttribute('src') || '').replace(/[^/]+\.webp$/, `${agent}.webp`));
        } else {
          face.textContent = name[0];
        }
        row.querySelector('b').textContent = name;
        row.querySelector('.app-mock-state').textContent = askPreview.dataset.working;
        row.className = `app-mock-member t-${agent} is-working`;
        return row;
      }),
    );
    // The members start once the team is designed.
    statusRow.hidden = Boolean(design);
    const start = design ? 900 : 0;
    later(start, () => {
      design?.classList.remove('is-planning');
      statusRow.hidden = false;
    });
    answers.forEach((node, i) => {
      later(start + 900 + i * 900, () => {
        const reply = node.cloneNode(true);
        replies.append(reply);
        const row = statusRow.querySelector(`[data-member="${reply.dataset.by}"]`);
        if (row) {
          row.className = `app-mock-member t-${reply.dataset.by} is-done`;
          row.querySelector('.app-mock-state').textContent = askPreview.dataset.done;
        }
        if (i === answers.length - 1) {
          design?.classList.add('is-answered');
          const card = reply.querySelector('[data-decision]');
          reminder.hidden = !card;
          route.hidden = Boolean(card);
        }
      });
    });
  };

  input.addEventListener('input', update);
  for (const example of examples) {
    example.addEventListener('click', () => {
      input.value = example.dataset.askFill;
      update();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }
  // Enter sends on a computer (not while an input method is composing); Shift+Enter, and Enter on a phone, start a line.
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    if (window.matchMedia('(hover: none) and (pointer: coarse)').matches && !event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    if (!send.disabled) ask.requestSubmit(send);
  });
  ask.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || ask.classList.contains('is-sending')) return;
    ask.classList.add('is-sending');
    ask.setAttribute('aria-busy', 'true');
    update();
    window.setTimeout(
      () => {
        ask.classList.remove('is-sending');
        ask.removeAttribute('aria-busy');
        update();
        play(scenarioOf(text), text);
        askPreview.classList.remove('is-open');
        void askPreview.offsetWidth;
        askPreview.classList.add('is-open');
        askPreview.focus({ preventScroll: true });
        askPreview.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
      },
      reduceMotion.matches ? 0 : 600,
    );
  });
  // The decision card's buttons, in whichever reply holds it; the reminder goes back to the card. The team
  // design folds into one line (Hide) and opens again (View team), the focus kept on the button that stays.
  replies.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-plan-fold], [data-plan-unfold]');
    const design = toggle?.closest('[data-plan]');
    if (design) {
      const fold = toggle.matches('[data-plan-fold]');
      design.classList.toggle('is-folded', fold);
      design.querySelector(fold ? '[data-plan-unfold]' : '[data-plan-fold]').focus();
      return;
    }
    const button = event.target.closest('[data-decide]');
    const card = button?.closest('[data-decision]');
    if (button && card && !card.classList.contains('is-settled')) settle(card, button.dataset.decide);
  });
  reminder.addEventListener('click', () => {
    const card = replies.querySelector('[data-decision]:not(.is-settled)');
    if (!card) return;
    card.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    card.focus({ preventScroll: true });
  });
  // Without a send yet (the page's own markup): the meeting notes' decision waits, as the reminder says.
  route.hidden = true;
  update();
}

// ---------- The repository's star count on the GitHub buttons ----------

// Read from GitHub's API when the page loads. The API allows a visitor 60 unauthenticated requests
// an hour, so the count is kept for ten minutes (also across the two languages). When GitHub can't
// be reached the last count is shown, and without one the buttons just show no count.
const starSlots = [...document.querySelectorAll('[data-stars]')];

if (starSlots.length && 'fetch' in window) {
  const KEY = 'harness-relay.stars';
  const FRESH_MS = 10 * 60 * 1000;
  // Short like GitHub's own counts, in the page's language: 999, 1.2K, 12.3K, 123K, 1.2M on the
  // English page; 999, 1,234, 1.2萬, 12.3萬, 123萬 on the Chinese one. The decimal goes once three
  // digits come before it.
  const lang = document.documentElement.lang || 'en';
  const compact = (digits) => new Intl.NumberFormat(lang, { notation: 'compact', useGrouping: true, maximumFractionDigits: digits });
  const oneDecimal = compact(1);
  const noDecimal = compact(0);
  const format = (count) => {
    const text = oneDecimal.format(count);
    return /\d{3}\.\d/.test(text) ? noDecimal.format(count) : text;
  };

  const show = (count) => {
    for (const slot of starSlots) {
      slot.querySelector('.stars-n').textContent = format(count);
      slot.hidden = false;
    }
  };

  let saved = null;
  try {
    saved = JSON.parse(store(KEY) || 'null');
  } catch {}
  const valid = saved && Number.isInteger(saved.count) && saved.count >= 0;

  if (valid) show(saved.count);
  if (!valid || !(Date.now() - saved.at < FRESH_MS)) {
    fetch('https://api.github.com/repos/Agentic-System-Lab/harness-relay', {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((repo) => {
        const count = repo?.stargazers_count;
        if (!Number.isInteger(count) || count < 0) return;
        show(count);
        store(KEY, JSON.stringify({ count, at: Date.now() }));
      })
      .catch(() => {});
  }
}

// ---------- Each video and its chapter rail ----------
// Each use-case screen holds one recording and its chapter rail.

for (const screen of document.querySelectorAll('.screening-grid')) {
  const video = screen.querySelector('video');
  const list = screen.querySelector('.chapters');
  const chapters = list ? [...list.querySelectorAll('.chapter')] : [];
  if (video && chapters.length) followChapters(video, list, chapters);
}

function followChapters(video, list, chapters) {
  const starts = chapters.map((c) => Number(c.dataset.t));
  let current = -1;
  let pausedByUser = false;
  let pausingForView = false;

  // Beside the video the rail is as tall as the video and its chapters scroll (site.css): the one
  // playing is kept in the middle of the list. Not for a few seconds after the visitor scrolled the list
  // themselves, and a chapter they clicked is only brought fully into view. Under the video (narrow
  // screens) the list does not scroll, so nothing moves; the page itself is never scrolled.
  const HAND_SCROLL_MS = 4000;
  let handScrolledAt = -Infinity;
  let clicked = -1;
  const byHand = () => (handScrolledAt = performance.now());
  for (const type of ['wheel', 'touchmove', 'keydown']) list.addEventListener(type, byHand, { passive: true });
  // Dragging the scrollbar: the press lands on the list itself, not on a chapter.
  list.addEventListener('pointerdown', (e) => e.target === list && byHand());

  const scrollList = (top) => list.scrollTo({ top: Math.max(0, top), behavior: reduceMotion.matches ? 'auto' : 'smooth' });

  const follow = (i) => {
    if (list.scrollHeight <= list.clientHeight + 1) return;
    const c = chapters[i];
    const top = c.offsetTop;
    const bottom = top + c.offsetHeight;
    if (i === clicked) {
      clicked = -1;
      const edge = 32; // the faded edge
      if (top < list.scrollTop + edge) scrollList(top - edge);
      else if (bottom > list.scrollTop + list.clientHeight - edge) scrollList(bottom - list.clientHeight + edge);
      return;
    }
    if (performance.now() - handScrolledAt < HAND_SCROLL_MS) return;
    scrollList(top - (list.clientHeight - c.offsetHeight) / 2);
  };

  // Fade the list at an edge with more chapters past it.
  const edges = () => {
    const scrolls = list.scrollHeight > list.clientHeight + 1;
    list.classList.toggle('more-above', scrolls && list.scrollTop > 1);
    list.classList.toggle('more-below', scrolls && list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  };
  list.addEventListener('scroll', edges, { passive: true });
  if ('ResizeObserver' in window) new ResizeObserver(edges).observe(list);
  edges();

  const endOf = (i) => (i + 1 < starts.length ? starts[i + 1] : video.duration || starts[i] + 15);

  const render = () => {
    const t = video.currentTime;
    let i = 0;
    while (i + 1 < starts.length && t >= starts[i + 1]) i++;
    if (i !== current) {
      chapters[current]?.removeAttribute('aria-current');
      chapters[i].setAttribute('aria-current', 'true');
      current = i;
      follow(i);
    }
    const span = endOf(i) - starts[i];
    const p = span > 0 ? Math.min(1, Math.max(0, (t - starts[i]) / span)) : 0;
    chapters[i].style.setProperty('--p', p.toFixed(4));
  };

  // timeupdate fires ~4 times a second; follow playback per frame while it runs.
  let raf = 0;
  const tick = () => {
    render();
    raf = video.paused ? 0 : requestAnimationFrame(tick);
  };
  video.addEventListener('play', () => {
    pausedByUser = false;
    if (!raf) raf = requestAnimationFrame(tick);
  });
  video.addEventListener('pause', () => {
    if (!pausingForView) pausedByUser = true;
    pausingForView = false;
  });
  video.addEventListener('timeupdate', render);
  video.addEventListener('seeked', render);
  render();

  const load = () => {
    if (video.preload !== 'auto') {
      video.preload = 'auto';
      if (video.readyState === 0) video.load();
    }
  };

  const seek = (t) => {
    load();
    const go = () => {
      video.currentTime = t;
      render();
      video.play().catch(() => {});
    };
    if (video.readyState >= 1) go();
    else video.addEventListener('loadedmetadata', go, { once: true });
  };

  chapters.forEach((chapter, i) => {
    chapter.addEventListener('click', () => {
      pausedByUser = false;
      clicked = i;
      seek(starts[i]);
    });
  });

  // Play while the screen is in view, unless the visitor paused it or prefers less motion.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          if (!pausedByUser && !reduceMotion.matches) {
            load();
            video.play().catch(() => {});
          }
        } else if (!video.paused) {
          pausingForView = true;
          video.pause();
        }
      },
      { threshold: 0.35 },
    ).observe(video);
  }
}

// ---------- Tabbed sections and step diagrams ----------

const STEP_MS = 850;
const HOLD_MS = 2600;

function setStep(svg, step) {
  for (const el of svg.querySelectorAll('[data-step]')) {
    const from = Number(el.dataset.step);
    const until = el.dataset.until ? Number(el.dataset.until) : Infinity;
    el.classList.toggle('on', step >= from && step < until);
  }
  for (const el of svg.querySelectorAll('[data-now]')) {
    const steps = el.dataset.now.split(' ').map(Number);
    el.classList.toggle('now', steps.includes(step));
  }
}

function initTabbedDiagrams({ sectionId, tabSelector, panelSelector, svgSelector, threshold = 0.2 }) {
  const section = document.getElementById(sectionId);
  if (!section) return;
  const tabs = [...section.querySelectorAll(tabSelector)];
  const panels = [...section.querySelectorAll(panelSelector)];
  if (!tabs.length || tabs.length !== panels.length) return;

  let timer = 0;
  let active = 0;

  function playPanel(panel) {
    clearTimeout(timer);
    const svgs = [...panel.querySelectorAll(svgSelector)];
    if (!svgs.length) return;
    const last = Math.max(...svgs.map((svg) => Number(svg.dataset.steps || 0)));
    if (reduceMotion.matches) {
      for (const svg of svgs) setStep(svg, Number(svg.dataset.steps || last));
      return;
    }
    let step = 0;
    for (const svg of svgs) setStep(svg, step);
    const next = () => {
      step = step >= last ? 0 : step + 1;
      for (const svg of svgs) setStep(svg, Math.min(step, Number(svg.dataset.steps || last)));
      timer = setTimeout(next, step === last ? HOLD_MS : step === 0 ? 500 : STEP_MS);
    };
    timer = setTimeout(next, 400);
  }

  function select(index, focus) {
    active = index;
    tabs.forEach((tab, i) => {
      const on = i === index;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      panels[i].classList.toggle('is-active', on);
    });
    if (focus) tabs[index].focus();
    playPanel(panels[index]);
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(i, false));
    tab.addEventListener('keydown', (e) => {
      const keys = { ArrowRight: 1, ArrowLeft: -1, Home: 'first', End: 'last' };
      if (!(e.key in keys)) return;
      e.preventDefault();
      const k = keys[e.key];
      const to = k === 'first' ? 0 : k === 'last' ? tabs.length - 1 : (i + k + tabs.length) % tabs.length;
      select(to, true);
    });
  });

  // Only run diagrams while the section is on screen.
  select(0, false);
  clearTimeout(timer);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(
      ([entry]) => {
        active = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
        if (entry.isIntersecting) select(Math.max(0, active), false);
        else clearTimeout(timer);
      },
      { threshold },
    ).observe(section);
  } else {
    select(0, false);
  }
  reduceMotion.addEventListener?.('change', () => select(Math.max(0, active), false));
}

initTabbedDiagrams({
  sectionId: 'more',
  tabSelector: '.more-tabs [role="tab"]',
  panelSelector: '.more-panel',
  svgSelector: '.structure-svg',
  threshold: 0.08,
});

// ---------- Recommended scenario kits: switch workflows and toggle on-demand preview ----------

const kitsStage = document.querySelector('[data-kits]');
if (kitsStage) {
  const tabs = [...kitsStage.querySelectorAll('[data-kit-tab]')];
  const panels = [...kitsStage.querySelectorAll('[data-kit-panel]')];
  const updateListEdges = (list) => {
    if (!list) return;
    const scrolls = list.scrollHeight > list.clientHeight + 1;
    list.classList.toggle('more-above', scrolls && list.scrollTop > 1);
    list.classList.toggle('more-below', scrolls && list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  };
  for (const panel of panels) {
    const list = panel.querySelector('.kit-items');
    if (!list) continue;
    list.addEventListener('scroll', () => updateListEdges(list), { passive: true });
    if ('ResizeObserver' in window) new ResizeObserver(() => updateListEdges(list)).observe(list);
    updateListEdges(list);
  }
  if (tabs.length && tabs.length === panels.length) {
    const rail = kitsStage.querySelector('.kits-rail');
    const picker = document.createElement('div');
    picker.className = 'kit-picker';
    const label = document.createElement('span');
    label.className = 'kit-picker-label';
    label.id = 'kit-picker-label';
    label.textContent = rail?.getAttribute('aria-label') || '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'kit-picker-btn';
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'kit-picker-list');
    const current = document.createElement('span');
    current.className = 'kit-picker-current';
    current.id = 'kit-picker-value';
    const currentName = document.createElement('span');
    currentName.className = 'kit-picker-name';
    const currentCount = document.createElement('span');
    currentCount.className = 'kit-tab-count';
    current.append(currentName, currentCount);
    button.append(current);
    button.setAttribute('aria-labelledby', 'kit-picker-label kit-picker-value');
    const list = document.createElement('ul');
    list.id = 'kit-picker-list';
    list.className = 'kit-picker-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-labelledby', 'kit-picker-label');
    list.hidden = true;
    const options = tabs.map((tab) => {
      const option = document.createElement('li');
      option.setAttribute('role', 'option');
      option.id = `kit-option-${tab.dataset.kitTab}`;
      const name = document.createElement('span');
      name.className = 'kit-picker-name';
      name.textContent = tab.querySelector('.kit-tab-name')?.textContent ?? '';
      const count = document.createElement('span');
      count.className = 'kit-tab-count';
      count.textContent = tab.querySelector('.kit-tab-count')?.textContent ?? '';
      option.append(name, count);
      return option;
    });
    list.append(...options);
    picker.append(label, button, list);
    rail?.before(picker);

    const narrow = window.matchMedia('(max-width: 920px)');
    const placeList = () => {
      if (list.hidden) {
        list.style.maxHeight = '';
        return;
      }
      const room = Math.floor(window.innerHeight - button.getBoundingClientRect().bottom - 12);
      list.style.maxHeight = `${Math.max(120, Math.min(room, 520))}px`;
    };
    const setOpen = (open) => {
      picker.classList.toggle('is-open', open);
      button.setAttribute('aria-expanded', String(open));
      list.hidden = !open;
      if (open) {
        placeList();
        const want = Math.min(520, list.scrollHeight);
        const header = document.querySelector('.site-header')?.getBoundingClientRect().height ?? 64;
        const btnBox = button.getBoundingClientRect();
        const room = window.innerHeight - btnBox.bottom - 12;
        if (room + 4 < want) {
          const delta = Math.min(want - room, Math.max(0, btnBox.top - header - 8));
          // Instant: the page's smooth scrolling would finish after the menu height is chosen.
          if (delta > 0) window.scrollBy({ top: delta, behavior: 'instant' });
        }
      }
      placeList();
      if (!open) return;
      const selected = options.find((option) => option.getAttribute('aria-selected') === 'true');
      if (!selected) return;
      const top = selected.offsetTop;
      const bottom = top + selected.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    };
    const syncPicker = (index) => {
      currentName.textContent = options[index].querySelector('.kit-picker-name').textContent;
      currentCount.textContent = options[index].querySelector('.kit-tab-count').textContent;
      options.forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
      button.setAttribute('aria-activedescendant', options[index].id);
    };

    const selectKit = (index, focus) => {
      tabs.forEach((tab, i) => {
        const on = i === index;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
        panels[i].classList.toggle('is-active', on);
      });
      syncPicker(index);
      const activeList = panels[index].querySelector('.kit-items');
      if (activeList) {
        activeList.scrollTop = 0;
        requestAnimationFrame(() => updateListEdges(activeList));
      }
      if (focus) tabs[index].focus();
    };

    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => selectKit(i, false));
      tab.addEventListener('keydown', (e) => {
        const keys = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: 'first', End: 'last' };
        if (!(e.key in keys)) return;
        e.preventDefault();
        const k = keys[e.key];
        const to = k === 'first' ? 0 : k === 'last' ? tabs.length - 1 : (i + k + tabs.length) % tabs.length;
        selectKit(to, true);
      });
    });
    options.forEach((option, i) => {
      option.addEventListener('click', () => {
        selectKit(i, false);
        setOpen(false);
        button.focus();
      });
    });
    button.addEventListener('click', () => setOpen(list.hidden));
    button.addEventListener('keydown', (event) => {
      const selected = Math.max(
        0,
        options.findIndex((option) => option.getAttribute('aria-selected') === 'true'),
      );
      if (event.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setOpen(list.hidden);
        return;
      }
      const step =
        event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : event.key === 'Home' ? 'first' : event.key === 'End' ? 'last' : null;
      if (step === null) return;
      event.preventDefault();
      if (list.hidden) {
        setOpen(true);
        return;
      }
      const to = step === 'first' ? 0 : step === 'last' ? options.length - 1 : (selected + step + options.length) % options.length;
      selectKit(to, false);
    });
    document.addEventListener('click', (event) => {
      if (!picker.contains(event.target)) setOpen(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setOpen(false);
    });
    narrow.addEventListener('change', () => {
      if (!narrow.matches) setOpen(false);
      else placeList();
    });
    window.addEventListener('resize', placeList);
    syncPicker(
      Math.max(
        0,
        tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true'),
      ),
    );

    kitsStage.addEventListener('click', (event) => {
      const button = event.target.closest('[data-kit-apply]');
      const panel = button?.closest('[data-kit-panel]');
      if (!button || !panel) return;
      const applied = panel.classList.toggle('is-applied');
      button.setAttribute('aria-pressed', String(applied));
      const live = panel.querySelector('[data-kit-live]');
      if (live) live.textContent = applied ? (live.dataset.applied ?? '') : (live.dataset.idle ?? '');
    });
  }
}

// ---------- External bots: personal assistant selector & five-scenario showcase (#external-bots) ----------
// Mirrors the #kits stage pattern: vertical tab rail on desktop, dropdown picker at 920px and below
// so the page never scrolls sideways, and clean stacked panels without JavaScript.

const botsSection = document.getElementById('external-bots');
if (botsSection) {
  const clientSelect = botsSection.querySelector('[data-bot-client-select]');
  const botNames = [...botsSection.querySelectorAll('[data-bot-name]')];
  const hintOut = botsSection.querySelector('[data-bot-hint-out]');

  if (clientSelect instanceof HTMLSelectElement) {
    clientSelect.addEventListener('change', () => {
      const selected = clientSelect.selectedOptions[0];
      if (!selected) return;
      const label = selected.dataset.botLabel || selected.textContent.trim();
      for (const slot of botNames) slot.textContent = label;
      if (hintOut && selected.dataset.botHint) hintOut.textContent = selected.dataset.botHint;
    });
  }

  const botsStage = botsSection.querySelector('[data-bots]');
  if (botsStage) {
    const rail = botsStage.querySelector('.bots-rail');
    const tabs = [...botsStage.querySelectorAll('[data-bot-tab]')];
    const panels = [...botsStage.querySelectorAll('[data-bot-panel]')];
    if (tabs.length && tabs.length === panels.length) {
      const picker = document.createElement('div');
      picker.className = 'bot-picker';
      const label = document.createElement('span');
      label.className = 'kit-picker-label';
      label.id = 'bot-picker-label';
      label.textContent = botsStage.dataset.pickerLabel || rail?.getAttribute('aria-label') || '';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'kit-picker-btn';
      button.setAttribute('aria-haspopup', 'listbox');
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', 'bot-picker-list');
      const current = document.createElement('span');
      current.className = 'kit-picker-current';
      current.id = 'bot-picker-value';
      const currentName = document.createElement('span');
      currentName.className = 'kit-picker-name';
      const currentTag = document.createElement('span');
      currentTag.className = 'bot-tab-tag';
      current.append(currentName, currentTag);
      button.append(current);
      button.setAttribute('aria-labelledby', 'bot-picker-label bot-picker-value');
      const list = document.createElement('ul');
      list.id = 'bot-picker-list';
      list.className = 'kit-picker-list';
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-labelledby', 'bot-picker-label');
      list.hidden = true;
      const options = tabs.map((tab) => {
        const option = document.createElement('li');
        option.setAttribute('role', 'option');
        option.id = `bot-option-${tab.dataset.botTab}`;
        const name = document.createElement('span');
        name.className = 'kit-picker-name';
        name.textContent = tab.querySelector('.bot-tab-name')?.textContent ?? '';
        const tag = document.createElement('span');
        tag.className = 'bot-tab-tag';
        tag.textContent = tab.querySelector('.bot-tab-tag')?.textContent ?? '';
        option.append(name, tag);
        return option;
      });
      list.append(...options);
      picker.append(label, button, list);
      rail?.before(picker);

      const narrow = window.matchMedia('(max-width: 920px)');
      const placeList = () => {
        if (list.hidden) {
          list.style.maxHeight = '';
          return;
        }
        const room = Math.floor(window.innerHeight - button.getBoundingClientRect().bottom - 12);
        list.style.maxHeight = `${Math.max(120, Math.min(room, 420))}px`;
      };
      const setOpen = (open) => {
        picker.classList.toggle('is-open', open);
        button.setAttribute('aria-expanded', String(open));
        list.hidden = !open;
        placeList();
      };
      const syncPicker = (index) => {
        currentName.textContent = options[index].querySelector('.kit-picker-name').textContent;
        currentTag.textContent = options[index].querySelector('.bot-tab-tag').textContent;
        options.forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
        button.setAttribute('aria-activedescendant', options[index].id);
      };
      const selectScenario = (index, focus) => {
        tabs.forEach((tab, i) => {
          const on = i === index;
          tab.setAttribute('aria-selected', String(on));
          tab.tabIndex = on ? 0 : -1;
          panels[i].classList.toggle('is-active', on);
        });
        syncPicker(index);
        if (focus) tabs[index].focus();
      };

      tabs.forEach((tab, i) => {
        tab.addEventListener('click', () => selectScenario(i, false));
        tab.addEventListener('keydown', (e) => {
          const keys = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: 'first', End: 'last' };
          if (!(e.key in keys)) return;
          e.preventDefault();
          const k = keys[e.key];
          const to = k === 'first' ? 0 : k === 'last' ? tabs.length - 1 : (i + k + tabs.length) % tabs.length;
          selectScenario(to, true);
        });
      });
      options.forEach((option, i) => {
        option.addEventListener('click', () => {
          selectScenario(i, false);
          setOpen(false);
          button.focus();
        });
      });
      button.addEventListener('click', () => setOpen(list.hidden));
      button.addEventListener('keydown', (event) => {
        const selected = Math.max(
          0,
          options.findIndex((option) => option.getAttribute('aria-selected') === 'true'),
        );
        if (event.key === 'Escape') {
          setOpen(false);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          setOpen(list.hidden);
          return;
        }
        const step =
          event.key === 'ArrowDown'
            ? 1
            : event.key === 'ArrowUp'
              ? -1
              : event.key === 'Home'
                ? 'first'
                : event.key === 'End'
                  ? 'last'
                  : null;
        if (step === null) return;
        event.preventDefault();
        if (list.hidden) {
          setOpen(true);
          return;
        }
        const to = step === 'first' ? 0 : step === 'last' ? options.length - 1 : (selected + step + options.length) % options.length;
        selectScenario(to, false);
      });
      document.addEventListener('click', (event) => {
        if (!picker.contains(event.target)) setOpen(false);
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') setOpen(false);
      });
      narrow.addEventListener('change', () => {
        if (!narrow.matches) setOpen(false);
        else placeList();
      });
      window.addEventListener('resize', placeList);
      syncPicker(
        Math.max(
          0,
          tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true'),
        ),
      );
    }
  }
}

// ---------- The docs: their pages behind a button on a narrow screen, and the section on screen ----------
// At 1180px and narrower the docs' pages fold behind a button (site.css shows them only with .is-open); the
// page's sections in "On this page" mark the one being read: the last whose heading has passed the line
// under the header (on a narrow screen, under the sticky search and contents rows), or the last
// one once the page is scrolled to its end.

const docNav = document.querySelector('[data-doc-nav]');
const compactDocs = docNav && window.matchMedia('(max-width: 1180px), (hover: none) and (pointer: coarse)');
const docNavToggle = docNav?.querySelector('[data-doc-nav-toggle]');
if (docNav && docNavToggle) {
  const setOpen = (open) => {
    docNav.classList.toggle('is-open', open);
    docNavToggle.setAttribute('aria-expanded', String(open));
  };
  docNavToggle.addEventListener('click', () => {
    const opening = !docNav.classList.contains('is-open');
    if (opening) docNavToggle.focus({ preventScroll: true });
    setOpen(opening);
  });
  const resize = () => {
    const focus = document.activeElement;
    // Capture focus before changing which navigation controls are visible.
    docNav.classList.toggle('is-compact', compactDocs.matches);
    setOpen(false);
    if (compactDocs.matches && focus?.closest('.doc-nav-list')) docNavToggle.focus({ preventScroll: true });
    if (!compactDocs.matches && focus === docNavToggle) docNav.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
  };
  resize();
  compactDocs.addEventListener('change', resize);
  document.addEventListener('focusin', (event) => {
    if (!docNav.contains(event.target) || event.target.closest('[data-doc-search]')) setOpen(false);
  });
  // The button stays at the top over the page, so the open menu closes on a click or tap beside it, and on Esc.
  document.addEventListener('click', (event) => {
    if (docNav.classList.contains('is-open') && !docNav.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !docNav.classList.contains('is-open')) return;
    setOpen(false);
    docNavToggle.focus({ preventScroll: true });
  });
}

// Reading position and deep links use the same static contents as native disclosure and keyboard navigation.
const toc = document.querySelector('.doc-toc');
if (toc) {
  const list = toc.querySelector(':scope > ol');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'doc-toc-toggle';
  toggle.textContent = toc.querySelector('.doc-toc-title').textContent;
  list.id = 'doc-contents';
  toggle.setAttribute('aria-controls', list.id);
  toc.prepend(toggle);

  const setOpen = (open) => {
    toggle.setAttribute('aria-expanded', String(open));
    list.hidden = !toggle.hidden && !open;
  };
  const head = document.querySelector('.doc-head');
  const resize = () => {
    // Put the tab stops in visual order. Preserve a usable focus target when a breakpoint hides its control.
    const focus = document.activeElement;
    const inside = toc.contains(focus);
    // A media rule can run before its change event and blur a hidden control. Change visibility only
    // here, after capturing the actual focus, so an earlier visit to this menu cannot steal it back.
    toggle.hidden = !compactDocs.matches;
    setOpen(false);
    if (compactDocs.matches) head.before(toc);
    else head.after(toc);
    if (inside) {
      const next = compactDocs.matches ? toggle : focus === toggle ? list.querySelector('summary, a') : focus;
      next?.focus({ preventScroll: true });
    }
  };
  resize();
  compactDocs.addEventListener('change', resize);
  toggle.addEventListener('click', () => setOpen(list.hidden));
  const outside = (event) => {
    if (!toc.contains(event.target)) setOpen(false);
  };
  document.addEventListener('click', outside);
  document.addEventListener('focusin', outside);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || toggle.hidden || list.hidden) return;
    setOpen(false);
    toggle.focus({ preventScroll: true });
  });

  const entries = [...toc.querySelectorAll('a[href^="#"]')]
    .map((link) => ({
      link,
      target: document.getElementById(link.hash.slice(1)),
    }))
    .filter((entry) => entry.target);
  let current;
  let fragment;
  let queued = false;
  const automatic = new Set();
  const article = document.querySelector('.doc-body');
  const readingLine = () => {
    const pad = compactDocs.matches
      ? toggle.getBoundingClientRect().bottom + 8
      : parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
    return (Number.isFinite(pad) ? pad : 96) + 24;
  };
  const updateBranches = (reveal) => {
    const before = article.getBoundingClientRect().top;
    if (reveal) {
      for (let branch = current?.link.closest('details'); branch; branch = branch.parentElement.closest('details')) {
        if (!branch.open) {
          automatic.add(branch);
          branch.open = true;
        }
      }
    }
    // A manually opened descendant must stay reachable, even when its parent was opened by scrolling.
    const manual = [...toc.querySelectorAll('details[open]')].filter(
      (branch) => !automatic.has(branch) && !branch.closest('details:not([open])'),
    );
    for (const branch of automatic) {
      if (
        branch.contains(current?.link ?? null) ||
        branch.contains(document.activeElement) ||
        manual.some((pinned) => branch.contains(pinned))
      )
        continue;
      branch.open = false;
      automatic.delete(branch);
    }
    // On narrow screens the contents occupy space above the article. Keep the text under the
    // reader's eye in place, accounting for any scroll anchoring the browser already performed.
    if (before <= readingLine()) {
      const shift = article.getBoundingClientRect().top - before;
      if (shift) window.scrollBy({ top: shift, behavior: 'instant' });
    }
  };
  toc.addEventListener('click', (event) => {
    const summary = event.target.closest('summary');
    if (summary) automatic.delete(summary.parentElement);
    const link = event.target.closest('a');
    if (!compactDocs.matches || !link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    setOpen(false);
    const target = entries.find((entry) => entry.link === link)?.target;
    // Resume keyboard reading in the article, including when choosing the fragment already in the URL.
    if (target) {
      if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
  });
  toc.addEventListener('focusout', () => requestAnimationFrame(() => updateBranches(false)));
  const select = (entry, reveal = false) => {
    if (current === entry && !reveal) return;
    current?.link.removeAttribute('aria-current');
    current = entry;
    current?.link.setAttribute('aria-current', 'true');
    updateBranches(true);
  };
  const followHash = () => {
    fragment = undefined;
    let id;
    try {
      id = decodeURIComponent(location.hash.slice(1));
    } catch {
      return;
    }
    const target = document.getElementById(id);
    const section = target?.closest('.doc-body section');
    if (!section) return;
    // A section in the page's Advanced fold (.doc-advanced) opens with the link to it.
    for (let fold = target.closest('details:not([open])'); fold; fold = fold.parentElement?.closest('details:not([open])'))
      fold.open = true;
    // Older links also point to section titles, paragraphs and figures. Use their last preceding heading.
    const entry = entries.findLast(
      ({ target: heading }) =>
        heading.closest('section') === section &&
        (heading === target || heading.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    if (entry) {
      fragment = { target, entry };
      select(entry, true);
      // Let hash navigation and the reading marker use the same offset below the sticky bars.
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  };
  const mark = () => {
    queued = false;
    const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    const line = readingLine();
    const top = fragment?.target.getBoundingClientRect().top;
    // The last headings cannot all scroll to the top. Keep a visible deep-link target selected there.
    // Headings in a closed fold (the page's Advanced, .doc-advanced) are not on screen, so none of them is read.
    const shown = entries.filter(({ target }) => !target.closest('details:not([open])'));
    if (fragment && top >= 0 && (top <= line || (atEnd && top < window.innerHeight))) select(fragment.entry);
    else select(atEnd ? shown.at(-1) : shown.findLast(({ target }) => target.getBoundingClientRect().top <= line));
  };
  followHash();
  if (!fragment) mark();
  window.addEventListener('hashchange', () => {
    followHash();
    if (!fragment) mark();
  });
  window.addEventListener(
    'scroll',
    () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(mark);
      }
    },
    { passive: true },
  );
  window.addEventListener('resize', mark, { passive: true });
  // Opening or closing the Advanced fold shows or hides its headings.
  article?.addEventListener('toggle', () => mark(), true);
}

// ---------- Codespaces: what to expect, before GitHub's page ----------
// The Codespaces links open a dialog first; its button opens GitHub in a new tab, so the dialog's
// directions stay here. A click with a modifier (a new tab, a new window) goes straight to GitHub.

const codespaces = document.getElementById('codespaces');
if (codespaces && typeof codespaces.showModal === 'function') {
  for (const link of document.querySelectorAll('[data-codespaces]')) {
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      codespaces.showModal();
    });
  }
  for (const button of codespaces.querySelectorAll('[data-codespaces-close]')) {
    button.addEventListener('click', () => codespaces.close());
  }
  // The dialog's body fills it: a click on the dialog itself is on the backdrop around it.
  codespaces.addEventListener('click', (event) => {
    if (event.target === codespaces) codespaces.close();
  });
}
