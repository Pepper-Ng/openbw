export function createLoadingPanel(get) {
  const panel = get('loading'), bar = get('bar'), message = get('msg');
  const percent = get('load-percent');
  const stages = [...get('load-stages').children];
  function setBar(value) {
    if (panel.dataset.failed) return;
    if (value == null) {
      bar.removeAttribute('aria-valuenow');
      percent.textContent = '';
      return;
    }
    const amount = Math.max(0, Math.min(100, Math.floor(value * 100)));
    if (bar.getAttribute('aria-valuenow') === String(amount)) return;
    bar.setAttribute('aria-valuenow', String(amount));
    bar.firstElementChild.style.width = `${amount}%`;
    percent.textContent = `${amount}%`;
  }
  function stage(index, text, fraction = null) {
    panel.hidden = false;
    stages.forEach((item, position) => {
      item.classList.toggle('done', position < index);
      if (position === index) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    message.textContent = text;
    setBar(fraction);
  }
  function fail(error, text) {
    panel.hidden = false;
    panel.dataset.failed = 'true';
    get('load-title').textContent = error.name === 'AbortError' ? 'Loading cancelled' : 'Could not start game';
    message.textContent = text;
    get('load-actions').hidden = false;
    get('load-cancel').hidden = true;
    get('load-retry').hidden = get('load-return').hidden = false;
    const copy = get('load-copy');
    copy.hidden = error.name === 'AbortError';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(`${text}\n${error.message}\n${navigator.userAgent}`);
        copy.textContent = 'Copied';
      } catch (cause) {
        console.warn('Cannot copy error details', cause);
        copy.textContent = 'Copy unavailable';
      }
    };
    get('load-retry').focus();
  }
  return { stage, setBar, fail };
}
