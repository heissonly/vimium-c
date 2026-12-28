(() => {
  "use strict";

  const IS_TOP = window.top === window;
  const TAG = IS_TOP ? "[ah top]" : "[ah frame]";
  const log = (...args) => console.log(TAG, ...args);

  const HASH_KEY = "vcq=";
  const MARKER_RE = /[?#&]vcq=/;
  const STORE_KEY = "vcAhQuery";
  const CLICK_KEY = "vcAhClicked";
  const PROMPT_KEY = "vcAhPrompt";
  const POLL_MS = 200;
  const MAX_WAIT_MS = 25000;

  const store = {
    get(key) { try { return sessionStorage.getItem(key) || ""; } catch (e) { return ""; } },
    set(key, val) { try { sessionStorage.setItem(key, val); } catch (e) { /* private mode */ } },
    drop(key) { try { sessionStorage.removeItem(key); } catch (e) { /* private mode */ } }
  };

  log("v1.5 loaded |", location.href, "| hash:", JSON.stringify(location.hash),
      "| stored:", JSON.stringify(store.get(STORE_KEY)));

  // Read from the fragment or the query string, whichever carries it. This runs at
  // document_start so the page cannot rewrite the URL out from under us first.
  const readUrlQuery = () => {
    for (const part of [location.hash, location.search]) {
      const at = part.indexOf(HASH_KEY);
      if (at < 0) { continue; }
      let raw = part.slice(at + HASH_KEY.length).replace(/\+/g, "%20");
      const end = raw.search(/[&#]/);
      if (end >= 0) { raw = raw.slice(0, end); }
      try { return decodeURIComponent(raw); } catch (e) { return raw; }
    }
    return "";
  };

  // An empty "vcq=" means the shortcut fired with nothing selected: ask for the words.
  const hasMarker = () => MARKER_RE.test(location.hash) || MARKER_RE.test(location.search);

  const takeQuery = () => {
    const fromUrl = IS_TOP ? readUrlQuery() : "";
    if (!fromUrl) { return store.get(STORE_KEY); }
    log("query from url =", JSON.stringify(fromUrl));
    store.set(STORE_KEY, fromUrl);
    store.drop(CLICK_KEY);
    store.drop(PROMPT_KEY);
    return fromUrl;
  };

  const forget = () => {
    store.drop(STORE_KEY);
    store.drop(CLICK_KEY);
    store.drop(PROMPT_KEY);
  };

  const onItemsPage = () => /hubgateway-items/.test(location.pathname);

  const findBox = () => {
    if (IS_TOP && !onItemsPage()) { return null; }
    const isHelpBox = (el) => el.offsetParent && !el.disabled && !el.readOnly
        && el.id !== "twotabsearchtextbox" && el.id !== "help-search"
        && !el.closest('header, [role="banner"], #navbar, #nav-belt, #nav-search');
    const byPlaceholder = document.querySelectorAll('input[placeholder^="Alle"]');
    for (const el of byPlaceholder) {
      if (isHelpBox(el)) { return el; }
    }
    const inputs = document.querySelectorAll('input[type="text"], input[type="search"]');
    for (const el of inputs) {
      if (isHelpBox(el)) {
        return el;
      }
    }
    return null;
  };

  const findOtherItemButton = () => {
    const candidates = document.querySelectorAll('button, a, [role="button"], input[type="submit"]');
    for (const el of candidates) {
      const label = (el.textContent || el.value || "").trim();
      if (/anderen\s+Artikel|another\s+item/i.test(label) && el.offsetParent) {
        return el;
      }
    }
    return null;
  };

  // A bare .click() misses handlers bound to pointer/mouse events, so replay the
  // whole press sequence before falling back to click().
  const press = (el) => {
    const opts = { bubbles: true, cancelable: true, view: window, button: 0 };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      const Ctor = type.startsWith("pointer") && window.PointerEvent ? PointerEvent : MouseEvent;
      try { el.dispatchEvent(new Ctor(type, opts)); } catch (e) { /* unsupported type */ }
    }
    el.click();
  };

  // Filling the box is not enough: the list only refreshes once the field is submitted.
  const submit = (el) => {
    const init = { bubbles: true, cancelable: true, key: "Enter", code: "Enter",
                   keyCode: 13, which: 13 };
    for (const type of ["keydown", "keypress", "keyup"]) {
      const ev = new KeyboardEvent(type, init);
      // keyCode/which are read-only in the constructor, and older handlers still read them.
      try {
        Object.defineProperty(ev, "keyCode", { get: () => 13 });
        Object.defineProperty(ev, "which", { get: () => 13 });
      } catch (e) { /* already set */ }
      el.dispatchEvent(ev);
    }
    const form = el.form || el.closest("form");
    if (form) {
      log("submitting form");
      if (form.requestSubmit) { form.requestSubmit(); } else { form.submit(); }
    }
  };

  // React caches the value on the node, so a plain assignment is swallowed. The native
  // setter plus a real event is what makes it register the change.
  const fill = (box, query) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(box, query);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
    box.focus();
    // Give React a tick to take the new value before asking it to search.
    setTimeout(() => submit(box), 300);
  };

  // ---- the ask-me-first box ----

  const PROMPT_CSS = `
    :host { all: initial; }
    .backdrop {
      position: fixed; inset: 0; z-index: 2147483647;
      background: rgba(15, 20, 28, 0.35);
      display: flex; align-items: flex-start; justify-content: center;
      font-family: "Amazon Ember", "Segoe UI", system-ui, sans-serif;
    }
    .panel {
      margin-top: 18vh; width: min(460px, calc(100vw - 32px));
      background: #ffffff; color: #0f1720;
      border-radius: 10px; padding: 18px 18px 16px;
      box-shadow: 0 18px 48px rgba(15, 20, 28, 0.28);
    }
    .label {
      display: block; font-size: 12px; letter-spacing: 0.06em;
      text-transform: uppercase; color: #5b6875; margin-bottom: 9px;
    }
    input {
      width: 100%; box-sizing: border-box; font: inherit; font-size: 16px;
      padding: 9px 11px; color: inherit; background: #fbfcfd;
      border: 1px solid #c9d2da; border-radius: 7px; outline: none;
    }
    input:focus { border-color: #e8940c; box-shadow: 0 0 0 3px rgba(232, 148, 12, 0.22); }
    .hint { margin-top: 9px; font-size: 12px; color: #6b7785; }
    kbd {
      font: inherit; font-size: 11px; background: #eef1f4; color: #46525f;
      border: 1px solid #d3dae1; border-bottom-width: 2px;
      border-radius: 4px; padding: 1px 5px;
    }
    @media (prefers-color-scheme: dark) {
      .panel { background: #1b2027; color: #e7ecf1; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55); }
      .label { color: #97a3b0; }
      input { background: #232a33; border-color: #39424d; }
      .hint { color: #8d99a6; }
      kbd { background: #2b333d; color: #b9c4cf; border-color: #414b57; }
    }
  `;

  let promptHost = null;

  const closePrompt = () => {
    if (promptHost) { promptHost.remove(); promptHost = null; }
  };

  const showPrompt = (onSubmit) => {
    if (promptHost) { return; }
    const mount = document.body || document.documentElement;
    if (!mount) { return; }

    promptHost = document.createElement("div");
    const root = promptHost.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = PROMPT_CSS;

    const backdrop = document.createElement("div");
    backdrop.className = "backdrop";
    const panel = document.createElement("div");
    panel.className = "panel";
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = "Bei welchem Artikel brauchst du Hilfe?";
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Artikel suchen…";
    input.autocomplete = "off";
    input.spellcheck = false;
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.innerHTML = "<kbd>Enter</kbd> suchen &nbsp;&middot;&nbsp; <kbd>Esc</kbd> abbrechen";

    panel.append(label, input, hint);
    backdrop.append(panel);
    root.append(style, backdrop);
    mount.appendChild(promptHost);

    const finish = () => {
      const value = input.value.trim();
      if (!value) { return; }
      closePrompt();
      onSubmit(value);
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); finish(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePrompt(); forget(); }
      else { e.stopPropagation(); }
    });
    // Keep the page's own shortcut handlers out of the box.
    for (const type of ["keypress", "keyup"]) {
      input.addEventListener(type, (e) => e.stopPropagation());
    }
    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop) { closePrompt(); forget(); }
    });

    // The page steals focus while it hydrates, so insist for a moment.
    let attempts = 0;
    const focusTimer = setInterval(() => {
      input.focus();
      if (document.activeElement === promptHost || ++attempts > 20) { clearInterval(focusTimer); }
    }, 100);
    input.focus();
  };

  const whenDomReady = (fn) => {
    if (document.body) { fn(); return; }
    document.addEventListener("DOMContentLoaded", fn, { once: true });
  };

  // ---- main ----

  let timer = null;

  const start = (query) => {
    log("pending:", JSON.stringify(query), "| url:", location.href,
        "| onItemsPage:", onItemsPage(), "| clicked:", !!store.get(CLICK_KEY));

    if (timer) { clearInterval(timer); }
    const deadline = Date.now() + MAX_WAIT_MS;
    let ticks = 0;
    timer = setInterval(() => {
      ticks++;

      const box = findBox();
      if (box) {
        clearInterval(timer);
        timer = null;
        log("found box after", ticks, "ticks");
        if (query.trim()) { fill(box, query); } else { box.focus(); }
        forget();
        return;
      }

      if (!onItemsPage() && !store.get(CLICK_KEY)) {
        const button = findOtherItemButton();
        if (button) {
          log("pressing:", button.outerHTML.slice(0, 120));
          store.set(CLICK_KEY, "1");
          press(button);
        } else if (ticks === 10 || ticks === 40) {
          const labels = [...document.querySelectorAll('button, a, [role="button"]')]
              .map((el) => (el.textContent || "").trim())
              .filter((t) => t && t.length < 80);
          log("no item button yet; clickable labels here:", labels);
        }
      }

      if (Date.now() > deadline) {
        clearInterval(timer);
        timer = null;
        log("gave up after", ticks, "ticks | onItemsPage:", onItemsPage());
        forget();
      }
    }, POLL_MS);
  };

  const run = () => {
    const query = takeQuery();
    if (query) { start(query); return; }

    if (!IS_TOP) { return; }
    if (!hasMarker() && !store.get(PROMPT_KEY)) { return; }

    log("shortcut fired with nothing selected, asking for words");
    store.set(PROMPT_KEY, "1");
    whenDomReady(() => showPrompt((value) => {
      log("typed:", JSON.stringify(value));
      store.set(STORE_KEY, value);
      store.drop(PROMPT_KEY);
      store.drop(CLICK_KEY);
      start(value);
    }));
  };

  run();
  window.addEventListener("hashchange", run);
})();
