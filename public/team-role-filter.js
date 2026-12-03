import { buildRoleOptions, matchesRoleFilter, searchRoleOptions } from './role-search.js?v=2';

const allRoles = { key: '', label: 'Все роли' };
const typedLimit = 40;

export function createTeamRoleFilter(root, onChange) {
  const input = root.querySelector('[data-team-role-input]');
  const clear = root.querySelector('[data-team-role-clear]');
  const menu = root.querySelector('[data-team-role-menu]');
  const list = root.querySelector('[data-team-role-options]');
  const empty = root.querySelector('[data-team-role-empty]');
  const document = root.ownerDocument;
  let options = [];
  let suggestions = [];
  let selectedKey = '';
  let appliedInput = '';
  let highlighted = -1;

  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-haspopup', 'listbox');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('spellcheck', 'false');

  function setHighlight(index, scroll = false) {
    if (highlighted >= 0) list.children[highlighted]?.classList.remove('is-highlighted');
    highlighted = index;
    const option = list.children[highlighted];
    if (!option) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    option.classList.add('is-highlighted');
    input.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView?.({ block: 'nearest' });
  }

  function renderMenu(keepHighlight = false) {
    const previousKey = keepHighlight ? suggestions[highlighted]?.key : undefined;
    const query = selectedKey ? '' : input.value.trim();
    suggestions = query ? searchRoleOptions(options, query, typedLimit) : [allRoles, ...options];
    const children = suggestions.map((item, index) => {
      const option = document.createElement('li');
      option.className = 'team-role-option';
      option.id = `${list.id}-${index}`;
      option.dataset.teamRoleOption = String(index);
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(!query && item.key === selectedKey));
      const label = document.createElement('span');
      label.className = 'team-role-option-label';
      label.textContent = item.label;
      option.append(label);
      return option;
    });
    list.replaceChildren(...children);
    list.hidden = !suggestions.length;
    empty.hidden = Boolean(suggestions.length);
    setHighlight(suggestions.findIndex((item) => item.key === previousKey));
  }

  function open() {
    if (!menu.hidden) return;
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    renderMenu();
  }

  function close() {
    menu.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    setHighlight(-1);
  }

  function showClear() {
    if (clear) clear.hidden = !input.value;
  }

  function select(item) {
    selectedKey = item.key;
    input.value = item.key ? item.label : '';
    appliedInput = input.value;
    showClear();
    close();
  }

  function commit(item) {
    if (document.activeElement !== input) input.focus();
    select(item);
    onChange();
  }

  function typed() {
    if (input.value === appliedInput && !selectedKey) return;
    selectedKey = '';
    appliedInput = input.value;
    showClear();
    if (menu.hidden) open();
    else renderMenu();
    onChange();
  }

  input.addEventListener('focus', open);
  input.addEventListener('click', open);
  input.addEventListener('input', (event) => {
    if (!event.isComposing) typed();
  });
  input.addEventListener('compositionend', typed);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Tab') {
      close();
      return;
    }
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Enter' && !menu.hidden) {
      event.preventDefault();
      if (highlighted >= 0) commit(suggestions[highlighted]);
      else close();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (event.altKey && event.key === 'ArrowUp') {
      close();
      return;
    }
    open();
    if (event.altKey || !suggestions.length) return;
    const last = suggestions.length - 1;
    const next = event.key === 'ArrowDown' ? Math.min(highlighted + 1, last)
      : highlighted < 0 ? last : Math.max(highlighted - 1, 0);
    setHighlight(next, true);
  });

  list.addEventListener('mousedown', (event) => {
    if (event.target.closest('[data-team-role-option]')) event.preventDefault();
  });
  list.addEventListener('click', (event) => {
    const option = event.target.closest('[data-team-role-option]');
    if (option) commit(suggestions[Number(option.dataset.teamRoleOption)]);
  });
  clear?.addEventListener('click', () => commit(allRoles));
  root.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !root.contains(event.relatedTarget)) close();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !root.contains(event.target)) close();
  });

  return {
    updateRoles(roles) {
      options = buildRoleOptions(roles);
      if (!menu.hidden) renderMenu(true);
    },
    matches(roles) {
      return matchesRoleFilter(roles, input.value, selectedKey);
    },
    reset() {
      select(allRoles);
    },
    close,
  };
}