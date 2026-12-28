import { $, post_ } from "./async_bg"
import { kPgReq } from "../background/page_messages"

interface SiteShortcutRule {
  reuse?: boolean
  reload?: boolean
  focus?: boolean
  exact?: boolean
}

interface ParsedEngine {
  keyword: string
  aliases: string[]
  searchUrl: string
  blankUrl: string
  label: string
  category: string
  lineIndex: number
}

type ShortcutKind = "engine" | "direct-url" | "vomnibar-cmd" | "action"

interface ShortcutItem {
  kind: ShortcutKind
  trigger: string
  keyword: string
  searchUrl: string
  blankUrl: string
  rawCommand: string
  label: string
  category: string
  hasMapping: boolean
  hasEngine: boolean
}

const STORE_FAVS = "vcMapFavs_v1"
const STORE_CAT_ORDER = "vcMapCatOrder_v1"
const STORE_ROW_ORDER = "vcMapRowOrder_v1"
const STORE_CAT_OVERRIDES = "vcMapCatOverrides_v1"
const DEFAULT_FAVS = ["gg", "ww", "yy", "tr", "aa", "map", "rt", "rh"]

const loadJson = <T> (key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key)
    if (raw) { return JSON.parse(raw) as T }
  } catch { /* ignore */ }
  return fallback
}
const saveJson = (key: string, val: unknown): void => {
  try { localStorage.setItem(key, JSON.stringify(val)) } catch { /* ignore */ }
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
            exact: !!v.exact,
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
  for (const k of Object.keys(rules).sort()) {
    const r = rules[k]
    if (!r) { continue }
    const entry: SiteShortcutRule = {}
    if (r.reuse) { entry.reuse = true }
    if (r.reuse && r.reload) { entry.reload = true }
    if (r.reuse && r.exact) { entry.exact = true }
    if (typeof r.focus === "boolean") { entry.focus = r.focus }
    if (entry.reuse || entry.reload || typeof entry.focus === "boolean") {
      clean[k] = entry
    }
  }
  return Object.keys(clean).length ? JSON.stringify(clean) : ""
}

const inferCategory = (urlOrCmd: string, trigger: string): string => {
  const s = (urlOrCmd || "").toLowerCase()
  if (s.includes("ra2.com") || s.includes(":8766") || s.includes(":8768") || trigger === "r") {
    return "Games / RA2"
  }
  if (s.startsWith("chrome://") || s.startsWith("chrome-extension://")) {
    return "Browser & Vimium"
  }
  if (s.includes("focusinput")) {
    return "Sayfa & Araçlar"
  }
  if (s.includes("youtube.com")) { return "YouTube" }
  if (s.includes("amazon.")) { return "Amazon" }
  if (s.includes("google.")) { return "Google" }
  if (s.includes("chatgpt.com")) { return "ChatGPT" }
  return "Doğrudan Kısayollar"
}

const inferLabelFromUrl = (rawUrl: string, fallback: string): string => {
  const u = rawUrl.trim()
  const ra2m = (<RegExpOne> /ra2\.com\/user\/([^/?#]+)/i).exec(u)
  if (ra2m && ra2m[1]) { return `RA2 · ${ra2m[1]}` }
  if (u.includes(":8766/progress") || u.includes(":8768/")) { return "RA2 Match Tracker" }
  if (u.includes("ra2.com/user/")) { return "RA2 Oyuncu Yer İmleri" }
  return fallback
}

const parseSearchEnginesWithCats = (text: string): Map<string, ParsedEngine> => {
  const map = new Map<string, ParsedEngine>()
  const lines = text.split("\n")
  let currentCat = "Genel"
  const catRe = <RegExpOne> /^#\s*=+\s*(.+?)\s*=*\s*$/
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) { continue }
    if (line.startsWith("#")) {
      const m = catRe.exec(line)
      if (m && m[1]) { currentCat = m[1].trim() }
      continue
    }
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
      category: currentCat,
      lineIndex: i
    }
    for (const alias of aliases) {
      if (!map.has(alias)) { map.set(alias, entry) }
    }
  }
  return map
}

interface ParsedTriggerEntry {
  kind: ShortcutKind
  trigger: string
  keyword: string
  directUrl: string
  directReuse?: boolean
  directReload?: boolean
  rawCommand: string
  comment: string
  category?: string
}

const parseKeyMappingsTriggers = (text: string): ParsedTriggerEntry[] => {
  const list: ParsedTriggerEntry[] = []
  const seen: Dict<1> = Object.create(null)
  const lines = text.split("\n")
  const catRe = <RegExpOne> /^#\s*=+\s*(.+?)\s*=*\s*$/
  const openO2Re = <RegExpOne> /^run\s+<v-open>(\S+)\s+o2\?:<v-ask>\S+\s+(\S+)(?:\s+#\s*(.*))?$/
  const askKwRe = <RegExpOne> /^run\s+<v-ask>(\S+)\s+Vomnibar\.activateInNewTab\s+.*keyword="([^"]+)"(?:\s+[^#]*)?(?:#\s*(.*))?$/
  const openGenericRe = <RegExpOne> /^run\s+<v-open>(\S+)\s+(.+)$/
  const openUrlRe = <RegExpOne> /^openUrl\s+.*url="([^"]+)"/
  const vomnibarQueryRe = <RegExpOne> /^Vomnibar\.\S+\s+.*query="([^"]+)"/

  const openMap = new Map<string, ParsedTriggerEntry>()
  const askKwMap = new Map<string, { keyword: string; comment: string; category: string }>()
  let currentCat = ""

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) { continue }
    if (line.startsWith("#")) {
      const cm = catRe.exec(line)
      if (cm && cm[1]) { currentCat = cm[1].trim() }
      continue
    }
    let m = openO2Re.exec(line)
    if (m) {
      openMap.set(m[1], {
        kind: "engine",
        trigger: m[1],
        keyword: m[2],
        directUrl: "",
        rawCommand: "",
        comment: (m[3] || "").trim(),
        category: currentCat
      })
      continue
    }
    m = askKwRe.exec(line)
    if (m) {
      askKwMap.set(m[1], { keyword: m[2], comment: (m[3] || "").trim(), category: currentCat })
      continue
    }
    m = openGenericRe.exec(line)
    if (m) {
      const trigger = m[1]
      const body = m[2].trim()
      let cmdPart = body, comment = ""
      const hashIdx = body.indexOf(" #")
      if (hashIdx > 0) {
        cmdPart = body.slice(0, hashIdx).trim()
        comment = body.slice(hashIdx + 2).trim()
      }
      const um = openUrlRe.exec(cmdPart)
      if (um && um[1]) {
        openMap.set(trigger, {
          kind: "direct-url",
          trigger,
          keyword: trigger,
          directUrl: um[1],
          directReuse: cmdPart.includes("reuseSite=true"),
          directReload: cmdPart.includes("reloadSite=true"),
          rawCommand: cmdPart,
          comment,
          category: currentCat
        })
      } else {
        const qm = vomnibarQueryRe.exec(cmdPart)
        openMap.set(trigger, {
          kind: qm ? "vomnibar-cmd" : "action",
          trigger,
          keyword: trigger,
          directUrl: qm ? qm[1] : "",
          rawCommand: cmdPart,
          comment,
          category: currentCat
        })
      }
    }
  }

  openMap.forEach((info, trigger) => {
    if (info.kind === "engine") {
      const ask = askKwMap.get(trigger)
      if (ask) {
        if (ask.keyword && ask.keyword !== info.keyword) { info.keyword = ask.keyword }
        if (!info.comment && ask.comment) { info.comment = ask.comment }
        if (!info.category && ask.category) { info.category = ask.category }
      }
    }
    seen[trigger] = 1
    list.push(info)
  })
  askKwMap.forEach((info, trigger) => {
    if (!seen[trigger]) {
      list.push({
        kind: "engine",
        trigger,
        keyword: info.keyword,
        directUrl: "",
        rawCommand: "",
        comment: info.comment,
        category: info.category
      })
    }
  })
  return list
}

const rebuildSearchEnginesByOrder = (text: string, orderedCats: string[], groups: Map<string, ShortcutItem[]>): string => {
  const lines = text.split("\n")
  const catRe = <RegExpOne> /^#\s*=+\s*(.+?)\s*=*\s*$/
  const preamble: string[] = []
  const byKw = new Map<string, string>()
  const allRawEngines: string[] = []
  let seenFirst = false
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!seenFirst && (!trimmed || (trimmed.startsWith("#") && !catRe.test(trimmed)))) {
      preamble.push(raw)
      continue
    }
    if (!trimmed || trimmed.startsWith("#")) {
      if (catRe.test(trimmed)) { seenFirst = true }
      continue
    }
    seenFirst = true
    const colon = trimmed.indexOf(":")
    if (colon <= 0) { continue }
    const aliases = trimmed.slice(0, colon).trim().split("|").map(s => s.trim()).filter(Boolean)
    if (!aliases.length) { continue }
    allRawEngines.push(raw)
    for (const a of aliases) {
      if (!byKw.has(a)) { byKw.set(a, raw) }
    }
  }
  const usedRaw: Dict<1> = Object.create(null)
  const out: string[] = []
  while (preamble.length && !preamble[preamble.length - 1].trim()) { preamble.pop() }
  if (preamble.length) { out.push(...preamble, "") }
  for (const catName of orderedCats) {
    const items = groups.get(catName) || []
    const catLines: string[] = []
    for (const it of items) {
      if (it.kind !== "engine") { continue }
      const rawLine = byKw.get(it.keyword)
      if (rawLine && !usedRaw[rawLine]) {
        usedRaw[rawLine] = 1
        catLines.push(rawLine)
      }
    }
    if (catLines.length) {
      out.push(`# === ${catName} ===`, ...catLines, "")
    }
  }
  const leftover = allRawEngines.filter(l => !usedRaw[l])
  if (leftover.length) {
    out.push("# === Diğer ===", ...leftover, "")
  }
  while (out.length && !out[out.length - 1].trim()) { out.pop() }
  return out.join("\n")
}

const rebuildKeyMappingsByOrder = (text: string, orderedCats: string[], groups: Map<string, ShortcutItem[]>): string => {
  const lines = text.split("\n")
  const catRe = <RegExpOne> /^#\s*=+\s*(.+?)\s*=*\s*$/
  const runRe = <RegExpOne> /^\s*run\s+<(?:v-open|v-home|v-ask)>(\S+)\s+/
  const baseLines: string[] = []
  const byTrig = new Map<string, string[]>()
  const trigOrder: string[] = []

  for (const raw of lines) {
    const trimmed = raw.trim()
    const rm = runRe.exec(raw)
    if (rm && rm[1]) {
      const trig = rm[1]
      let arr = byTrig.get(trig)
      if (!arr) { arr = []; byTrig.set(trig, arr); trigOrder.push(trig) }
      arr.push(raw)
      continue
    }
    if (catRe.test(trimmed)) { continue }
    baseLines.push(raw)
  }

  while (baseLines.length && !baseLines[baseLines.length - 1].trim()) { baseLines.pop() }
  const out: string[] = baseLines.length ? [...baseLines, ""] : []
  const usedTrig: Dict<1> = Object.create(null)

  for (const catName of orderedCats) {
    const items = groups.get(catName) || []
    const catLines: string[] = []
    for (const it of items) {
      const trig = it.trigger
      if (!trig || usedTrig[trig]) { continue }
      const arr = byTrig.get(trig)
      if (arr && arr.length) {
        usedTrig[trig] = 1
        catLines.push(...arr)
      }
    }
    if (catLines.length) {
      out.push(`# === ${catName} ===`, ...catLines, "")
    }
  }
  const leftoverLines: string[] = []
  for (const trig of trigOrder) {
    if (!usedTrig[trig]) {
      leftoverLines.push(...byTrig.get(trig)!)
    }
  }
  if (leftoverLines.length) {
    out.push("# === Diğer ===", ...leftoverLines, "")
  }
  while (out.length && !out[out.length - 1].trim()) { out.pop() }
  return out.join("\n")
}

const escapeRe = (s: string): string => s.replace(<RegExpG> /[.*+?^${}()|[\]\\]/g, "\\$&")

const buildEngineLine = (keyword: string, searchUrl: string, blankUrl: string, label: string): string => {
  const urlPart = searchUrl.trim() || blankUrl.trim()
  const parts = [`${keyword.trim()}: ${urlPart}`]
  if (blankUrl.trim() && blankUrl.trim() !== urlPart) { parts.push(`blank=${blankUrl.trim()}`) }
  if (label.trim()) { parts.push(`#${label.trim()}`) }
  return parts.join(" ")
}

const upsertEngineInText = (text: string, oldKeyword: string, newKeyword: string
    , searchUrl: string, blankUrl: string, label: string, category: string): string => {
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
      if (!replaced) { lines[i] = newLine; replaced = true }
    }
  }
  if (!replaced) {
    const cat = category.trim()
    if (cat) {
      const catRe = new RegExp(`^#\\s*=+\\s*${escapeRe(cat)}\\s*=*\\s*$`, "i")
      const idx = lines.findIndex(l => catRe.test(l.trim()))
      if (idx >= 0) {
        let insertAt = idx + 1
        while (insertAt < lines.length && lines[insertAt].trim() !== "" && !lines[insertAt].trim().startsWith("# ===")) {
          insertAt++
        }
        lines.splice(insertAt, 0, newLine)
        return lines.join("\n")
      }
      if (lines.length && lines[lines.length - 1].trim() !== "") { lines.push("") }
      lines.push(`# ===== ${cat} =====`, newLine)
    } else {
      if (lines.length && lines[lines.length - 1].trim() !== "") { lines.push("") }
      lines.push(newLine)
    }
  }
  return lines.join("\n")
}

const removeEngineFromText = (text: string, keyword: string): string =>
    text.split("\n").filter(raw => {
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith("#")) { return true }
      const colon = trimmed.indexOf(":")
      if (colon <= 0) { return true }
      return !trimmed.slice(0, colon).trim().split("|").map(s => s.trim()).includes(keyword)
    }).join("\n")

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

  let rOpen = false, rHome = false, rAsk = false
  lines = lines.filter(line => {
    if (openRe.test(line)) { if (!rOpen) { rOpen = true; return true } return false }
    if (homeRe.test(line)) { if (!rHome) { rHome = true; return true } return false }
    if (askRe.test(line)) { if (!rAsk) { rAsk = true; return true } return false }
    return true
  })
  if (rOpen) { const i = lines.findIndex(l => openRe.test(l)); if (i >= 0) { lines[i] = openLine } }
  if (rHome) { const i = lines.findIndex(l => homeRe.test(l)); if (i >= 0) { lines[i] = homeLine } }
  if (rAsk) { const i = lines.findIndex(l => askRe.test(l)); if (i >= 0) { lines[i] = askLine } }

  const insertAfterLast = (prefix: string, newLine: string): void => {
    let last = -1
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim().startsWith(prefix)) { last = i }
    }
    if (last >= 0) { lines.splice(last + 1, 0, newLine) } else { lines.push(newLine) }
  }
  if (!rOpen) { insertAfterLast("run <v-open>", openLine) }
  if (!rHome) { insertAfterLast("run <v-home>", homeLine) }
  if (!rAsk) { insertAfterLast("run <v-ask>", askLine) }
  return lines.join("\n")
}

const upsertDirectUrlMappingInText = (text: string, oldTrigger: string, newTrigger: string
    , url: string, label: string, reuse?: boolean, reload?: boolean, exact?: boolean): string => {
  const comment = label.trim() ? ` #${label.trim()}` : ""
  const extra = reuse
      ? ` reuseSite=true${reload ? " reloadSite=true" : ""}${exact ? " exactUrl=true" : ""}` : ""
  const openLine = `run <v-open>${newTrigger} openUrl url="${url}" reuse="newtab"${extra}${comment}`
  const askLine = `run <v-ask>${newTrigger} openUrl url="${url}" reuse="newtab"${extra}${comment}`

  let lines = text.split("\n")
  const matchTrig = oldTrigger ? `(?:${escapeRe(oldTrigger)}|${escapeRe(newTrigger)})` : escapeRe(newTrigger)
  const anyRe = new RegExp(`^\\s*run\\s+<(?:v-open|v-home|v-ask)>${matchTrig}\\s+`)
  const firstIdx = lines.findIndex(l => anyRe.test(l))
  lines = lines.filter(l => !anyRe.test(l))
  if (firstIdx >= 0 && firstIdx <= lines.length) {
    lines.splice(firstIdx, 0, openLine, askLine)
  } else {
    if (lines.length && lines[lines.length - 1].trim() !== "") { lines.push("") }
    lines.push(openLine, askLine)
  }
  return lines.join("\n")
}

const removeKeyMappingFromText = (text: string, trigger: string): string => {
  if (!trigger) { return text }
  const re = new RegExp(`^\\s*run\\s+<(?:v-open|v-home|v-ask)>${escapeRe(trigger)}\\s+`)
  return text.split("\n").filter(line => !re.test(line)).join("\n")
}

const runMapPage = async (): Promise<void> => {
  const grid = $<HTMLElement>("#grid")
  const favBar = $<HTMLElement>("#favBar")
  const filterEl = $<HTMLInputElement>("#filter")
  const countEl = $<HTMLElement>("#mapCount")
  const statusEl = $<HTMLElement>("#mapStatus")
  const undoBtn = $<HTMLButtonElement>("#mapUndoBtn")
  const redoBtn = $<HTMLButtonElement>("#mapRedoBtn")
  const addBtn = $<HTMLButtonElement>("#mapAddBtn")
  const formEl = $<HTMLElement>("#mapForm")
  const formTitle = $<HTMLElement>("#mapFormTitle")
  const mfKind = $<HTMLSelectElement>("#mfKind")
  const mfTrigger = $<HTMLInputElement>("#mfTrigger")
  const mfKeyword = $<HTMLInputElement>("#mfKeyword")
  const mfLabel = $<HTMLInputElement>("#mfLabel")
  const mfCategory = $<HTMLInputElement>("#mfCategory")
  const mfSearchUrl = $<HTMLInputElement>("#mfSearchUrl")
  const mfBlankUrl = $<HTMLInputElement>("#mfBlankUrl")
  const mfReuse = $<HTMLInputElement>("#mfReuse")
  const mfReload = $<HTMLInputElement>("#mfReload")
  const mfExact = $<HTMLInputElement>("#mfExact")
  const mfFocus = $<HTMLInputElement>("#mfFocus")
  const mfError = $<HTMLElement>("#mfError")
  const mfSave = $<HTMLButtonElement>("#mfSave")
  const mfCancel = $<HTMLButtonElement>("#mfCancel")

  const gDelay = $<HTMLInputElement>("#gDelay")
  const gSpaceHome = $<HTMLInputElement>("#gSpaceHome")
  const gSelectedPrompt = $<HTMLInputElement>("#gSelectedPrompt")
  const gDirectHome = $<HTMLInputElement>("#gDirectHome")
  const gFocusHome = $<HTMLInputElement>("#gFocusHome")

  let defaults: SettingsNS.SettingsWithDefaults
  let cache: Partial<SettingsNS.SettingsWithDefaults>
  let editing: { trigger: string; keyword: string; kind: ShortcutKind } | null = null
  let kwTouched = false
  let statusTimer = 0

  interface MapSnapshot {
    label: string
    searchEngines: string
    keyMappings: string
    siteShortcutRules: string
    favs: string[]
    catOrder: string[]
    rowOrder: Dict<string[]>
    catOverrides?: Dict<string>
  }
  const STORE_HIST = "vcMapHistory_v1"
  let undoStack: MapSnapshot[] = []
  let redoStack: MapSnapshot[] = []

  const syncUndoButtons = (): void => {
    undoBtn.disabled = undoStack.length === 0
    redoBtn.disabled = redoStack.length === 0
    const lastU = undoStack[undoStack.length - 1]
    const lastR = redoStack[redoStack.length - 1]
    undoBtn.title = lastU ? `Geri Al: ${lastU.label} (Ctrl+Z)` : "Geri Al (Ctrl+Z)"
    redoBtn.title = lastR ? `İleri Al: ${lastR.label} (Ctrl+Y)` : "İleri Al (Ctrl+Y)"
    try {
      sessionStorage.setItem(STORE_HIST, JSON.stringify({ u: undoStack.slice(-30), r: redoStack.slice(-30) }))
    } catch { /* ignore */ }
  }

  const takeSnapshot = (label: string): MapSnapshot => ({
    label,
    searchEngines: getVal("searchEngines") || "",
    keyMappings: getVal("keyMappings") || "",
    siteShortcutRules: getVal("siteShortcutRules") || "",
    favs: favs.slice(),
    catOrder: catOrder.slice(),
    rowOrder: JSON.parse(JSON.stringify(rowOrder)) as Dict<string[]>,
    catOverrides: JSON.parse(JSON.stringify(catOverrides)) as Dict<string>
  })

  const pushUndo = (label: string): void => {
    undoStack.push(takeSnapshot(label))
    if (undoStack.length > 40) { undoStack.shift() }
    redoStack = []
    syncUndoButtons()
  }

  const applySnapshot = async (snap: MapSnapshot, statusMsg: string): Promise<void> => {
    if ((getVal("searchEngines") || "") !== snap.searchEngines) {
      await saveKey("searchEngines", snap.searchEngines)
    }
    if ((getVal("keyMappings") || "") !== snap.keyMappings) {
      await saveKey("keyMappings", snap.keyMappings)
    }
    if ((getVal("siteShortcutRules") || "") !== snap.siteShortcutRules) {
      await saveKey("siteShortcutRules", snap.siteShortcutRules)
    }
    favs = snap.favs.slice()
    saveFavs(favs)
    catOrder = snap.catOrder.slice()
    saveJson(STORE_CAT_ORDER, catOrder)
    rowOrder = JSON.parse(JSON.stringify(snap.rowOrder)) as Dict<string[]>
    saveJson(STORE_ROW_ORDER, rowOrder)
    if (snap.catOverrides) {
      catOverrides = JSON.parse(JSON.stringify(snap.catOverrides)) as Dict<string>
      saveJson(STORE_CAT_OVERRIDES, catOverrides)
    }
    render()
    setStatus(statusMsg)
  }

  const doUndo = async (): Promise<void> => {
    const snap = undoStack.pop()
    if (!snap) { return }
    redoStack.push(takeSnapshot(snap.label))
    syncUndoButtons()
    await applySnapshot(snap, `Geri alındı: ${snap.label}`)
  }

  const doRedo = async (): Promise<void> => {
    const snap = redoStack.pop()
    if (!snap) { return }
    undoStack.push(takeSnapshot(snap.label))
    syncUndoButtons()
    await applySnapshot(snap, `İleri alındı: ${snap.label}`)
  }

  const setStatus = (msg: string, isErr?: boolean): void => {
    statusEl.textContent = msg
    statusEl.className = "status-pill" + (isErr ? " err" : msg ? " ok" : "")
    if (statusTimer) { clearTimeout(statusTimer) }
    if (msg && !isErr) {
      statusTimer = setTimeout(() => { statusEl.textContent = ""; statusEl.className = "status-pill" }, 2400)
    }
  }

  const getVal = <K extends keyof SettingsNS.SettingsWithDefaults>(key: K): SettingsNS.SettingsWithDefaults[K] =>
      (cache[key] !== undefined ? cache[key] : defaults[key]) as SettingsNS.SettingsWithDefaults[K]

  const saveKey = async <K extends keyof SettingsNS.SettingsWithDefaults>(key: K
      , val: SettingsNS.SettingsWithDefaults[K]): Promise<void> => {
    setStatus("Kaydediliyor...")
    try {
      const sendVal = val === defaults[key] ? null : val
      const res = await post_(kPgReq.setSetting, { key, val: sendVal })
      cache[key] = (res !== null ? res : val) as never
      setStatus("Otomatik kaydedildi ✓")
    } catch {
      setStatus("Kaydetme hatası!", true)
    }
  }

  const loadFavs = (): string[] => {
    try {
      const raw = localStorage.getItem(STORE_FAVS)
      if (raw) {
        const arr = JSON.parse(raw) as string[]
        if (Array.isArray(arr)) { return arr }
      }
    } catch { /* ignore */ }
    return DEFAULT_FAVS.slice()
  }
  const saveFavs = (favs: string[]): void => {
    try { localStorage.setItem(STORE_FAVS, JSON.stringify(favs)) } catch { /* ignore */ }
  }
  let favs = loadFavs()

  const collectItems = (): ShortcutItem[] => {
    const engines = parseSearchEnginesWithCats(getVal("searchEngines") || "")
    const triggers = parseKeyMappingsTriggers(getVal("keyMappings") || "")
    const usedKw: Dict<1> = Object.create(null)
    const items: ShortcutItem[] = []

    for (const t of triggers) {
      if (t.kind === "engine") {
        const eng = engines.get(t.keyword)
        usedKw[t.keyword] = 1
        if (eng) { for (const a of eng.aliases) { usedKw[a] = 1 } }
        items.push({
          kind: "engine",
          trigger: t.trigger,
          keyword: t.keyword,
          searchUrl: eng ? eng.searchUrl : "",
          blankUrl: eng ? eng.blankUrl : "",
          rawCommand: "",
          label: t.comment || (eng ? eng.label : "") || t.keyword,
          category: eng ? eng.category : inferCategory("", t.trigger),
          hasMapping: true,
          hasEngine: !!eng
        })
      } else {
        const urlOrCmd = t.directUrl || t.rawCommand
        items.push({
          kind: t.kind,
          trigger: t.trigger,
          keyword: t.trigger,
          searchUrl: "",
          blankUrl: t.directUrl,
          rawCommand: t.rawCommand,
          label: t.comment || inferLabelFromUrl(urlOrCmd, t.trigger),
          category: t.category || inferCategory(urlOrCmd, t.trigger),
          hasMapping: true,
          hasEngine: false
        })
      }
    }
    const seenLines: Dict<1> = Object.create(null)
    engines.forEach(eng => {
      const lk = "" + eng.lineIndex
      if (seenLines[lk]) { return }
      seenLines[lk] = 1
      if (eng.aliases.some(a => !!usedKw[a])) { return }
      items.push({
        kind: "engine",
        trigger: "",
        keyword: eng.keyword,
        searchUrl: eng.searchUrl,
        blankUrl: eng.blankUrl,
        rawCommand: "",
        label: eng.label || eng.keyword,
        category: eng.category,
        hasMapping: false,
        hasEngine: true
      })
    })
    return items
  }

  const updateRule = (keyword: string, patch: Partial<SiteShortcutRule>): void => {
    pushUndo(`Kural (${keyword})`)
    const rules = parseRulesJson(getVal("siteShortcutRules") || "")
    const prev = rules[keyword] || {}
    const next: SiteShortcutRule = {
      reuse: patch.reuse !== undefined ? patch.reuse : !!prev.reuse,
      reload: patch.reload !== undefined ? patch.reload : !!prev.reload,
      exact: patch.exact !== undefined ? patch.exact : !!prev.exact,
      focus: patch.focus !== undefined ? patch.focus : prev.focus
    }
    if (!next.reuse) { next.reload = false; next.exact = false }
    rules[keyword] = next
    void saveKey("siteShortcutRules", serializeRulesJson(rules))
  }

  const syncFormKindFields = (): void => {
    const isDirect = mfKind.value === "direct-url"
    mfKeyword.disabled = isDirect
    mfSearchUrl.disabled = isDirect
    mfReuse.disabled = false
    mfReload.disabled = !mfReuse.checked
    mfExact.disabled = !mfReuse.checked
    mfFocus.disabled = isDirect
  }

  const openForm = (item: ShortcutItem | null): void => {
    mfError.textContent = ""
    const rules = parseRulesJson(getVal("siteShortcutRules") || "")
    const globalFocus = !!getVal("siteShortcutFocusHome")
    if (item) {
      editing = { trigger: item.trigger, keyword: item.keyword, kind: item.kind }
      kwTouched = true
      formTitle.textContent = `Kısayolu Düzenle (${item.trigger || item.keyword})`
      mfKind.value = item.kind === "direct-url" ? "direct-url" : "engine"
      mfTrigger.value = item.trigger
      mfKeyword.value = item.keyword
      mfLabel.value = item.label
      mfCategory.value = item.category
      mfSearchUrl.value = item.searchUrl
      mfBlankUrl.value = item.blankUrl
      const r = rules[item.keyword]
      mfReuse.checked = item.kind === "direct-url" ? item.rawCommand.includes("reuseSite=true") : !!(r && r.reuse)
      mfReload.checked = item.kind === "direct-url" ? item.rawCommand.includes("reloadSite=true") : !!(r && r.reuse && r.reload)
      mfExact.checked = item.kind === "direct-url" ? item.rawCommand.includes("exactUrl=true") : !!(r && r.reuse && r.exact)
      mfFocus.checked = r && typeof r.focus === "boolean" ? r.focus : globalFocus
    } else {
      editing = null
      kwTouched = false
      formTitle.textContent = "Yeni Site Kısayolu Ekle"
      mfKind.value = "engine"
      mfTrigger.value = ""
      mfKeyword.value = ""
      mfLabel.value = ""
      mfCategory.value = ""
      mfSearchUrl.value = ""
      mfBlankUrl.value = ""
      mfReuse.checked = false
      mfReload.checked = false
      mfExact.checked = false
      mfFocus.checked = globalFocus
    }
    syncFormKindFields()
    formEl.hidden = false
    mfTrigger.focus()
  }

  const closeForm = (): void => {
    formEl.hidden = true
    editing = null
    mfError.textContent = ""
  }

  let dragFavId = ""
  const renderFavs = (items: ShortcutItem[]): void => {
    favBar.textContent = ""
    const byId: Dict<ShortcutItem> = Object.create(null)
    for (const it of items) {
      const id = it.trigger || it.keyword
      if (!byId[id]) { byId[id] = it }
    }
    for (const id of favs) {
      const it = byId[id]
      if (!it) { continue }
      const chip = document.createElement("div")
      chip.className = "fav-chip"
      chip.draggable = true
      chip.ondragstart = (ev): void => {
        dragFavId = id
        chip.classList.add("dragging")
        ev.dataTransfer && (ev.dataTransfer.effectAllowed = "move")
      }
      chip.ondragend = (): void => {
        dragFavId = ""
        chip.classList.remove("dragging")
      }
      chip.ondragover = (ev): void => {
        if (!dragFavId || dragFavId === id) { return }
        ev.preventDefault()
        chip.classList.add("drag-over")
      }
      chip.ondragleave = (): void => { chip.classList.remove("drag-over") }
      chip.ondrop = (ev): void => {
        ev.preventDefault()
        chip.classList.remove("drag-over")
        if (!dragFavId || dragFavId === id) { return }
        const from = favs.indexOf(dragFavId), to = favs.indexOf(id)
        if (from >= 0 && to >= 0) {
          favs.splice(from, 1)
          favs.splice(to, 0, dragFavId)
          saveFavs(favs)
          renderFavs(items)
        }
      }
      const codeSpan = document.createElement("span")
      codeSpan.className = "code"
      codeSpan.textContent = it.trigger || it.keyword
      const nameSpan = document.createElement("span")
      nameSpan.textContent = it.label
      const xBtn = document.createElement("button")
      xBtn.type = "button"
      xBtn.className = "fav-x"
      xBtn.textContent = "×"
      xBtn.title = "Favorilerden çıkar"
      xBtn.onclick = (ev): void => {
        ev.stopPropagation()
        pushUndo(`Favori çıkar (${id})`)
        favs = favs.filter(f => f !== id)
        saveFavs(favs)
        render()
      }
      chip.onclick = (): void => {
        filterEl.value = it.trigger || it.keyword
        applyFilter()
      }
      chip.append!(codeSpan, nameSpan, xBtn)
      favBar.appendChild(chip)
    }
  }

  let totalItems = 0

  const applyFilter = (): void => {
    const q = (filterEl.value || "").trim().toLowerCase()
    let visible = 0
    for (let i = 0; i < grid.children.length; i++) {
      const card = grid.children[i] as HTMLElement
      const rows = card.querySelectorAll(".row")
      let any = false
      for (let j = 0; j < rows.length; j++) {
        const row = rows[j] as HTMLElement
        const key = row.getAttribute("data-key") || ""
        const match = !q || key.includes(q)
        row.hidden = !match
        if (match) { any = true; visible++ }
      }
      card.setAttribute("data-empty", any ? "false" : "true")
    }
    countEl.textContent = (q ? `${visible} / ${totalItems}` : `${totalItems}`) + " shortcuts"
  }

  let catOrder = loadJson<string[]>(STORE_CAT_ORDER, [])
  let rowOrder = loadJson<Dict<string[]>>(STORE_ROW_ORDER, Object.create(null))
  let catOverrides = loadJson<Dict<string>>(STORE_CAT_OVERRIDES, Object.create(null))
  let dragCardCat = ""
  let dragRowInfo: { cat: string; id: string } | null = null

  const buildOrderedGroups = (items: ShortcutItem[]): { orderedCats: string[]; groups: Map<string, ShortcutItem[]> } => {
    const groups = new Map<string, ShortcutItem[]>()
    const allCats: string[] = []
    for (const it of items) {
      const id = it.trigger || it.keyword
      const cat = catOverrides[id] || it.category || "Diğer"
      it.category = cat
      let arr = groups.get(cat)
      if (!arr) { arr = []; groups.set(cat, arr); allCats.push(cat) }
      arr.push(it)
    }
    const orderedCats = catOrder.filter(c => groups.has(c)).concat(allCats.filter(c => !catOrder.includes(c)))
    catOrder = orderedCats
    for (const catName of orderedCats) {
      const rawGroup = groups.get(catName)!
      const savedRows = rowOrder[catName] || []
      rawGroup.sort((a, b) => {
        const ia = savedRows.indexOf(a.trigger || a.keyword)
        const ib = savedRows.indexOf(b.trigger || b.keyword)
        if (ia >= 0 && ib >= 0) { return ia - ib }
        if (ia >= 0) { return -1 }
        if (ib >= 0) { return 1 }
        return 0
      })
    }
    return { orderedCats, groups }
  }

  const syncOrderToOptions = async (): Promise<void> => {
    const items = collectItems()
    const { orderedCats, groups } = buildOrderedGroups(items)
    const curSe = getVal("searchEngines") || ""
    const curKm = getVal("keyMappings") || ""
    const nextSe = rebuildSearchEnginesByOrder(curSe, orderedCats, groups)
    const nextKm = rebuildKeyMappingsByOrder(curKm, orderedCats, groups)
    if (nextSe !== curSe) { await saveKey("searchEngines", nextSe) }
    if (nextKm !== curKm) { await saveKey("keyMappings", nextKm) }
  }

  const renameCategory = (oldName: string, rawNewName: string, groupItems: ShortcutItem[]): void => {
    const newName = rawNewName.trim()
    if (!newName || newName === oldName) { render(); return }
    pushUndo(`Kategori adı (${oldName} → ${newName})`)
    for (const it of groupItems) {
      catOverrides[it.trigger || it.keyword] = newName
    }
    saveJson(STORE_CAT_OVERRIDES, catOverrides)
    const idx = catOrder.indexOf(oldName)
    if (catOrder.includes(newName)) {
      if (idx >= 0) { catOrder.splice(idx, 1) }
      const existing = rowOrder[newName] || []
      const moved = (rowOrder[oldName] || groupItems.map(it => it.trigger || it.keyword)).filter(x => !existing.includes(x))
      rowOrder[newName] = existing.concat(moved)
    } else {
      if (idx >= 0) { catOrder[idx] = newName } else { catOrder.push(newName) }
      rowOrder[newName] = rowOrder[oldName] || groupItems.map(it => it.trigger || it.keyword)
    }
    delete rowOrder[oldName]
    saveJson(STORE_CAT_ORDER, catOrder)
    saveJson(STORE_ROW_ORDER, rowOrder)
    render()
    void syncOrderToOptions().then(() => setStatus(`Kategori "${newName}" olarak güncellendi`))
  }

  const moveRowToCategory = (rowId: string, fromCat: string, toCat: string, beforeId?: string): void => {
    pushUndo(`Taşı (${rowId} → ${toCat})`)
    catOverrides[rowId] = toCat
    saveJson(STORE_CAT_OVERRIDES, catOverrides)
    if (rowOrder[fromCat]) {
      rowOrder[fromCat] = rowOrder[fromCat]!.filter(x => x !== rowId)
    }
    const targetList = (rowOrder[toCat] || []).filter(x => x !== rowId)
    if (beforeId) {
      const idx = targetList.indexOf(beforeId)
      if (idx >= 0) { targetList.splice(idx, 0, rowId) } else { targetList.push(rowId) }
    } else {
      targetList.push(rowId)
    }
    rowOrder[toCat] = targetList
    saveJson(STORE_ROW_ORDER, rowOrder)
    render()
    void syncOrderToOptions().then(() => setStatus(`"${rowId}" → ${toCat} taşındı ve Options güncellendi`))
  }

  const render = (): void => {
    const items = collectItems()
    totalItems = items.length
    const rules = parseRulesJson(getVal("siteShortcutRules") || "")
    const globalFocus = !!getVal("siteShortcutFocusHome")
    renderFavs(items)

    const { orderedCats, groups } = buildOrderedGroups(items)

    grid.textContent = ""
    for (const catName of orderedCats) {
      const groupItems = groups.get(catName)!

      const card = document.createElement("div")
      card.className = "card"
      card.draggable = false
      card.ondragstart = (ev): void => {
        if (dragRowInfo) { return }
        dragCardCat = catName
        card.classList.add("dragging")
        ev.dataTransfer && (ev.dataTransfer.effectAllowed = "move")
      }
      card.ondragend = (): void => {
        dragCardCat = ""
        card.draggable = false
        card.classList.remove("dragging")
      }
      card.ondragover = (ev): void => {
        if (dragRowInfo && dragRowInfo.cat !== catName) {
          ev.preventDefault()
          card.classList.add("drag-over")
          return
        }
        if (!dragCardCat || dragCardCat === catName || dragRowInfo) { return }
        ev.preventDefault()
        card.classList.add("drag-over")
      }
      card.ondragleave = (): void => { card.classList.remove("drag-over") }
      card.ondrop = (ev): void => {
        card.classList.remove("drag-over")
        if (dragRowInfo && dragRowInfo.cat !== catName) {
          ev.preventDefault()
          moveRowToCategory(dragRowInfo.id, dragRowInfo.cat, catName)
          dragRowInfo = null
          return
        }
        if (!dragCardCat || dragCardCat === catName || dragRowInfo) { return }
        ev.preventDefault()
        const from = catOrder.indexOf(dragCardCat), to = catOrder.indexOf(catName)
        if (from >= 0 && to >= 0) {
          pushUndo(`Kart taşı (${dragCardCat})`)
          catOrder.splice(from, 1)
          catOrder.splice(to, 0, dragCardCat)
          saveJson(STORE_CAT_ORDER, catOrder)
          render()
          void syncOrderToOptions()
        }
      }

      const head = document.createElement("div")
      head.className = "card-head"
      const titleWrap = document.createElement("span")
      titleWrap.className = "card-title-wrap"
      const grip = document.createElement("span")
      grip.className = "drag-grip"
      grip.textContent = "⋮⋮"
      grip.title = "Kartı sürükleyip yerini değiştir"
      grip.onmousedown = (): void => { card.draggable = true }
      grip.onmouseup = (): void => { card.draggable = false }
      const titleSpan = document.createElement("span")
      titleSpan.className = "card-title"
      titleSpan.textContent = catName
      titleSpan.title = "Çift tıkla veya ✎ ile kategori adını değiştir"
      const startRename = (): void => {
        const inp = document.createElement("input")
        inp.type = "text"
        inp.className = "card-title-input"
        inp.value = catName
        let done = false
        const finish = (commit: boolean): void => {
          if (done) { return }
          done = true
          if (commit) { renameCategory(catName, inp.value, groupItems) } else { render() }
        }
        inp.addEventListener("keydown", (ev): void => {
          if (ev.key === "Enter") { ev.preventDefault(); finish(true) }
          else if (ev.key === "Escape") { ev.preventDefault(); finish(false) }
        })
        inp.onblur = (): void => { finish(true) }
        titleWrap.replaceChild(inp, titleSpan)
        inp.focus()
        inp.select()
      }
      titleSpan.ondblclick = startRename
      titleWrap.append!(grip, titleSpan)

      const headRight = document.createElement("span")
      headRight.className = "card-head-right"
      const cntSpan = document.createElement("span")
      cntSpan.className = "card-count"
      cntSpan.textContent = "" + groupItems.length
      const renameCatBtn = document.createElement("button")
      renameCatBtn.type = "button"
      renameCatBtn.className = "icon-btn"
      renameCatBtn.textContent = "✎"
      renameCatBtn.title = "Kategori adını değiştir"
      renameCatBtn.onclick = startRename
      const delCatBtn = document.createElement("button")
      delCatBtn.type = "button"
      delCatBtn.className = "icon-btn del"
      delCatBtn.textContent = "×"
      delCatBtn.title = `"${catName}" kategorisini ve içindeki ${groupItems.length} kısayolu sil`
      delCatBtn.onclick = (): void => {
        void (async (): Promise<void> => {
          pushUndo(`Kategori sil (${catName})`)
          let se = getVal("searchEngines") || ""
          let km = getVal("keyMappings") || ""
          const r = parseRulesJson(getVal("siteShortcutRules") || "")
          for (const it of groupItems) {
            if (it.hasEngine) { se = removeEngineFromText(se, it.keyword) }
            if (it.hasMapping) { km = removeKeyMappingFromText(km, it.trigger) }
            delete r[it.keyword]
            delete catOverrides[it.trigger || it.keyword]
          }
          saveJson(STORE_CAT_OVERRIDES, catOverrides)
          await saveKey("searchEngines", se)
          await saveKey("keyMappings", km)
          await saveKey("siteShortcutRules", serializeRulesJson(r))
          render()
          setStatus(`"${catName}" kategorisi silindi (Ctrl+Z ile geri al)`)
        })()
      }
      headRight.append!(cntSpan, renameCatBtn, delCatBtn)
      head.append!(titleWrap, headRight)
      card.appendChild(head)

      for (const item of groupItems) {
        const id = item.trigger || item.keyword
        const rule = rules[item.keyword]
        const isReuse = !!(rule && rule.reuse)
        const isReload = !!(rule && rule.reuse && rule.reload)
        const isFocus = rule && typeof rule.focus === "boolean" ? rule.focus : globalFocus

        const row = document.createElement("div")
        row.className = "row"
        row.draggable = false
        row.ondragstart = (ev): void => {
          ev.stopPropagation()
          dragRowInfo = { cat: catName, id }
          row.classList.add("dragging")
          ev.dataTransfer && (ev.dataTransfer.effectAllowed = "move")
        }
        row.ondragend = (ev): void => {
          ev.stopPropagation()
          dragRowInfo = null
          row.draggable = false
          row.classList.remove("dragging")
        }
        row.ondragover = (ev): void => {
          if (!dragRowInfo || (dragRowInfo.cat === catName && dragRowInfo.id === id)) { return }
          ev.preventDefault()
          ev.stopPropagation()
          row.classList.add("drag-over")
        }
        row.ondragleave = (): void => { row.classList.remove("drag-over") }
        row.ondrop = (ev): void => {
          if (!dragRowInfo || (dragRowInfo.cat === catName && dragRowInfo.id === id)) { return }
          ev.preventDefault()
          ev.stopPropagation()
          row.classList.remove("drag-over")
          if (dragRowInfo.cat !== catName) {
            const ids = groupItems.map(it => it.trigger || it.keyword)
            rowOrder[catName] = ids
            moveRowToCategory(dragRowInfo.id, dragRowInfo.cat, catName, id)
            dragRowInfo = null
            return
          }
          const ids = groupItems.map(it => it.trigger || it.keyword)
          const from = ids.indexOf(dragRowInfo.id), to = ids.indexOf(id)
          if (from >= 0 && to >= 0) {
            pushUndo(`Sıra değiştir (${dragRowInfo.id})`)
            ids.splice(from, 1)
            ids.splice(to, 0, dragRowInfo.id)
            rowOrder[catName] = ids
            saveJson(STORE_ROW_ORDER, rowOrder)
            render()
            void syncOrderToOptions()
          }
        }
        row.setAttribute("data-key", `${item.trigger} ${item.keyword} ${item.label} ${catName} ${item.searchUrl} ${item.blankUrl} ${item.rawCommand}`.toLowerCase())

        const rowGrip = document.createElement("span")
        rowGrip.className = "row-grip"
        rowGrip.textContent = "⋮⋮"
        rowGrip.title = "Sürükleyerek sırayı veya kategoriyi değiştir"
        rowGrip.onmousedown = (): void => { row.draggable = true }
        rowGrip.onmouseup = (): void => { row.draggable = false }

        const starBtn = document.createElement("button")
        starBtn.type = "button"
        starBtn.className = "star"
        const isFav = favs.includes(id)
        starBtn.setAttribute("aria-pressed", isFav ? "true" : "false")
        starBtn.textContent = isFav ? "★" : "☆"
        starBtn.title = "Favorilere ekle/çıkar"
        starBtn.onclick = (): void => {
          pushUndo(`Favori (${id})`)
          favs = favs.includes(id) ? favs.filter(f => f !== id) : favs.concat([id])
          saveFavs(favs)
          render()
        }

        const codeEl = document.createElement("span")
        codeEl.className = "code-pill" + (item.kind !== "engine" ? " direct" : "")
        codeEl.textContent = item.trigger || item.keyword
        if (item.trigger && item.trigger !== item.keyword) {
          codeEl.title = `Kod: ${item.keyword}`
        }

        const infoEl = document.createElement("div")
        infoEl.className = "info"
        const nameEl = document.createElement("div")
        nameEl.className = "site-name"
        nameEl.textContent = item.label
        const urlEl = document.createElement("div")
        urlEl.className = "site-url"
        const displayTarget = item.blankUrl || item.searchUrl || item.rawCommand
        urlEl.textContent = displayTarget.replace(<RegExpOne> /^https?:\/\/(www\.)?/, "")
        urlEl.title = [item.searchUrl ? `Arama: ${item.searchUrl}` : "", item.blankUrl ? `URL: ${item.blankUrl}` : "", item.rawCommand ? `Komut: ${item.rawCommand}` : ""]
            .filter(Boolean).join("\n")
        infoEl.append!(nameEl, urlEl)

        const toggles = document.createElement("div")
        toggles.className = "toggles"

        if (item.kind === "engine" || item.kind === "direct-url") {
          const isDir = item.kind === "direct-url"
          const dirReuse = isDir ? item.rawCommand.includes("reuseSite=true") : isReuse
          const dirReload = isDir ? (dirReuse && item.rawCommand.includes("reloadSite=true")) : isReload
          const dirExact = isDir ? (dirReuse && item.rawCommand.includes("exactUrl=true")) : !!(rule && rule.reuse && rule.exact)
          const makePill = (text: string, checked: boolean, disabled: boolean, activeCls: string, title: string
              , onChange: (val: boolean, lbl: HTMLLabelElement) => void) => {
            const lbl = document.createElement("label")
            lbl.className = "pill-toggle" + (checked ? " " + activeCls : "") + (disabled ? " disabled" : "")
            lbl.title = title
            const cb = document.createElement("input")
            cb.type = "checkbox"
            cb.checked = checked
            cb.disabled = disabled
            cb.onchange = (): void => {
              lbl.classList.toggle(activeCls, cb.checked)
              onChange(cb.checked, lbl)
            }
            const sp = document.createElement("span")
            sp.textContent = text
            lbl.append!(cb, sp)
            return { lbl, cb }
          }

          const saveDirFlags = (rVal: boolean, rlVal: boolean, exVal: boolean): void => {
            pushUndo(`Kural (${item.trigger})`)
            const newKm = upsertDirectUrlMappingInText(getVal("keyMappings") || "", item.trigger, item.trigger
                , item.blankUrl, item.label, rVal, rlVal, exVal)
            void saveKey("keyMappings", newKm)
          }

          const exactObj = makePill("Tam URL", dirExact, !dirReuse, "active-exact", "Sadece birebir aynı URL açıksa geç, yoksa yeni sekme aç"
              , (val) => { isDir ? saveDirFlags(true, reloadObj.cb.checked, val) : updateRule(item.keyword, { reuse: true, exact: val }) })
          const reloadObj = makePill("Yenile", dirReload, !dirReuse, "active-reload", "Açık sekmeye geçince yenile"
              , (val) => { isDir ? saveDirFlags(true, val, exactObj.cb.checked) : updateRule(item.keyword, { reuse: true, reload: val }) })
          const reuseObj = makePill("Sekme", dirReuse, false, "active-reuse", "Açık sekmeye geç"
              , (val) => {
                reloadObj.cb.disabled = !val
                reloadObj.lbl.classList.toggle("disabled", !val)
                exactObj.cb.disabled = !val
                exactObj.lbl.classList.toggle("disabled", !val)
                if (!val) {
                  reloadObj.cb.checked = false
                  reloadObj.lbl.classList.remove("active-reload")
                  exactObj.cb.checked = false
                  exactObj.lbl.classList.remove("active-exact")
                }
                isDir ? saveDirFlags(val, val ? reloadObj.cb.checked : false, val ? exactObj.cb.checked : false)
                    : updateRule(item.keyword, { reuse: val, reload: val ? reloadObj.cb.checked : false, exact: val ? exactObj.cb.checked : false })
              })
          if (isDir) {
            toggles.append!(reuseObj.lbl, reloadObj.lbl, exactObj.lbl)
          } else {
            const focusObj = makePill("Odak", isFocus, false, "active-focus", "Ana sayfa açılınca arama kutusuna odaklan"
                , (val) => { updateRule(item.keyword, { focus: val }) })
            toggles.append!(reuseObj.lbl, reloadObj.lbl, exactObj.lbl, focusObj.lbl)
          }
        } else {
          const badge = document.createElement("span")
          badge.className = "kind-badge " + item.kind
          badge.textContent = item.kind === "vomnibar-cmd" ? "BOOKMARKS" : "ACTION"
          toggles.appendChild(badge)
        }

        const actions = document.createElement("div")
        actions.className = "row-actions"
        if (item.kind === "engine" || item.kind === "direct-url") {
          const editBtn = document.createElement("button")
          editBtn.type = "button"
          editBtn.className = "icon-btn"
          editBtn.textContent = "✎"
          editBtn.title = "Düzenle"
          editBtn.onclick = (): void => { openForm(item) }
          actions.appendChild(editBtn)
        }

        const delBtn = document.createElement("button")
        delBtn.type = "button"
        delBtn.className = "icon-btn del"
        delBtn.textContent = "×"
        delBtn.title = "Sil"
        delBtn.onclick = (): void => {
          void (async (): Promise<void> => {
            pushUndo(`Sil (${item.trigger || item.keyword})`)
            if (item.hasEngine) {
              await saveKey("searchEngines", removeEngineFromText(getVal("searchEngines") || "", item.keyword))
            }
            if (item.hasMapping) {
              await saveKey("keyMappings", removeKeyMappingFromText(getVal("keyMappings") || "", item.trigger))
            }
            const r = parseRulesJson(getVal("siteShortcutRules") || "")
            delete r[item.keyword]
            await saveKey("siteShortcutRules", serializeRulesJson(r))
            render()
            setStatus(`"${item.trigger || item.keyword}" silindi (Ctrl+Z ile geri al)`)
          })()
        }
        actions.appendChild(delBtn)

        row.append!(rowGrip, starBtn, codeEl, infoEl, toggles, actions)
        card.appendChild(row)
      }
      grid.appendChild(card)
    }
    applyFilter()
  }

  const incomingQuery = (): string => {
    let h = location.hash ? location.hash.slice(1) : ""
    try { h = decodeURIComponent(h) } catch { /* ignore */ }
    if (h) { return h }
    const m = (<RegExpOne> /(?:^\?|&)q=([^&]+)/).exec(location.search)
    if (m && m[1]) {
      try { return decodeURIComponent(m[1].replace(<RegExpG> /\+/g, " ")) } catch { return m[1] }
    }
    return ""
  }

  const applyIncoming = (): void => {
    filterEl.value = incomingQuery()
    applyFilter()
  }

  const [defRes, cacheRes] = await Promise.all([
    post_(kPgReq.settingsDefaults),
    post_(kPgReq.settingsCache)
  ])
  defaults = defRes[0]
  cache = cacheRes

  gDelay.value = "" + getVal("siteShortcutDelaySeconds")
  gSpaceHome.checked = !!getVal("siteShortcutSpaceHome")
  gSelectedPrompt.checked = !!getVal("siteShortcutSelectedPrompt")
  gDirectHome.checked = !!getVal("siteShortcutDirectHome")
  gFocusHome.checked = !!getVal("siteShortcutFocusHome")

  gDelay.onchange = (): void => {
    const n = Math.max(0, Math.min(10, parseInt(gDelay.value, 10) || 0))
    gDelay.value = "" + n
    void saveKey("siteShortcutDelaySeconds", n)
  }
  gSpaceHome.onchange = (): void => { void saveKey("siteShortcutSpaceHome", gSpaceHome.checked) }
  gSelectedPrompt.onchange = (): void => { void saveKey("siteShortcutSelectedPrompt", gSelectedPrompt.checked) }
  gDirectHome.onchange = (): void => { void saveKey("siteShortcutDirectHome", gDirectHome.checked) }
  gFocusHome.onchange = (): void => {
    void saveKey("siteShortcutFocusHome", gFocusHome.checked).then(render)
  }

  mfKind.onchange = syncFormKindFields
  mfReuse.onchange = (): void => {
    mfReload.disabled = !mfReuse.checked
    mfExact.disabled = !mfReuse.checked
    if (!mfReuse.checked) { mfReload.checked = false; mfExact.checked = false }
  }
  mfTrigger.oninput = (): void => {
    if (mfKind.value === "direct-url" || (!editing && !kwTouched)) { mfKeyword.value = mfTrigger.value.trim() }
  }
  mfKeyword.oninput = (): void => { kwTouched = !!mfKeyword.value.trim() }
  addBtn.onclick = (): void => { openForm(null) }
  mfCancel.onclick = closeForm
  mfSave.onclick = (): void => {
    const isDirect = mfKind.value === "direct-url"
    const trigger = mfTrigger.value.trim()
    const keyword = isDirect ? trigger : (mfKeyword.value.trim() || trigger)
    const label = mfLabel.value.trim()
    const category = mfCategory.value.trim()
    const searchUrl = mfSearchUrl.value.trim()
    const blankUrl = mfBlankUrl.value.trim()
    if (!trigger && isDirect) {
      mfError.textContent = "Doğrudan URL için tetikleyici boş olamaz."
      return
    }
    if (!keyword || (<RegExpOne> /\s/).test(keyword)) {
      mfError.textContent = "Kod (keyword) boş olamaz ve boşluk içeremez."
      return
    }
    if (trigger && (<RegExpOne> /\s/).test(trigger)) {
      mfError.textContent = "Tetikleyici boşluk içeremez."
      return
    }
    if (isDirect && !blankUrl) {
      mfError.textContent = "Doğrudan URL için Ana Sayfa URL alanını doldurmalısın."
      return
    }
    if (!isDirect && !searchUrl && !blankUrl) {
      mfError.textContent = "En az bir Arama URL veya Ana Sayfa URL girmelisin."
      return
    }
    void (async (): Promise<void> => {
      pushUndo(editing ? `Düzenle (${trigger || keyword})` : `Ekle (${trigger || keyword})`)
      const oldKw = editing ? editing.keyword : keyword
      const oldTrig = editing ? editing.trigger : trigger
      if (isDirect) {
        const newKm = upsertDirectUrlMappingInText(getVal("keyMappings") || "", oldTrig, trigger, blankUrl, label
            , mfReuse.checked, mfReuse.checked && mfReload.checked, mfReuse.checked && mfExact.checked)
        await saveKey("keyMappings", newKm)
        if (category) {
          catOverrides[trigger] = category
          saveJson(STORE_CAT_OVERRIDES, catOverrides)
        }
      } else {
        const newSe = upsertEngineInText(getVal("searchEngines") || "", oldKw, keyword, searchUrl, blankUrl, label, category)
        await saveKey("searchEngines", newSe)
        if (category) {
          catOverrides[trigger || keyword] = category
          saveJson(STORE_CAT_OVERRIDES, catOverrides)
        }
        if (trigger) {
          const newKm = upsertKeyMappingInText(getVal("keyMappings") || "", oldTrig, trigger, keyword, label)
          await saveKey("keyMappings", newKm)
        } else if (oldTrig) {
          await saveKey("keyMappings", removeKeyMappingFromText(getVal("keyMappings") || "", oldTrig))
        }
        const r = parseRulesJson(getVal("siteShortcutRules") || "")
        if (editing && editing.keyword !== keyword) { delete r[editing.keyword] }
        r[keyword] = {
          reuse: mfReuse.checked,
          reload: mfReuse.checked && mfReload.checked,
          exact: mfReuse.checked && mfExact.checked,
          focus: mfFocus.checked
        }
        await saveKey("siteShortcutRules", serializeRulesJson(r))
      }
      await syncOrderToOptions()
      closeForm()
      render()
    })()
  }

  try {
    const saved = sessionStorage.getItem(STORE_HIST)
    if (saved) {
      const parsed = JSON.parse(saved) as { u?: MapSnapshot[]; r?: MapSnapshot[] }
      if (Array.isArray(parsed.u)) { undoStack = parsed.u }
      if (Array.isArray(parsed.r)) { redoStack = parsed.r }
    }
  } catch { /* ignore */ }
  syncUndoButtons()

  undoBtn.onclick = (): void => { void doUndo() }
  redoBtn.onclick = (): void => { void doRedo() }
  window.addEventListener("keydown", (ev): void => {
    const tag = (ev.target as HTMLElement | null)?.tagName
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") { return }
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
      const k = (ev.key || "").toLowerCase()
      if (k === "z" && !ev.shiftKey) {
        ev.preventDefault(); void doUndo()
      } else if (k === "y" || (k === "z" && ev.shiftKey)) {
        ev.preventDefault(); void doRedo()
      }
    }
  })

  filterEl.oninput = applyFilter
  window.addEventListener("hashchange", applyIncoming)
  const rt = (globalThis as { chrome?: { runtime?: { onMessage?: { addListener: (fn: (msg: { name?: string }, _sender: unknown, sendResponse: (r: boolean) => void) => void) => void } } } }).chrome?.runtime
  if (rt && rt.onMessage) {
    rt.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.name === "focusMapSearch") {
        filterEl.focus()
        filterEl.select()
        sendResponse(true)
      }
    })
  }
  render()
  applyIncoming()
}

void runMapPage()
