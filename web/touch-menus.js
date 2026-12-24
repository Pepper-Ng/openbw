const $ = id => document.getElementById(id);

// A browser can dispatch touchend to the gear but hit-test the subsequent
// click against the new layout. Complete a stationary tap on its original target.
function bindOptionsTap(button) {
  let start;
  const moved = point => Math.hypot(point.clientX - start.clientX, point.clientY - start.clientY) > 10;
  button.addEventListener('touchstart', event => {
    start = event.touches.length === 1 ? event.touches[0] : null;
  }, {passive: true});
  button.addEventListener('touchmove', event => {
    if (start && (event.touches.length !== 1 || moved(event.touches[0]))) start = null;
  }, {passive: true});
  button.addEventListener('touchcancel', () => { start = null; });
  button.addEventListener('touchend', event => {
    const end = event.changedTouches[0];
    const tap = start && !event.touches.length && start.identifier === end.identifier && !moved(end);
    start = null;
    if (!tap || !event.cancelable || event.defaultPrevented ||
        button.contains(document.elementFromPoint(end.clientX, end.clientY))) return;
    event.preventDefault();
    button.click();
  }, {passive: false});
}

// Reuse the real form fields so touch and mouse share validation, preview and Cancel.
export function createTouchMenus(dialog, coarse) {
  bindOptionsTap($('start-navigation').querySelector('[data-options-open]'));
  // Share a single layout row and hit-test surface instead of overlapping
  // the header and the tabs with a negative margin on landscape phones.
  const headerRow = matchMedia('(pointer: coarse) and (orientation: landscape) and (max-height: 599px)');
  function placeModes() {
    const modes = $('play-modes');
    if (headerRow.matches) $('start-navigation').before(modes);
    else if (modes.parentElement !== $('controls')) $('controls').prepend(modes);
  }
  headerRow.addEventListener('change', placeModes);
  placeModes();
  const narrow = matchMedia('(orientation: portrait) and (max-width: 599px)');
  const tabs = dialog.querySelector('.options-tabs');
  const panels = dialog.querySelector('.options-panels');
  const title = $('interface-options-title');
  const groups = [
    ['controls', 'hand', 'Orders, SCVs and gestures'],
    ['actions', 'layout-grid', 'Buttons, building palette and hand'],
    ['hud', 'monitor', 'Objectives, size and visibility'],
    ['audio', 'volume-2', 'Effects and mission voices'],
    ['hotkeys', 'keyboard', 'Keyboard shortcuts'],
  ];
  const sectionTitles = {
    scvTap: 'Worker orders', groundTap: 'Map gestures', input: 'Input devices',
    landscapeSize: 'Touch targets', labels: 'Commands', objectives: 'Mission display',
    pause: 'Pinned buttons', hud: 'Desktop display',
  };
  const replacements = new Map();
  const tabNames = new Map();
  let index = false;
  const select = key => dialog.querySelector(`select[data-preference="${key}"]`);
  function choiceRow(key, labels) {
    const field = select(key);
    const label = field.closest('label');
    const group = document.createElement('div');
    group.dataset.setting = key;
    group.className = 'touch-choice touch-only';
    group.setAttribute('role', 'group');
    const caption = document.createElement('strong');
    caption.textContent = label.firstChild.textContent;
    caption.id = `choice-${key}`;
    group.setAttribute('aria-labelledby', caption.id);
    group.append(caption);
    for (const [i, option] of [...field.options].entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.choice = option.value;
      button.textContent = labels[i] || option.text;
      button.ariaLabel = button.textContent;
      button.onclick = () => {
        field.value = option.value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      group.append(button);
    }
    label.classList.add('touch-replaced');
    label.after(group);
    replacements.set(field, group);
  }
  choiceRow('scvTap', ['Repair', 'Enter', 'Select']);
  choiceRow('workerAction', []);
  choiceRow('landscapeSize', ['Small', 'Balanced', 'Large']);
  choiceRow('portraitSize', ['Small', 'Balanced', 'Large']);
  choiceRow('hand', []);
  choiceRow('buildDock', ['Beside map', 'Wide']);
  choiceRow('touchHud', []);
  choiceRow('gameInset', []);
  if (document.documentElement.hasAttribute('data-chrome-tab')) {
    // Keep this preference out of Reset tab without overwriting its saved value.
    select('menuInset').closest('label').remove();
    $('notch-hint').textContent = 'Menus stay clear of the notch. This setting moves the in-game HUD, not the battlefield. Commands stay clear of the notch.';
  } else {
    choiceRow('menuInset', []);
  }
  choiceRow('consoleButtons', []);
  choiceRow('consoleHeight', []);
  choiceRow('consoleVisibility', []);
  choiceRow('objectiveButton', ['Right tab', 'Toolbar']);
  choiceRow('objectives', ['Collapsed', 'Expanded', 'Menu only']);
  for (const [key, text] of Object.entries(sectionTitles)) {
    const heading = document.createElement('h4');
    heading.className = 'touch-only preference-heading';
    heading.textContent = text;
    select(key).closest('label').before(heading);
  }
  for (const [key, icon, hint] of groups) {
    const tab = $(`tab-${key}`);
    tabNames.set(key, tab.textContent);
    const badge = document.createElement('span');
    badge.className = 'touch-only category-icon';
    badge.innerHTML = `<i data-lucide="${icon}"></i>`;
    tab.prepend(badge);
    const detail = document.createElement('small');
    detail.className = 'touch-only category-detail';
    detail.textContent = hint;
    tab.append(detail);
  }
  const isPhone = () => coarse.matches && narrow.matches;
  function navigate(overview) {
    index = overview && isPhone();
    const page = dialog.dataset.page || 'controls';
    dialog.classList.toggle('touch-index', index);
    dialog.classList.toggle('touch-drill', isPhone() && !index);
    $('touch-back').hidden = !isPhone() || index;
    if (coarse.matches) {
      title.textContent = index || !isPhone() ? 'Options'
        : page === 'hotkeys' ? 'Keyboard shortcuts' : tabNames.get(page);
    } else title.textContent = page === 'hotkeys' && innerWidth <= 600 ? 'Keyboard shortcuts' : 'Interface Options';
    tabs.setAttribute('aria-orientation', 'vertical');
    for (const tab of tabs.children) tab.tabIndex = index || tab.ariaSelected === 'true' ? 0 : -1;
    if (index) tabs.scrollTop = 0;
    else panels.scrollTop = 0;
  }
  $('touch-back').onclick = () => {
    navigate(true);
    tabs.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
  };
  narrow.addEventListener('change', () => navigate(false));
  coarse.addEventListener('change', () => navigate(false));
  return {
    open() { navigate(true); },
    tab() {
      navigate(false);
      if (isPhone() && dialog.open) $('touch-back').focus({preventScroll:true});
    },
    back() {
      if (!isPhone() || index) return false;
      $('touch-back').click();
      return true;
    },
    sync(options) {
      for (const [field, group] of replacements) {
        group.hidden = field.closest('label').hidden;
        for (const button of group.querySelectorAll('button')) {
          button.ariaPressed = String(options[field.dataset.preference] === button.dataset.choice);
          button.disabled = field.disabled;
        }
      }
    },
  };
}
