for (const [name, kind] of [
  ['keydown', 'key'],
  ['pointerdown', 'mouse'],
  ['wheel', 'wheel'],
]) {
  addEventListener(
    name,
    (event) => {
      if (event.isTrusted)
        void chrome.runtime.sendMessage({ type: 'user-input', kind }).catch(() => {});
    },
    { capture: true, passive: true },
  );
}
