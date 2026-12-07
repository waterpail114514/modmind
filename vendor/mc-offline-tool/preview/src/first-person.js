const movementKeys = new Set(['KeyW','KeyA','KeyS','KeyD','Space','ShiftLeft','ShiftRight']);

export function bindFirstPerson({canvas, button, hint, vp, on, onEnter, onError}) {
  const doc = canvas.ownerDocument, root = canvas.getRootNode();
  const keys = new Set();
  let active = false, requested = false, lastTime = 0, previousGrid = false;
  const ownsLock = () => root.pointerLockElement === canvas;

  function setActive(value) {
    if (active === value) return;
    active = value;
    keys.clear();
    button.setAttribute('aria-pressed', String(value));
    canvas.parentElement?.classList.toggle('is-first-person', value);
    hint.hidden = !value;
    if (value) {
      onEnter();
      vp.interruptNavigation();
      previousGrid = vp.grid;
      vp.setGrid(false);
      lastTime = performance.now();
      canvas.focus({preventScroll:true});
    } else vp.setGrid(previousGrid);
  }
  function exit() {
    requested = false;
    setActive(false);
    if (ownsLock()) doc.exitPointerLock();
  }
  function failed() {
    if (!requested) return;
    exit();
    onError('鼠标未锁定，请点击「第一人称」重试');
  }
  on(button, 'click', async () => {
    if (requested) return;
    requested = true;
    try {
      await canvas.requestPointerLock();
      if (!requested && ownsLock()) doc.exitPointerLock();
    } catch { failed(); }
  });
  on(doc, 'pointerlockerror', failed);
  on(doc, 'pointerlockchange', () => {
    if (ownsLock() && requested) setActive(true);
    else exit();
  });
  on(window, 'blur', exit);
  on(doc, 'visibilitychange', () => { if (doc.hidden) exit(); });
  on(canvas, 'mousemove', event => {
    if (active) vp.turnAtEye(event.movementX, event.movementY);
  });
  function handleKey(event) {
    if (!active) return;
    if (event.code === 'Escape' || event.code === 'Tab') {
      if (event.type === 'keydown') exit();
    } else if (movementKeys.has(event.code)) {
      if (event.type === 'keydown') keys.add(event.code);
      else keys.delete(event.code);
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  on(window, 'keydown', handleKey, true);
  on(window, 'keyup', handleKey, true);
  button.disabled = false;
  return {
    get active() { return active; },
    exit,
    tick() {
      if (!active) return;
      const now = performance.now();
      const dt = Math.min((now - lastTime) / 1000, 0.1);
      lastTime = now;
      const forward = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
      const right = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
      const up = Number(keys.has('Space')) - Number(keys.has('ShiftLeft') || keys.has('ShiftRight'));
      const length = Math.hypot(forward, right, up);
      if (length) {
        const step = 8 * dt / length;
        vp.fly(forward * step, right * step, up * step);
      }
    }
  };
}
