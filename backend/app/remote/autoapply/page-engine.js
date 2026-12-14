var defineUnlistedScript=(f)=>f;
"use strict";
(() => {
  // apps/extension/src/entrypoints/fill.ts
  var GAP_MS = 90;
  function resolve(id) {
    const registry = window.__raRegistry;
    const direct = registry?.get(id);
    if (direct?.isConnected) return direct;
    return document.querySelector(`[data-ra-fid="${CSS.escape(id)}"]`);
  }
  function nativeSetter(el) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLInputElement ? HTMLInputElement.prototype : null;
    if (!proto) return null;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    return descriptor?.set ? descriptor.set.bind(el) : null;
  }
  function setNativeValue(el, value) {
    const tracked = el;
    tracked._valueTracker?.setValue("");
    const setter = nativeSetter(el);
    if (setter) setter(value);
    else el.value = value;
  }
  function fire(el, type, init = {}) {
    el.dispatchEvent(new Event(type, { bubbles: true, composed: true, ...init }));
  }
  function fireInput(el, data) {
    el.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        composed: true,
        inputType: "insertText",
        data
      })
    );
  }
  function pointerClick(el) {
    const opts = { bubbles: true, composed: true, cancelable: true };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      el.dispatchEvent(new MouseEvent(type, opts));
    }
  }
  function pressKey(el, key) {
    for (const type of ["keydown", "keyup"]) {
      el.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, composed: true }));
    }
  }
  var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function normalise(v) {
    return v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }
  function match(items, wanted, text) {
    for (const item of items) if (text(item) === wanted) return item;
    const lower = wanted.toLowerCase();
    for (const item of items) if (text(item).toLowerCase().trim() === lower) return item;
    const norm = normalise(wanted);
    for (const item of items) if (normalise(text(item)) === norm) return item;
    return null;
  }
  async function fillText(el, value) {
    el.scrollIntoView({ block: "center", behavior: "instant" });
    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    el.focus();
    setNativeValue(el, value);
    fireInput(el, value);
    fire(el, "change");
    el.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true, composed: true }));
    el.blur();
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
  }
  async function fillSelect(el, value) {
    const option = match(Array.from(el.options), value, (o) => o.text.trim());
    if (!option) return Array.from(el.options).map((o) => o.text.trim());
    setNativeValue(el, option.value);
    fire(el, "input");
    fire(el, "change");
    return null;
  }
  function fillRadio(el, value) {
    const name = el.name;
    const radios = Array.from(
      document.querySelectorAll(`input[type=radio][name="${CSS.escape(name)}"]`)
    );
    const labelOf = (r) => (r.closest("label")?.textContent ?? document.querySelector(`label[for="${CSS.escape(r.id)}"]`)?.textContent ?? r.value ?? "").replace(/\s+/g, " ").trim();
    const hit = match(radios, value, labelOf) ?? match(radios, value, (r) => r.value);
    if (!hit) return radios.map(labelOf);
    hit.click();
    return null;
  }
  async function fillCombobox(host, value) {
    host.scrollIntoView({ block: "center", behavior: "instant" });
    pointerClick(host);
    const listbox = await waitForListbox(host, 1500);
    const search = listbox?.querySelector("input") ?? (host.matches("input") ? host : null);
    if (search) {
      setNativeValue(search, value);
      fireInput(search, value);
      await sleep(250);
    }
    const scope = listbox ?? document;
    const options = Array.from(
      scope.querySelectorAll(
        '[role=option],li,[data-automation-id="promptOption"],[data-automation-id="menuItem"]'
      )
    ).filter((o) => (o.textContent ?? "").trim());
    const hit = match(options, value, (o) => (o.textContent ?? "").replace(/\s+/g, " ").trim());
    if (!hit) {
      if (search) {
        pressKey(search, "ArrowDown");
        pressKey(search, "Enter");
        await sleep(200);
        if (readValue(host)) return null;
      }
      pressKey(host, "Escape");
      return options.map((o) => (o.textContent ?? "").trim()).slice(0, 60);
    }
    pointerClick(hit);
    return null;
  }
  async function waitForListbox(host, timeoutMs) {
    const owned = host.getAttribute("aria-controls") ?? host.getAttribute("aria-owns");
    if (owned) {
      const el = document.getElementById(owned);
      if (el) return el;
    }
    return new Promise((resolve2) => {
      const found = document.querySelector("[role=listbox]");
      if (found) return resolve2(found);
      const observer = new MutationObserver(() => {
        const el = document.querySelector("[role=listbox]");
        if (el) {
          observer.disconnect();
          resolve2(el);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => {
        observer.disconnect();
        resolve2(document.querySelector("[role=listbox]"));
      }, timeoutMs);
    });
  }
  async function attachFile(input, file) {
    const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], file.name, { type: file.mime }));
    input.files = transfer.files;
    fire(input, "input");
    fire(input, "change");
    await sleep(1500);
    const stem = file.name.replace(/\.[^.]+$/, "");
    if (document.body.innerText.includes(stem)) return "filled";
    const native = input.getClientRects().length > 0 && getComputedStyle(input).opacity !== "0";
    return native && input.files?.[0]?.name === file.name ? "filled" : "unconfirmed";
  }
  function readValue(el) {
    if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.text.trim() ?? "";
    if (el instanceof HTMLInputElement) {
      if (el.type === "checkbox" || el.type === "radio") return el.checked ? "true" : "";
      if (el.type === "file") return el.files?.[0]?.name ?? "";
      return el.value;
    }
    if (el instanceof HTMLTextAreaElement) return el.value;
    if (el.hasAttribute("contenteditable")) return el.innerText;
    return el.innerText?.trim() ?? "";
  }
  async function fillOne(step) {
    const el = resolve(step.id);
    const base = { id: step.id, label: step.label ?? "", intended: step.answer ?? "" };
    if (!el) {
      return { ...base, status: "failed", observed: null, reason: "element-gone" };
    }
    if (step.type === "file") {
      if (!step.file) {
        return { ...base, status: "manual", observed: null, reason: "file-input" };
      }
      const attached = { ...base, intended: step.file.name };
      try {
        const status2 = await attachFile(el, step.file);
        return {
          ...attached,
          status: status2,
          observed: status2 === "filled" ? step.file.name : null,
          reason: status2 === "filled" ? "file-attached" : "check-the-upload"
        };
      } catch (error) {
        return {
          ...attached,
          status: "failed",
          observed: null,
          reason: String(error.message ?? error).slice(0, 120)
        };
      }
    }
    let optionsSeen = null;
    try {
      switch (step.type) {
        case "select":
          optionsSeen = await fillSelect(el, step.answer ?? "");
          break;
        case "radio":
          optionsSeen = fillRadio(el, step.answer ?? "");
          break;
        case "checkbox": {
          const input = el;
          if (input.checked !== Boolean(step.checked)) input.click();
          break;
        }
        case "combobox":
          optionsSeen = await fillCombobox(el, step.answer ?? "");
          break;
        case "richtext": {
          el.focus();
          const ok = document.execCommand("insertText", false, step.answer ?? "");
          if (!ok) {
            el.innerText = step.answer ?? "";
            fireInput(el, step.answer ?? "");
          }
          break;
        }
        default:
          await fillText(el, step.answer ?? "");
      }
    } catch (error) {
      return {
        ...base,
        status: "failed",
        observed: null,
        reason: String(error.message ?? error).slice(0, 120)
      };
    }
    if (optionsSeen) {
      return {
        ...base,
        status: "failed",
        observed: null,
        reason: "option-not-found",
        optionsSeen
      };
    }
    await sleep(150);
    const early = readValue(el);
    await sleep(850);
    const late = readValue(el);
    const wanted = step.type === "checkbox" ? step.checked ? "true" : "" : step.answer ?? "";
    const matches = (v) => step.type === "checkbox" ? v === wanted : normalise(v).includes(normalise(wanted).slice(0, 40)) || normalise(wanted).includes(normalise(v));
    let status = "failed";
    let reason;
    if (matches(late)) status = "filled";
    else if (matches(early)) {
      status = "reverted";
      reason = "reverted-by-app";
    }
    return { ...base, status, observed: late || null, reason };
  }
  async function fillAll(steps) {
    const results = [];
    for (const step of steps) {
      results.push(await fillOne(step));
      await sleep(GAP_MS);
    }
    return results;
  }
  async function readOptions(id) {
    const el = resolve(id);
    if (!el) return [];
    pointerClick(el);
    const listbox = await waitForListbox(el, 1200);
    const scope = listbox ?? document;
    const options = Array.from(scope.querySelectorAll("[role=option],li")).map((o) => (o.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
    pressKey(el, "Escape");
    return options.slice(0, 200);
  }
  var fill_default = defineUnlistedScript(() => {
    window.__raFill = { fillAll, readOptions };
  });

  // apps/extension/src/entrypoints/scan.ts
  var CANDIDATE_SELECTOR = [
    "input:not([type=hidden])",
    "textarea",
    "select",
    '[contenteditable=""]',
    "[contenteditable=true]",
    "[role=combobox]",
    "[role=radiogroup]",
    'button[aria-haspopup="listbox"]'
  ].join(",");
  var SKIP_INPUT_TYPES = /* @__PURE__ */ new Set(["submit", "button", "reset", "image"]);
  function* deepWalk(root, stats) {
    for (const el of Array.from(root.querySelectorAll("*"))) {
      yield el;
      const sr = el.shadowRoot;
      if (sr) {
        yield* deepWalk(sr, stats);
      } else if (el.shadowRoot === null && "attachShadow" in el) {
      }
    }
  }
  function visible(el) {
    const anyEl = el;
    if (typeof anyEl.checkVisibility === "function") {
      return anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    const style = getComputedStyle(anyEl);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return anyEl.offsetParent !== null || style.position === "fixed";
  }
  function ariaLabel(el) {
    const byIds = el.getAttribute("aria-labelledby");
    if (byIds) {
      const text = byIds.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "").join(" ").trim();
      if (text) return clean(text);
    }
    return clean(el.getAttribute("aria-label") ?? "");
  }
  function resolveLabel(el) {
    const aria = ariaLabel(el);
    if (aria) return aria;
    const id = el.getAttribute("id");
    if (id) {
      const escaped = (window.CSS?.escape ?? ((s) => s))(id);
      const forLabel = el.ownerDocument.querySelector(`label[for="${escaped}"]`);
      if (forLabel?.textContent?.trim()) return clean(forLabel.textContent);
    }
    const ancestorLabel = el.closest("label");
    if (ancestorLabel?.textContent?.trim()) {
      return textAround(el, ancestorLabel) || clean(ancestorLabel.textContent);
    }
    const beside = textAround(el);
    if (beside) return beside;
    const container = el.closest(
      "[data-automation-id],[class*=field],[class*=form-group],[class*=question]"
    );
    if (container) {
      const heading = container.querySelector("label,legend,h3,h4,[class*=label]");
      if (heading?.textContent?.trim()) return clean(heading.textContent);
    }
    if (isFileInput(el)) {
      const nearby = nearbyText(el);
      if (nearby) return nearby;
    }
    return clean(
      el.getAttribute("placeholder") ?? el.getAttribute("name") ?? el.getAttribute("data-automation-id") ?? ""
    );
  }
  var CONTROLS = 'input:not([type=hidden]),select,textarea,[contenteditable=""],[contenteditable=true]';
  function textAround(scope, limit = null) {
    const before = [];
    const after = [];
    let branch = scope;
    for (let depth = 0; depth < 6; depth++) {
      const parent = branch.parentElement;
      if (!parent || ownsOtherControl(parent, scope)) break;
      let passed = false;
      const here = [[], []];
      for (const node of Array.from(parent.childNodes)) {
        if (node === branch) passed = true;
        else here[passed ? 1 : 0].push(shownTextOf(node));
      }
      before.push(clean(here[0].join(" ")));
      after.push(clean(here[1].join(" ")));
      if (parent === limit) break;
      branch = parent;
    }
    return before.find(isWords) ?? after.find(isWords) ?? "";
  }
  function ownsOtherControl(ancestor, scope) {
    return Array.from(ancestor.querySelectorAll(CONTROLS)).some((c) => !scope.contains(c));
  }
  function shownTextOf(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    return node instanceof HTMLElement && visible(node) ? node.innerText : "";
  }
  function isWords(text) {
    return new RegExp("\\p{L}{2}", "u").test(text);
  }
  function groupLabel(el) {
    const legend = el.closest("fieldset")?.querySelector("legend")?.textContent;
    if (legend?.trim()) return clean(legend);
    const radiogroup = el.closest("[role=radiogroup]");
    const named = radiogroup ? ariaLabel(radiogroup) : "";
    if (named) return named;
    const root = el.getRootNode();
    const radios = Array.from(
      root.querySelectorAll(`input[type=${el.type}][name="${CSS.escape(el.name)}"]`)
    );
    let scope = el;
    while (scope.parentElement && !radios.every((r) => scope.contains(r))) {
      scope = scope.parentElement;
    }
    return textAround(scope) || clean(el.name);
  }
  function isGrouped(el) {
    if (!el.name) return false;
    const root = el.getRootNode();
    return root.querySelectorAll(`input[type=${el.type}][name="${CSS.escape(el.name)}"]`).length > 1;
  }
  function isFileInput(el) {
    return el instanceof HTMLInputElement && el.type === "file";
  }
  function nearbyText(el) {
    let node = el.parentElement;
    for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
      const text = clean(node.innerText ?? "");
      if (text) return text.slice(0, 120);
    }
    return "";
  }
  function uploadVisible(el) {
    let node = el.parentElement;
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      if (visible(node)) return true;
    }
    return false;
  }
  function resolveHelp(el) {
    const ids = el.getAttribute("aria-describedby");
    if (!ids) return "";
    return clean(
      ids.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "").join(" ")
    );
  }
  function clean(text) {
    return text.replace(/\s+/g, " ").replace(/[\s*✱∗＊]+$/u, "").trim().slice(0, 300);
  }
  function fieldType(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === "select") return "select";
    if (tag === "textarea") return "textarea";
    if (el.getAttribute("role") === "combobox" || el.getAttribute("aria-haspopup") === "listbox") {
      return "combobox";
    }
    if (el.hasAttribute("contenteditable")) return "richtext";
    if (el.getAttribute("role") === "radiogroup") return "radio";
    if (tag === "input") {
      const t = el.type;
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (["email", "tel", "url", "number", "date", "file"].includes(t)) return t;
      return "text";
    }
    return "unknown";
  }
  function optionsOf(el) {
    if (el instanceof HTMLSelectElement) {
      return {
        options: Array.from(el.options).filter((o) => o.value !== "" || o.text.trim() !== "").map((o) => ({ label: o.text.trim(), value: o.value })),
        unknown: false
      };
    }
    const owned = el.getAttribute("aria-controls") ?? el.getAttribute("aria-owns");
    if (owned) {
      const listbox = el.ownerDocument.getElementById(owned);
      const opts = listbox?.querySelectorAll("[role=option],li");
      if (opts?.length) {
        return {
          options: Array.from(opts).map((o) => ({
            label: clean(o.textContent ?? ""),
            value: ""
          })),
          unknown: false
        };
      }
    }
    return { options: [], unknown: fieldType(el) === "combobox" };
  }
  function scanFrame(frameKey) {
    const registry = window.__raRegistry ??= /* @__PURE__ */ new Map();
    registry.clear();
    const stats = { closed: 0 };
    const seen = /* @__PURE__ */ new Set();
    const radioGroups = /* @__PURE__ */ new Map();
    const fields = [];
    let index = 0;
    for (const el of deepWalk(document, stats)) {
      if (!el.matches(CANDIDATE_SELECTOR)) continue;
      if (seen.has(el)) continue;
      if (el.closest("[aria-hidden=true]")) continue;
      const input = el;
      if (input.disabled || input.readOnly) continue;
      if (el.tagName === "INPUT" && SKIP_INPUT_TYPES.has(input.type)) continue;
      if (!visible(el) && !(isFileInput(el) && uploadVisible(el))) continue;
      const type = fieldType(el);
      if (type === "radio" && el.tagName === "INPUT" && input.name) {
        const existing = radioGroups.get(input.name);
        const optionLabel = resolveLabel(el);
        if (existing) {
          existing.options.push({ label: optionLabel, value: input.value });
          continue;
        }
        const id2 = `${frameKey}:${index++}`;
        const field = {
          id: id2,
          type: "radio",
          label: groupLabel(input),
          help: resolveHelp(el),
          name: input.name,
          autocomplete: input.autocomplete ?? "",
          required: input.required,
          max_length: null,
          current_value: "",
          options: [{ label: optionLabel, value: input.value }],
          options_unknown: false,
          group: input.name,
          accept: ""
        };
        radioGroups.set(input.name, field);
        fields.push(field);
        registry.set(id2, el);
        el.setAttribute("data-ra-fid", id2);
        seen.add(el);
        continue;
      }
      const id = `${frameKey}:${index++}`;
      const { options, unknown } = optionsOf(el);
      const grouped = type === "checkbox" && isGrouped(input);
      fields.push({
        id,
        type,
        label: resolveLabel(el),
        help: resolveHelp(el) || (grouped ? groupLabel(input) : ""),
        // Greenhouse labels its resume and its cover letter upload alike
        // ("Attach") and names neither; only the id tells them apart.
        name: input.name || (isFileInput(el) ? el.id : ""),
        autocomplete: input.autocomplete ?? "",
        required: input.required || el.getAttribute("aria-required") === "true",
        max_length: input.maxLength && input.maxLength > 0 ? input.maxLength : null,
        current_value: typeof input.value === "string" ? input.value.slice(0, 200) : "",
        options,
        options_unknown: unknown,
        group: grouped ? input.name : "",
        accept: isFileInput(el) ? el.accept : ""
      });
      registry.set(id, el);
      el.setAttribute("data-ra-fid", id);
      seen.add(el);
    }
    const iframes = Array.from(document.querySelectorAll("iframe"));
    return {
      frameKey,
      url: location.href,
      fields,
      iframeCount: iframes.length,
      iframeSrcs: iframes.map((f) => f.src).filter(Boolean).slice(0, 20),
      closedShadowRoots: stats.closed
    };
  }
  function extractJob() {
    const jsonLd = findJobPosting();
    const description = jsonLd?.description ?? heuristicText() ?? shownText(document.body);
    return {
      url: location.href,
      title: jsonLd?.title ?? guessTitle(),
      company: guessCompany(jsonLd),
      location: guessLocation(jsonLd),
      description_text: tidy(description).slice(0, 4e4),
      json_ld: jsonLd,
      ats: detectAts()
    };
  }
  function findJobPosting() {
    for (const node of Array.from(
      document.querySelectorAll('script[type="application/ld+json"]')
    )) {
      try {
        const parsed = JSON.parse(node.textContent ?? "");
        const candidates = Array.isArray(parsed) ? parsed : [parsed, ...parsed["@graph"] ?? []];
        for (const entry of candidates) {
          if (entry && entry["@type"] === "JobPosting") return entry;
        }
      } catch {
      }
    }
    return null;
  }
  function heuristicText() {
    const el = document.querySelector(
      "[class*=job-description],[data-ui=job-description],[data-automation-id*=jobPostingDescription],#content,main,article"
    );
    const text = shownText(el);
    return text.length > 200 ? text : null;
  }
  function shownText(el) {
    return el && el.getClientRects().length > 0 ? el.innerText : "";
  }
  function guessTitle() {
    const h1 = document.querySelector("h1")?.textContent;
    return h1 ? clean(h1) : document.title || null;
  }
  function guessCompany(jsonLd) {
    const org = jsonLd?.hiringOrganization;
    if (org?.name) return org.name;
    const meta = document.querySelector('meta[property="og:site_name"]');
    return meta?.getAttribute("content") ?? null;
  }
  function guessLocation(jsonLd) {
    const loc = jsonLd?.jobLocation;
    const a = loc?.address;
    if (!a) return null;
    return [a.addressLocality, a.addressCountry].filter(Boolean).join(", ") || null;
  }
  function detectAts() {
    const host = location.hostname;
    const html = document.documentElement.innerHTML.slice(0, 6e4);
    if (host.includes("greenhouse.io") || html.includes("grnhse")) return "greenhouse";
    if (host.includes("lever.co")) return "lever";
    if (host.includes("myworkday")) return "workday";
    if (host.includes("ashbyhq.com")) return "ashby";
    if (host.includes("smartrecruiters")) return "smartrecruiters";
    if (host.includes("workable.com")) return "workable";
    if (host.includes("icims.com")) return "icims";
    if (host.includes("linkedin.com")) return "linkedin";
    return null;
  }
  function tidy(text) {
    return text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }
  var scan_default = defineUnlistedScript(() => {
    window.__raScan = { scanFrame, extractJob };
  });

  // apps/extension/src/page-engine.ts
  var PRESSABLE = "button,input:not([type=hidden]),select,textarea,a[role=button],[role=button],[role=radio],[role=checkbox],[role=combobox],[role=option]";
  var HUMAN_CHECK = ".g-recaptcha,.h-captcha,.cf-turnstile,[class*=captcha i],[id*=captcha i]";
  var squash = (text, max) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  function shown(el) {
    const box = el.getBoundingClientRect();
    return box.width > 3 && box.height > 3 && el.checkVisibility({ checkVisibilityCSS: true });
  }
  function questionOf(el) {
    const own = squash(el.innerText, 200);
    let node = el.parentElement;
    for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
      const text = squash(node.innerText, 260);
      if (text.length > own.length + 3) return text;
    }
    return "";
  }
  function elements() {
    document.querySelectorAll("[data-ra-el]").forEach((el) => el.removeAttribute("data-ra-el"));
    return Array.from(document.querySelectorAll(PRESSABLE)).filter((el) => shown(el) && !el.closest(HUMAN_CHECK)).slice(0, 140).map((el, n) => {
      el.setAttribute("data-ra-el", String(n));
      const input = el;
      return {
        n,
        kind: el.getAttribute("role") ?? (el.tagName === "INPUT" ? `input:${input.type}` : el.tagName.toLowerCase()),
        text: squash(el.getAttribute("aria-label") || el.innerText || input.placeholder, 90),
        value: input.type === "checkbox" || input.type === "radio" ? String(input.checked) : squash(input.value, 60),
        pressed: el.getAttribute("aria-pressed") ?? el.getAttribute("aria-checked") ?? "",
        question: questionOf(el),
        invalid: el.getAttribute("aria-invalid") === "true" || el.matches(":user-invalid")
      };
    });
  }
  function problems() {
    const found = /* @__PURE__ */ new Set();
    for (const el of document.querySelectorAll("[role=alert],[class*=error i],[id*=error i],[aria-invalid=true],:user-invalid")) {
      if (!shown(el) || el.closest(HUMAN_CHECK) || el.matches("form,body,main")) continue;
      const text = squash(el.innerText, 160) || squash(questionOf(el), 160);
      if (text) found.add(text);
    }
    return [...found].slice(0, 12);
  }
  var SENT = /thank(s| you)( so much)? for (applying|your (application|interest|submission))|application (has been |was )?(successfully )?(submitted|received|sent)|successfully (submitted|applied)|(we('ve| have)|we) received your application/i;
  function sent() {
    return SENT.test(document.body?.innerText ?? "") || /\/(confirmation|thanks|thank-you|success)\b/i.test(location.pathname);
  }
  function checkPassed() {
    return Array.from(
      document.querySelectorAll(
        "[name=g-recaptcha-response],[name=h-captcha-response],[name=cf-turnstile-response]"
      )
    ).some((el) => el.value);
  }
  window.__phoenix = {
    scanFrame,
    fillAll,
    elements,
    problems,
    sent,
    checkPassed
  };
})();
