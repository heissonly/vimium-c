const dataUrl = chrome.runtime.getURL("migration/notes.json");
const existing = await chrome.storage.sync.get("CK__newtab.meta");

if (!existing["CK__newtab.meta"]) {
  try {
    const response = await fetch(dataUrl);
    if (response.ok) {
      const notes = await response.json();
      await chrome.storage.sync.set(notes);
    }
  } catch (error) {
    console.warn("Notes migration was skipped:", error);
  }
}

// Notes focuses its editor on startup. Leave the new tab ready for Vimium keys.
let userInteracted = false;
const markInteraction = () => {
  userInteracted = true;
  document.removeEventListener("focusin", onInitialFocus, true);
};
addEventListener("pointerdown", markInteraction, { capture: true, once: true });
addEventListener("keydown", markInteraction, { capture: true, once: true });
let focusAttempts = 0;
function onInitialFocus(event) {
  const target = event.target;
  if (userInteracted || !(target instanceof HTMLElement) || !target.isContentEditable) {
    return;
  }
  if (++focusAttempts > 10) {
    document.removeEventListener("focusin", onInitialFocus, true);
    return;
  }
  requestAnimationFrame(() => {
    if (!userInteracted && document.activeElement === target) {
      target.blur();
    }
  });
}
document.addEventListener("focusin", onInitialFocus, true);

await import("./index.js");
