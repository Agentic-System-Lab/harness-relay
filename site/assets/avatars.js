// Member characters & role outfits gallery (site/docs/avatars/ and site/zh-TW/docs/avatars/).
// Pure filter and keyboard helpers are tested in test/site-avatars.test.ts; the DOM wiring below
// runs only in the browser and degrades gracefully to the full static 12x9 HTML matrix without JS.

/**
 * Filter avatar entries by optional member species, outfit key, and whitespace-separated search terms.
 * Each term must match the entry's lowercased `searchText`.
 */
export function filterAvatars(items, { species = '', outfit = '', query = '' } = {}) {
  const terms = String(query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean);
  return items.filter((item) => {
    if (species && item.species !== species) return false;
    if (outfit && item.outfit !== outfit) return false;
    if (terms.length) {
      const hay = String(item.searchText ?? '').toLowerCase();
      if (!terms.every((term) => hay.includes(term))) return false;
    }
    return true;
  });
}

/** Next tab index for horizontal WAI-ARIA tabs, or null if `key` is not a tab navigation key. */
export function nextTabIndex(current, key, total) {
  if (total <= 0) return null;
  if (key === 'ArrowRight') return (current + 1) % total;
  if (key === 'ArrowLeft') return (current - 1 + total) % total;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}

/** Format the live filtered-count sentence (`{shown}` and `{total}` placeholders). */
export function countLabel(shown, total, template) {
  return String(template ?? '')
    .replaceAll('{shown}', String(shown))
    .replaceAll('{total}', String(total));
}

/**
 * Wire interactive view tabs, member/outfit/search filtering, table jump links, and the detail
 * preview dialog on the characters & outfits docs page.
 */
export function wire(doc = typeof document === 'undefined' ? null : document) {
  if (!doc) return;
  const root = doc.querySelector('[data-avatar-gallery]');
  const dataScript = doc.querySelector('[data-avatar-data]');
  if (!root || !dataScript) return;

  let payload;
  try {
    payload = JSON.parse(dataScript.textContent || '{}');
  } catch {
    return;
  }

  const members = Array.isArray(payload.members) ? payload.members : [];
  const outfits = Array.isArray(payload.outfits) ? payload.outfits : [];
  const labels = payload.labels || {};
  const basePath = String(payload.basePath || '../../assets/avatars').replace(/\/+$/, '');
  const memberById = new Map(members.map((m) => [m.id, m]));
  const outfitById = new Map(outfits.map((o) => [o.id, o]));

  const items = [];
  for (const member of members) {
    for (const outfit of outfits) {
      items.push({
        species: member.id,
        outfit: outfit.id,
        src: `${basePath}/${member.id}/${outfit.id}.webp`,
        searchText: [
          member.id,
          member.cli,
          member.name,
          member.otherName,
          member.category,
          outfit.id,
          outfit.name,
          outfit.otherName,
          outfit.desc,
          outfit.keywords,
          outfit.animation,
        ]
          .filter(Boolean)
          .join(' '),
      });
    }
  }

  const tabs = [...root.querySelectorAll('[role="tab"][data-avatar-tab]')];
  const panels = new Map([...root.querySelectorAll('[role="tabpanel"][data-avatar-panel]')].map((p) => [p.dataset.avatarPanel, p]));
  const memberSelect = root.querySelector('[data-avatar-member]');
  const outfitSelect = root.querySelector('[data-avatar-outfit]');
  const searchInput = root.querySelector('[data-avatar-search]');
  const resetButton = root.querySelector('[data-avatar-reset]');
  const countNode = root.querySelector('[data-avatar-count]');
  const cardsGrid = root.querySelector('[data-avatar-cards]');
  const emptyNode = root.querySelector('[data-avatar-empty]');

  const dialog = doc.querySelector('[data-avatar-dialog]');
  const dialogClose = dialog?.querySelector('[data-avatar-dialog-close]');
  const dialogTitle = dialog?.querySelector('[data-avatar-dialog-title]');
  const dialogSub = dialog?.querySelector('[data-avatar-dialog-sub]');
  const dialogStage = dialog?.querySelector('[data-avatar-dialog-stage]');
  const dialogImg = dialog?.querySelector('[data-avatar-dialog-img]');
  const dialogChips = dialog?.querySelector('[data-avatar-dialog-chips]');
  const dialogDesc = dialog?.querySelector('[data-avatar-dialog-desc]');
  const dialogKeywords = dialog?.querySelector('[data-avatar-dialog-keywords]');

  let activeTab = 'matrix';
  let lastTrigger = null;

  function selectTab(name, focusTab = false) {
    if (!panels.has(name)) return;
    activeTab = name;
    for (const tab of tabs) {
      const selected = tab.dataset.avatarTab === name;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focusTab) tab.focus();
    }
    for (const [panelName, panel] of panels) {
      panel.hidden = panelName !== name;
    }
  }

  function renderCards() {
    if (!cardsGrid) return;
    const species = memberSelect?.value || '';
    const outfit = outfitSelect?.value || '';
    const query = searchInput?.value || '';
    const matches = filterAvatars(items, { species, outfit, query });
    if (resetButton) resetButton.hidden = !(species || outfit || query.trim());
    if (countNode) countNode.textContent = countLabel(matches.length, items.length, labels.count || '{shown} / {total}');
    if (emptyNode) emptyNode.hidden = matches.length > 0;

    const fragment = doc.createDocumentFragment();
    for (const entry of matches) {
      const member = memberById.get(entry.species);
      const outfitInfo = outfitById.get(entry.outfit);
      if (!member || !outfitInfo) continue;

      const card = doc.createElement('button');
      card.type = 'button';
      card.className = `avatar-card t-${member.id}`;
      card.dataset.avatarOpen = `${member.id}:${outfitInfo.id}`;
      card.setAttribute('aria-label', `${member.cli} ${member.name} — ${outfitInfo.name}`);

      const stage = doc.createElement('span');
      stage.className = 'avatar-card-stage';
      stage.setAttribute('aria-hidden', 'true');

      const img = doc.createElement('img');
      img.src = entry.src;
      img.width = 256;
      img.height = 256;
      img.loading = 'lazy';
      img.alt = '';
      stage.append(img);

      const who = doc.createElement('span');
      who.className = 'avatar-card-member';
      const dot = doc.createElement('span');
      dot.className = 'avatar-dot';
      dot.setAttribute('aria-hidden', 'true');
      const cliText = doc.createElement('b');
      cliText.textContent = member.cli;
      who.append(dot, cliText);

      const mascot = doc.createElement('span');
      mascot.className = 'avatar-card-mascot';
      mascot.textContent = member.name;

      const outfitLine = doc.createElement('span');
      outfitLine.className = 'avatar-card-outfit';
      outfitLine.textContent = outfitInfo.name;

      card.append(stage, who, mascot, outfitLine);
      fragment.append(card);
    }
    cardsGrid.replaceChildren(fragment);
  }

  function openDialog(species, outfit, trigger) {
    if (!dialog || typeof dialog.showModal !== 'function') return;
    const member = memberById.get(species);
    const outfitInfo = outfitById.get(outfit);
    if (!member || !outfitInfo) return;
    lastTrigger = trigger || doc.activeElement;

    if (dialogTitle) dialogTitle.textContent = `${member.cli} · ${member.name} (${member.otherName})`;
    if (dialogSub) dialogSub.textContent = `${outfitInfo.name} (${outfitInfo.otherName})`;
    if (dialogStage) dialogStage.className = `avatar-dialog-stage t-${member.id}`;
    if (dialogImg) {
      dialogImg.src = `${basePath}/${member.id}/${outfitInfo.id}.webp`;
      dialogImg.alt = `${member.cli} ${member.name} — ${outfitInfo.name}`;
    }
    if (dialogChips) {
      const chipValues = [
        member.category,
        `${labels.speciesCode || 'Species'}: ${member.id}`,
        `${labels.outfitCode || 'Outfit'}: ${outfitInfo.id}`,
        `${labels.animation || 'Animation'}: ${outfitInfo.animation}`,
      ];
      const frag = doc.createDocumentFragment();
      for (const value of chipValues) {
        const chip = doc.createElement('span');
        chip.className = 'chip';
        chip.textContent = value;
        frag.append(chip);
      }
      dialogChips.replaceChildren(frag);
    }
    if (dialogDesc) dialogDesc.textContent = outfitInfo.desc;
    if (dialogKeywords) {
      dialogKeywords.textContent = `${labels.keywords || 'Keywords'}: ${outfitInfo.keywords}`;
    }
    if (!dialog.open) dialog.showModal();
  }

  function closeDialog() {
    if (dialog?.open) dialog.close();
  }

  // Tabs (click + keyboard)
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => selectTab(tab.dataset.avatarTab));
    tab.addEventListener('keydown', (event) => {
      const next = nextTabIndex(index, event.key, tabs.length);
      if (next === null) return;
      event.preventDefault();
      selectTab(tabs[next].dataset.avatarTab, true);
    });
  }

  // Filters
  memberSelect?.addEventListener('change', renderCards);
  outfitSelect?.addEventListener('change', renderCards);
  searchInput?.addEventListener('input', renderCards);
  resetButton?.addEventListener('click', () => {
    if (memberSelect) memberSelect.value = '';
    if (outfitSelect) outfitSelect.value = '';
    if (searchInput) searchInput.value = '';
    renderCards();
    searchInput?.focus();
  });

  // Open detail dialog from matrix or cards
  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-avatar-open]');
    if (!button) return;
    const [species, outfit] = String(button.dataset.avatarOpen || '').split(':');
    if (species && outfit) openDialog(species, outfit, button);
  });

  // Dialog dismissal + focus restoration
  dialogClose?.addEventListener('click', closeDialog);
  dialog?.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog();
  });
  dialog?.addEventListener('close', () => {
    if (lastTrigger && typeof lastTrigger.focus === 'function' && doc.contains(lastTrigger)) {
      lastTrigger.focus({ preventScroll: true });
    }
    lastTrigger = null;
  });

  // Jump links from #members and #outfits tables
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  doc.addEventListener('click', (event) => {
    const jumpMember = event.target.closest('[data-avatar-jump-member]');
    const jumpOutfit = event.target.closest('[data-avatar-jump-outfit]');
    if (!jumpMember && !jumpOutfit) return;
    if (jumpMember) {
      if (memberSelect) memberSelect.value = jumpMember.dataset.avatarJumpMember || '';
      if (outfitSelect) outfitSelect.value = '';
    } else if (jumpOutfit) {
      if (memberSelect) memberSelect.value = '';
      if (outfitSelect) outfitSelect.value = jumpOutfit.dataset.avatarJumpOutfit || '';
    }
    if (searchInput) searchInput.value = '';
    selectTab('cards');
    renderCards();
    root.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
    (jumpMember ? memberSelect : outfitSelect)?.focus({ preventScroll: true });
  });

  selectTab(activeTab);
  renderCards();
}

if (typeof document !== 'undefined') wire(document);
