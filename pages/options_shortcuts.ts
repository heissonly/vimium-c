import { $, nextTick_, prevent_ } from "./async_bg"
import { Option_ } from "./options_base"
import { saveBtn_, savedStatus_ } from "./options_defs"

interface SiteShortcutRule {
  reuse?: boolean
  reload?: boolean
  focus?: boolean
}

interface ParsedEngine {
  keyword: string
  aliases: string[]
  searchUrl: string
  blankUrl: string
  label: string
  lineIndex: number
}

interface ParsedShortcut {
  trigger: string
  keyword: string
  searchUrl: string
  blankUrl: string
  label: string
  hasMapping: boolean
  hasEngine: boolean
}

const parseRulesJson = (raw: string): Dict<SiteShortcutRule> => {
  const out: Dict<SiteShortcutRule> = Object.create(null)
  if (!raw || !raw.trim()) { return out }
  try {
    const parsed = JSON.parse(raw) as Dict<SiteShortcutRule> | null
    if (parsed && typeof parsed === "object") {
      for (const k in parsed) {
        const v = parsed[k]
        if (v && typeof v === "object") {
          out[k] = {
            reuse: !!v.reuse,
            reload: !!v.reload,
            focus: typeof v.focus === "boolean" ? v.focus : undefined
          }
        }
      }
    }
  } catch { /* ignore */ }
  return out
}

const serializeRulesJson = (rules: Dict<SiteShortcutRule>): string => {
  const clean: Dict<SiteShortcutRule> = Object.create(null)
  const keys = Object.keys(rules).sort()
  for (const k of keys) {
    const r = rules[k]
    if (!r) { continue }
    const entry: SiteShortcutRule = {}
    if (r.reuse) { entry.reuse = true }
    if (r.reuse && r.reload) { entry.reload = true }
    if (typeof r.focus === "boolean") { entry.focus = r.focus }
    if (entry.reuse || entry.reload || typeof entry.focus === "boolean") {
      clean[k] = entry
    }
  }
  return Object.keys(clean).length ? JSON.stringify(clean) : ""
}

const parseSearchEnginesText = (text: string): Map<string, ParsedEngine> => {
  const map = new Map<string, ParsedEngine>()
  const lines = text.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line || line.startsWith("#")) { continue }
    const colon = line.indexOf(":")
    if (colon <= 0) { continue }
    const left = line.slice(0, colon).trim()
    const right = line.slice(colon + 1).trim()
    if (!left || !right || left.includes(" ")) { continue }
    const aliases = left.split("|").map(s => s.trim()).filter(Boolean)
    if (!aliases.length) { continue }
    const tokens = right.split(<RegExpOne> /\s+/)
    const searchUrl = tokens[0] || ""
    let blankUrl = ""
    const labelParts: string[] = []
    for (let j = 1; j < tokens.length; j++) {
      const tok = tokens[j]
      if (!blankUrl && tok.startsWith("blank=")) {
        blankUrl = tok.slice(6)
      } else {
        labelParts.push(tok)
      }
    }
    let label = labelParts.join(" ").trim()
    if (label.startsWith("#")) { label = label.slice(1).trim() }
    const entry: ParsedEngine = {
      keyword: aliases[0],
      aliases,
      searchUrl,
      blankUrl,
      label,
      lineIndex: i
    }
    for (const alias of aliases) {
      if (!map.has(alias)) { map.set(alias, entry) }
    }
  }
  return map
}

const parseKeyMappingsTriggers = (text: string): Array<{ trigger: string; keyword: string; comment: string }> => {
  const list: Array<{ trigger: string; keyword: string; comment: string }> = []
  const seen: Dict<1> = Object.create(null)
  const lines = text.split("\n")
  const openRe = <RegExpOne> /^run\s+<v-open>(\S+)\s+o2\?:<v-ask>\S+\s+(\S+)(?:\s+#\s*(.*))?$/
  const askRe = <RegExpOne> /^run\s+<v-ask>(\S+)\s+Vomnibar\.activateInNewTab\s+.*keyword="([^"]+)"(?:\s+[^#]*)?(?:#\s*(.*))?$/
  const openKeywords = new Map<string, { keyword: string; comment: string }>()
  const askKeywords = new Map<string, { keyword: string; comment: string }>()
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) { continue }
    let m = openRe.exec(line)
    if (m) {
      openKeywords.set(m[1], { keyword: m[2], comment: (m[3] || "").trim() })
      continue
    }
    m = askRe.exec(line)
    if (m) {
      askKeywords.set(m[1], { keyword: m[2], comment: (m[3] || "").trim() })
    }
  }
  openKeywords.forEach((info, trigger) => {
    const ask = askKeywords.get(trigger)
    const kw = ask && ask.keyword !== info.keyword ? ask.keyword : info.keyword
    seen[trigger] = 1
    list.push({ trigger, keyword: kw, comment: info.comment || (ask ? ask.comment : "") })
  })
  askKeywords.forEach((info, trigger) => {
    if (!seen[trigger]) {
      list.push({ trigger, keyword: info.keyword, comment: info.comment })
    }
  })
  return list
}

const buildEngineLine = (keyword: string, searchUrl: string, blankUrl: string, label: string): string => {
  const urlPart = searchUrl.trim() || blankUrl.trim()
  const parts = [`${keyword.trim()}: ${urlPart}`]
  if (blankUrl.trim() && blankUrl.trim() !== urlPart) {
    parts.push(`blank=${blankUrl.trim()}`)
  }
  if (label.trim()) {
    parts.push(`#${label.trim()}`)
  }
  return parts.join(" ")
}

const upsertEngineInText = (text: string, oldKeyword: string, newKeyword: string
    , searchUrl: string, blankUrl: string, label: string): string => {
  const newLine = buildEngineLine(newKeyword, searchUrl, blankUrl, label)
  const lines = text.split("\n")
  let replaced = false
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed || trimmed.startsWith("#")) { continue }
    const colon = trimmed.indexOf(":")
    if (colon <= 0) { continue }
    const aliases = trimmed.slice(0, colon).trim().split("|").map(s => s.trim())
    if (aliases.includes(oldKeyword) || aliases.includes(newKeyword)) {
      if (!replaced) {
        lines[i] = newLine
        replaced = true
      }
    }
  }
  if (!replaced) {
    if (lines.length && lines[lines.length - 1].trim() !== "") { lines.push("") }
    lines.push(newLine)
  }
  return lines.join("\n")
}

const removeEngineFromText = (text: string, keyword: string): string => {
  const lines = text.split("\n")
  const out = lines.filter(raw => {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith("#")) { return true }
    const colon = trimmed.indexOf(":")
    if (colon <= 0) { return true }
    const aliases = trimmed.slice(0, colon).trim().split("|").map(s => s.trim())
    return !aliases.includes(keyword)
  })
  return out.join("\n")
}

const escapeRe = (s: string): string => s.replace(<RegExpG> /[.*+?^${}()|[\]\\]/g, "\\$&")

const upsertKeyMappingInText = (text: string, oldTrigger: string, newTrigger: string
    , keyword: string, label: string): string => {
  const comment = label.trim() ? `     #${label.trim()}` : ""
  const openLine = `run <v-open>${newTrigger} o2?:<v-ask>${newTrigger} ${keyword}${comment}`
  const homeLine = `run <v-home>${newTrigger} autoOpen#homeOnly&copied=false&keyword="${keyword}"`
  const askLine = `run <v-ask>${newTrigger} Vomnibar.activateInNewTab keyword="${keyword}" engines="search"${comment}`

  let lines = text.split("\n")
  const matchTrig = oldTrigger ? `(?:${escapeRe(oldTrigger)}|${escapeRe(newTrigger)})` : escapeRe(newTrigger)
  const openRe = new RegExp(`^\\s*run\\s+<v-open>${matchTrig}\\s+`)
  const homeRe = new RegExp(`^\\s*run\\s+<v-home>${matchTrig}\\s+`)
  const askRe = new RegExp(`^\\s*run\\s+<v-ask>${matchTrig}\\s+`)

  let replacedOpen = false, replacedHome = false, replacedAsk = false
  let lastOpenIdx = -1, lastHomeIdx = -1, lastAskIdx = -1

  lines = lines.filter((line, idx) => {
    if (openRe.test(line)) {
      if (!replacedOpen) { replacedOpen = true; lastOpenIdx = idx; return true }
      return false
    }
    if (homeRe.test(line)) {
      if (!replacedHome) { replacedHome = true; lastHomeIdx = idx; return true }
      return false
    }
    if (askRe.test(line)) {
      if (!replacedAsk) { replacedAsk = true; lastAskIdx = idx; return true }
      return false
    }
    return true
  })

  if (replacedOpen) {
    const idx = lines.findIndex(l => openRe.test(l))
    if (idx >= 0) { lines[idx] = openLine }
  }
  if (replacedHome) {
    const idx = lines.findIndex(l => homeRe.test(l))
    if (idx >= 0) { lines[idx] = homeLine }
  }
  if (replacedAsk) {
    const idx = lines.findIndex(l => askRe.test(l))
    if (idx >= 0) { lines[idx] = askLine }
  }

  const insertAfterLast = (prefix: string, newLine: string): void => {
    let last = -1
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim().startsWith(prefix)) { last = i }
    }
    if (last >= 0) {
      lines.splice(last + 1, 0, newLine)
    } else {
      lines.push(newLine)
    }
  }

  if (!replacedOpen) { insertAfterLast("run <v-open>", openLine) }
  if (!replacedHome) { insertAfterLast("run <v-home>", homeLine) }
  if (!replacedAsk) { insertAfterLast("run <v-ask>", askLine) }
  void lastOpenIdx; void lastHomeIdx; void lastAskIdx
  return lines.join("\n")
}

const removeKeyMappingFromText = (text: string, trigger: string): string => {
  if (!trigger) { return text }
  const t = escapeRe(trigger)
  const re = new RegExp(`^\\s*run\\s+<(?:v-open|v-home|v-ask)>${t}\\s+`)
  return text.split("\n").filter(line => !re.test(line)).join("\n")
}

const initSiteShortcutManager = (): void => {
  const root = $<HTMLElement>("#siteShortcutManager")
  if (!root) { return }
  const tbody = $<HTMLTableSectionElement>("#ssTableBody")
  const searchInput = $<HTMLInputElement>("#ssSearch")
  const addBtn = $<HTMLButtonElement>("#ssAddBtn")
  const resetReuseBtn = $<HTMLButtonElement>("#ssResetReuseBtn")
  const autoResizeLink = $<HTMLAnchorElement>("#ssAutoResize")
  const tableWrap = $<HTMLElement>(".ss-table-wrap")
  const statusEl = $<HTMLElement>("#ssStatus")
  const countEl = $<HTMLElement>("#ssCount")
  const formEl = $<HTMLElement>("#ssForm")
  const formTitleEl = $<HTMLElement>("#ssFormTitle")
  const fTrigger = $<HTMLInputElement>("#ssTrigger")
  const fKeyword = $<HTMLInputElement>("#ssKeyword")
  const fLabel = $<HTMLInputElement>("#ssLabel")
  const fSearchUrl = $<HTMLInputElement>("#ssSearchUrl")
  const fBlankUrl = $<HTMLInputElement>("#ssBlankUrl")
  const fReuse = $<HTMLInputElement>("#ssReuse")
  const fReload = $<HTMLInputElement>("#ssReload")
  const fFocus = $<HTMLInputElement>("#ssFocus")
  const fSave = $<HTMLButtonElement>("#ssFormSave")
  const fCancel = $<HTMLButtonElement>("#ssFormCancel")
  const fError = $<HTMLElement>("#ssFormError")

  let editingOriginal: { trigger: string; keyword: string } | null = null
  let statusTimer = 0

  const setStatus = (msg: string, isError?: boolean): void => {
    statusEl.textContent = msg
    statusEl.classList.toggle("ss-err", !!isError)
    statusEl.classList.toggle("ss-ok", !isError && !!msg)
    if (statusTimer) { clearTimeout(statusTimer) }
    if (msg && !isError) {
      statusTimer = setTimeout(() => { statusEl.textContent = ""; statusEl.classList.remove("ss-ok") }, 2500)
    }
  }

  const getGlobalFocus = (): boolean => {
    const el = $<HTMLInputElement>("#siteShortcutFocusHome")
    return el ? el.checked : true
  }

  const getOption = (name: "keyMappings" | "searchEngines" | "siteShortcutRules") =>
      (Option_.all_ as Dict<Option_<any>>)[name]

  const saveManagedOptions = async (names: Array<"keyMappings" | "searchEngines" | "siteShortcutRules">): Promise<void> => {
    setStatus("Kaydediliyor...")
    try {
      for (const name of names) {
        const opt = getOption(name)
        if (opt) {
          opt.onUpdated_()
          if (!opt.saved_) {
            await opt.save_()
          }
        }
      }
      if (!Option_.needSaveOptions_()) {
        saveBtn_.disabled = true
        savedStatus_(false)
        window.onbeforeunload = null as never
      }
      setStatus("Otomatik kaydedildi ✓")
    } catch {
      setStatus("Kaydetme hatası!", true)
    }
  }

  const collectItems = (): ParsedShortcut[] => {
    const kmEl = $<HTMLTextAreaElement>("#keyMappings")
    const seEl = $<HTMLTextAreaElement>("#searchEngines")
    const engines = parseSearchEnginesText(seEl ? seEl.value : "")
    const triggers = parseKeyMappingsTriggers(kmEl ? kmEl.value : "")
    const usedKeywords: Dict<1> = Object.create(null)
    const items: ParsedShortcut[] = []

    for (const t of triggers) {
      const eng = engines.get(t.keyword)
      usedKeywords[t.keyword] = 1
      if (eng) {
        for (const a of eng.aliases) { usedKeywords[a] = 1 }
      }
      items.push({
        trigger: t.trigger,
        keyword: t.keyword,
        searchUrl: eng ? eng.searchUrl : "",
        blankUrl: eng ? eng.blankUrl : "",
        label: t.comment || (eng ? eng.label : ""),
        hasMapping: true,
        hasEngine: !!eng
      })
    }

    const seenEngineLines: Dict<1> = Object.create(null)
    engines.forEach(eng => {
      const key = "" + eng.lineIndex
      if (seenEngineLines[key]) { return }
      seenEngineLines[key] = 1
      if (eng.aliases.some(a => !!usedKeywords[a])) { return }
      items.push({
        trigger: "",
        keyword: eng.keyword,
        searchUrl: eng.searchUrl,
        blankUrl: eng.blankUrl,
        label: eng.label,
        hasMapping: false,
        hasEngine: true
      })
    })
    return items
  }

  const updateRule = (keyword: string, patch: Partial<SiteShortcutRule>, rerender?: boolean): void => {
    const rulesEl = $<HTMLTextAreaElement>("#siteShortcutRules")
    if (!rulesEl) { return }
    const rules = parseRulesJson(rulesEl.value)
    const prev = rules[keyword] || {}
    const next: SiteShortcutRule = {
      reuse: patch.reuse !== undefined ? patch.reuse : !!prev.reuse,
      reload: patch.reload !== undefined ? patch.reload : !!prev.reload,
      focus: patch.focus !== undefined ? patch.focus : prev.focus
    }
    if (!next.reuse) { next.reload = false }
    rules[keyword] = next
    rulesEl.value = serializeRulesJson(rules)
    void saveManagedOptions(["siteShortcutRules"])
    if (rerender) { render() }
  }

  const openForm = (item: ParsedShortcut | null): void => {
    fError.textContent = ""
    const rulesEl = $<HTMLTextAreaElement>("#siteShortcutRules")
    const rules = parseRulesJson(rulesEl ? rulesEl.value : "")
    if (item) {
      editingOriginal = { trigger: item.trigger, keyword: item.keyword }
      formTitleEl.textContent = `Kısayolu Düzenle (${item.keyword})`
      fTrigger.value = item.trigger
      fKeyword.value = item.keyword
      fLabel.value = item.label
      fSearchUrl.value = item.searchUrl
      fBlankUrl.value = item.blankUrl
      const r = rules[item.keyword]
      fReuse.checked = !!(r && r.reuse)
      fReload.checked = !!(r && r.reuse && r.reload)
      fReload.disabled = !fReuse.checked
      fFocus.checked = r && typeof r.focus === "boolean" ? r.focus : getGlobalFocus()
    } else {
      editingOriginal = null
      formTitleEl.textContent = "Yeni Site Kısayolu Ekle"
      fTrigger.value = ""
      fKeyword.value = ""
      fLabel.value = ""
      fSearchUrl.value = ""
      fBlankUrl.value = ""
      fReuse.checked = false
      fReload.checked = false
      fReload.disabled = true
      fFocus.checked = getGlobalFocus()
    }
    formEl.hidden = false
    fTrigger.focus()
  }

  const closeForm = (): void => {
    formEl.hidden = true
    editingOriginal = null
    fError.textContent = ""
  }

  fReuse.onchange = (): void => {
    fReload.disabled = !fReuse.checked
    if (!fReuse.checked) { fReload.checked = false }
  }

  let keywordTouched = false
  fTrigger.oninput = (): void => {
    if (!editingOriginal && !keywordTouched) {
      fKeyword.value = fTrigger.value.trim()
    }
  }
  fKeyword.oninput = (): void => {
    keywordTouched = !!fKeyword.value.trim()
  }

  addBtn.onclick = (): void => {
    keywordTouched = false
    openForm(null)
  }

  fCancel.onclick = closeForm

  fSave.onclick = (): void => {
    const trigger = fTrigger.value.trim()
    const keyword = (fKeyword.value.trim() || trigger)
    const label = fLabel.value.trim()
    const searchUrl = fSearchUrl.value.trim()
    const blankUrl = fBlankUrl.value.trim()
    if (!keyword || (<RegExpOne> /\s/).test(keyword)) {
      fError.textContent = "Kod (keyword) boş olamaz ve boşluk içeremez."
      return
    }
    if (trigger && (<RegExpOne> /\s/).test(trigger)) {
      fError.textContent = "Tetikleyici boşluk içeremez."
      return
    }
    if (!searchUrl && !blankUrl) {
      fError.textContent = "En az bir Arama URL veya Ana Sayfa URL girmelisin."
      return
    }
    const seEl = $<HTMLTextAreaElement>("#searchEngines")
    const kmEl = $<HTMLTextAreaElement>("#keyMappings")
    const rulesEl = $<HTMLTextAreaElement>("#siteShortcutRules")
    if (!seEl || !kmEl || !rulesEl) { return }

    const oldKw = editingOriginal ? editingOriginal.keyword : keyword
    const oldTrig = editingOriginal ? editingOriginal.trigger : trigger
    seEl.value = upsertEngineInText(seEl.value, oldKw, keyword, searchUrl, blankUrl, label)
    if (trigger) {
      kmEl.value = upsertKeyMappingInText(kmEl.value, oldTrig, trigger, keyword, label)
    } else if (oldTrig) {
      kmEl.value = removeKeyMappingFromText(kmEl.value, oldTrig)
    }

    const rules = parseRulesJson(rulesEl.value)
    if (editingOriginal && editingOriginal.keyword !== keyword) {
      delete rules[editingOriginal.keyword]
    }
    rules[keyword] = {
      reuse: fReuse.checked,
      reload: fReuse.checked && fReload.checked,
      focus: fFocus.checked
    }
    rulesEl.value = serializeRulesJson(rules)
    closeForm()
    void saveManagedOptions(["searchEngines", "keyMappings", "siteShortcutRules"])
    render()
  }

  resetReuseBtn.onclick = (): void => {
    const rulesEl = $<HTMLTextAreaElement>("#siteShortcutRules")
    if (!rulesEl) { return }
    const rules = parseRulesJson(rulesEl.value)
    for (const k in rules) {
      if (rules[k]) {
        rules[k]!.reuse = false
        rules[k]!.reload = false
      }
    }
    rulesEl.value = serializeRulesJson(rules)
    void saveManagedOptions(["siteShortcutRules"])
    render()
  }

  const render = (): void => {
    const items = collectItems()
    const rulesEl = $<HTMLTextAreaElement>("#siteShortcutRules")
    const rules = parseRulesJson(rulesEl ? rulesEl.value : "")
    const globalFocus = getGlobalFocus()
    const query = (searchInput.value || "").trim().toLowerCase()
    const filtered = query ? items.filter(it =>
      it.trigger.toLowerCase().includes(query)
      || it.keyword.toLowerCase().includes(query)
      || it.label.toLowerCase().includes(query)
      || it.searchUrl.toLowerCase().includes(query)
      || it.blankUrl.toLowerCase().includes(query)
    ) : items

    countEl.textContent = `${filtered.length} / ${items.length}`
    tbody.textContent = ""

    for (const item of filtered) {
      const tr = document.createElement("tr")
      const rule = rules[item.keyword]
      const isReuse = !!(rule && rule.reuse)
      const isReload = !!(rule && rule.reuse && rule.reload)
      const isFocus = rule && typeof rule.focus === "boolean" ? rule.focus : globalFocus

      const tdTrig = document.createElement("td")
      tdTrig.className = "ss-col-trig"
      if (item.trigger) {
        const kbd = document.createElement("kbd")
        kbd.textContent = item.trigger
        tdTrig.appendChild(kbd)
      } else {
        tdTrig.textContent = "—"
      }

      const tdKw = document.createElement("td")
      tdKw.className = "ss-col-kw"
      const code = document.createElement("code")
      code.textContent = item.keyword
      tdKw.appendChild(code)

      const tdSite = document.createElement("td")
      tdSite.className = "ss-col-site"
      const titleDiv = document.createElement("div")
      titleDiv.className = "ss-site-name"
      titleDiv.textContent = item.label || item.keyword
      const urlDiv = document.createElement("div")
      urlDiv.className = "ss-site-url"
      const shownUrl = item.blankUrl || item.searchUrl
      urlDiv.textContent = shownUrl
      urlDiv.title = [item.searchUrl ? `Arama: ${item.searchUrl}` : "", item.blankUrl ? `Ana sayfa: ${item.blankUrl}` : ""]
          .filter(Boolean).join("\n")
      tdSite.appendChild(titleDiv)
      tdSite.appendChild(urlDiv)

      const makeCheckTd = (checked: boolean, disabled: boolean, title: string, onChange: (val: boolean) => void) => {
        const td = document.createElement("td")
        td.className = "ss-col-chk"
        const cb = document.createElement("input")
        cb.type = "checkbox"
        cb.checked = checked
        cb.disabled = disabled
        cb.title = title
        cb.onchange = (): void => { onChange(cb.checked) }
        td.appendChild(cb)
        return td
      }

      let reloadCb!: HTMLInputElement
      const tdReuse = makeCheckTd(isReuse, false, "Space ile açık sekmeye geç (Shift+Space her zaman yeni sekme)", (val) => {
        reloadCb.disabled = !val
        if (!val) { reloadCb.checked = false }
        updateRule(item.keyword, { reuse: val, reload: val ? reloadCb.checked : false }, false)
      })
      const tdReload = makeCheckTd(isReload, !isReuse, "Açık sekmeye geçince sayfayı yenile / ana sayfaya git", (val) => {
        updateRule(item.keyword, { reuse: true, reload: val }, false)
      })
      reloadCb = tdReload.firstChild as HTMLInputElement
      const tdFocus = makeCheckTd(isFocus, false, "Ana sayfa açılınca arama kutusuna odaklan", (val) => {
        updateRule(item.keyword, { focus: val }, false)
      })

      const tdAct = document.createElement("td")
      tdAct.className = "ss-col-act"
      const editBtn = document.createElement("button")
      editBtn.type = "button"
      editBtn.className = "ss-btn"
      editBtn.textContent = "Düzenle"
      editBtn.onclick = (): void => { openForm(item) }

      const delBtn = document.createElement("button")
      delBtn.type = "button"
      delBtn.className = "ss-btn ss-btn-del"
      delBtn.textContent = "Sil"
      delBtn.onclick = (): void => {
        const seEl = $<HTMLTextAreaElement>("#searchEngines")
        const kmEl = $<HTMLTextAreaElement>("#keyMappings")
        const rEl = $<HTMLTextAreaElement>("#siteShortcutRules")
        if (!seEl || !kmEl || !rEl) { return }
        if (item.hasEngine) { seEl.value = removeEngineFromText(seEl.value, item.keyword) }
        if (item.hasMapping) { kmEl.value = removeKeyMappingFromText(kmEl.value, item.trigger) }
        const r = parseRulesJson(rEl.value)
        delete r[item.keyword]
        rEl.value = serializeRulesJson(r)
        void saveManagedOptions(["searchEngines", "keyMappings", "siteShortcutRules"])
        render()
      }

      tdAct.appendChild(editBtn)
      tdAct.appendChild(delBtn)

      tr.appendChild(tdTrig)
      tr.appendChild(tdKw)
      tr.appendChild(tdSite)
      tr.appendChild(tdReuse)
      tr.appendChild(tdReload)
      tr.appendChild(tdFocus)
      tr.appendChild(tdAct)
      tbody.appendChild(tr)
    }
  }

  if (autoResizeLink && tableWrap) {
    const toggleExpand = (): void => {
      tableWrap.classList.toggle("ss-expanded")
    }
    autoResizeLink.onclick = (e): void => { prevent_(e as EventToPrevent); toggleExpand() }
    autoResizeLink.onkeydown = (e): void => {
      if (e.key === "Enter" || e.key === " ") { prevent_(e as KeyboardEventToPrevent); toggleExpand() }
    }
  }

  searchInput.oninput = render

  const hookRefresh = (id: string): void => {
    const el = $<HTMLElement>("#" + id)
    if (el) {
      el.addEventListener("change", render)
    }
  }
  hookRefresh("keyMappings")
  hookRefresh("searchEngines")
  hookRefresh("siteShortcutRules")
  hookRefresh("siteShortcutFocusHome")

  // Re-render once Vimium C finishes populating options from storage
  const waitAndRender = (tries: number): void => {
    const seEl = $<HTMLTextAreaElement>("#searchEngines")
    if (seEl && seEl.value.trim()) {
      render()
    } else if (tries > 0) {
      setTimeout(() => waitAndRender(tries - 1), 150)
    } else {
      render()
    }
  }
  nextTick_(() => waitAndRender(20))
}

initSiteShortcutManager()
