import {
  fgCache, isEnabled_, VTr, isAlive_, timeout_, clearTimeout_, interval_, isLocked_, OnChrome, getTime, esc, doc
} from "../lib/utils"
import { handler_stack } from "../lib/keyboard_utils"
import { isHTML_, createElement_, setClassName_s, appendNode_s, setVisibility_s, toggleClass_s } from "../lib/dom_utils"
import { ui_box, ensureBorder, addUIElement, adjustUI, getBoxTagName_old_cr } from "./dom_ui"
import { allHints, isHintsActive, hintManager, setMode as setHintMode, hintMode_ } from "./link_hints"
import { insert_global_, passAsNormal, raw_insert_lock, readonlyFocused_, set_readonlyFocused_ } from "./insert"
import { visual_mode_name } from "./visual"
import { find_box } from "./mode_find"
import { currentKeys, buildPrefixHint, PrefixHintData, selectPrefixKey } from "./key_handler"

let tweenId: ValidIntervalID = TimerID.None, tweenStart = 0
let box: HTMLDivElement | HTMLBodyElement | null = null
let $text: Text = null as never
let $wk: HTMLDivElement | null = null
let text = ""
let opacity_: 0 | 0.25 | 0.5 | 0.75 | 1 = 0, dom_opacity_: number = 1
let timer: ValidTimeoutID = TimerID.None

export { box as hud_box, text as hud_text, opacity_ as hud_opacity, timer as hud_tipTimer }

export const hudTip = (tid: kTip | HintMode, duration?: 0 | 0.0001 | 1 | 2, args?: Array<string | number> | string
    , embed?: 1): void => {
  hudShow(tid, args, embed)
  text && (timer = timeout_(hudHide
      , ((duration || (tid === kTip.copiedIs && (find_box || visual_mode_name) ? 0.5 : 1.5)) * 1000) | 0))
}
const clearWhichKey = (): void => {
  if ($wk) {
    $wk.remove()
    $wk = null
  }
  if (box) {
    toggleClass_s(box, "WK", 0)
    toggleClass_s(box, "WKH", 0)
  }
}

const mkSpan = (cls: string, txt: string): HTMLSpanElement => {
  const el = createElement_("span")
  setClassName_s(el, cls)
  appendNode_s(el, new Text(txt))
  return el
}

const bindWkClick = (el: HTMLElement, code: string, isGroup?: boolean): void => {
  el.onmousedown = (ev): void => {
    ev.preventDefault()
    ev.stopPropagation()
    selectPrefixKey(code, isGroup)
  }
}

export const hudShowWhichKey = (data: PrefixHintData): void => {
  if (!isHTML_()) { return }
  text = " "
  opacity_ = 1
  clearTimeout_(timer)
  timer = TimerID.None
  tweenId || (tweenId = interval_(tween, 40), tweenStart = getTime())
  if (!box) {
    box = createElement_(OnChrome && Build.MinCVer < BrowserVer.MinForcedColorsMode ? getBoxTagName_old_cr() : "div")
    setClassName_s(box, "R HUD WK" + (data.isHome ? " WKH" : "") + fgCache.d)
    appendNode_s(box, $text = new Text(""))
    toggleOpacity(0)
    ui_box || ensureBorder()
    addUIElement(box, allHints ? AdjustType.NotAdjust : AdjustType.DEFAULT)
  } else {
    $text.data = ""
    toggleClass_s(box, "HL", 0)
    toggleClass_s(box, "WK", 1)
    toggleClass_s(box, "WKH", data.isHome ? 1 : 0)
  }
  $wk && $wk.remove()
  const root = createElement_("div")
  setClassName_s(root, "WKB")
  const head = createElement_("div")
  setClassName_s(head, "WKT")
  const modePill = mkSpan("WKM" + (data.typed ? " WKCk" : ""), data.isHome ? "Ctrl+Shift+G" : "Ctrl+G")
  data.typed && bindWkClick(modePill, "__back__")
  appendNode_s(head, modePill)
  if (data.typed) {
    appendNode_s(head, mkSpan("WKP", data.typed))
  }
  appendNode_s(head, mkSpan("WKA", "›"))
  const hintLbl = mkSpan("WKS WKCk", data.typed ? "tıkla veya tuşla · Esc" : "tıkla veya harf seç · Esc")
  bindWkClick(hintLbl, "__cancel__")
  appendNode_s(head, hintLbl)
  appendNode_s(root, head)

  const grid = createElement_("div")
  setClassName_s(grid, "WKG")
  for (const item of data.items) {
    const chip = createElement_("span")
    setClassName_s(chip, "WKI" + (item.isGroup ? " WKIg" : ""))
    bindWkClick(chip, item.code, item.isGroup)
    const kbd = createElement_("span")
    setClassName_s(kbd, "WKK")
    if (data.typed && item.code.startsWith(data.typed)) {
      appendNode_s(kbd, mkSpan("WKD", data.typed))
      const rest = item.code.slice(data.typed.length)
      rest && appendNode_s(kbd, mkSpan("WKN", rest))
    } else {
      appendNode_s(kbd, mkSpan("WKN", item.code))
    }
    appendNode_s(chip, kbd)
    item.desc && appendNode_s(chip, mkSpan("WKL", item.desc))
    if (item.isGroup && item.count && item.count > 1) {
      appendNode_s(chip, mkSpan("WKC", "+" + (item.count - 1)))
    }
    appendNode_s(grid, chip)
  }
  if (data.more > 0) {
    const morePill = mkSpan("WKM2 WKCk", "+" + data.more + " daha")
    bindWkClick(morePill, "__more__")
    appendNode_s(grid, morePill)
  }
  appendNode_s(root, grid)
  appendNode_s(box, $wk = root)
}

export const hudShow = (tid: kTip | HintMode, args?: Array<string | number> | string
    , embed?: boolean | BOOL | TimerType.fake | void): void => {
  if (!isHTML_()) { return; }
  text = VTr(tid, args);
  opacity_ = 1;
  clearTimeout_(timer)
  timer = TimerID.None
  embed || tweenId || (tweenId = interval_(tween, 40), tweenStart = getTime())
  if (box) {
    clearWhichKey()
    toggleClass_s(box, "HL", text.length > 36 ? 1 : 0)
    if (embed || dom_opacity_) { $text.data = text }
    embed && toggleOpacity(1)
    return
  }
  box = createElement_(OnChrome && Build.MinCVer < BrowserVer.MinForcedColorsMode ? getBoxTagName_old_cr() : "div")
  setClassName_s(box, "R HUD" + (text.length > 36 ? " HL" : "") + fgCache.d)
  appendNode_s(box, $text = new Text(text)) // lgtm [js/superfluous-trailing-arguments]
  if (!embed) {
    toggleOpacity(0)
    ui_box || ensureBorder() // safe to skip `getZoom_`
  }
  addUIElement(box, allHints ? AdjustType.NotAdjust : AdjustType.DEFAULT)
}

const tween = (fake?: TimerType.fake): void => { // safe-interval
  let opacity = OnChrome && Build.MinCVer < BrowserVer.MinNo$TimerType$$Fake && fake ? 0 : dom_opacity_
  if (opacity === opacity_) { /* empty */ }
  else if (opacity === 0) {
    if (!$wk) { $text.data = text; }
    toggleOpacity(OnChrome && Build.MinCVer < BrowserVer.MinNo$TimerType$$Fake && fake || fgCache.m ? 1 : 0.25)
    fake && (tweenId = 0)
    return adjustUI();
  } else if (!fgCache.m && !doc.hidden && getTime() - tweenStart < 996) {
    // in "efficiency mode" of MS Edge 98, step of interval or following timeout may be increased into 1 second
    opacity += opacity < opacity_ ? 0.25 : -0.25;
  } else {
    opacity = opacity_;
  }
  if (opacity) {
    toggleOpacity(opacity)
  } else {
    hudHide(TimerType.noTimer)
  }
  if (opacity !== opacity_) { return }
  clearTimeout_(tweenId)
  tweenId = 0;
}

export const hudHide = (info?: TimerType.fake | TimerType.noTimer | void): void => {
  const n = handler_stack.length
  clearTimeout_(timer)
  timer = TimerID.None
  opacity_ = 0; text = ""
  if (n && handler_stack[n - 1] === kHandler.onTopNormal) {
      const hint = buildPrefixHint()
      hint ? hudShowWhichKey(hint) : hudShow(kTip.onTopNormal, currentKeys)
  } else if (!find_box && isHintsActive && !hintManager) {
      setHintMode(hintMode_)
  } else if (!find_box && visual_mode_name) {
      hudShow(kTip.inVisualMode, VTr(kTip.OFFSET_VISUAL_MODE + visual_mode_name), info)
  } else if (!find_box && insert_global_ && insert_global_.h) {
      hudShow(kTip.raw, insert_global_.h)
  } else if (passAsNormal) {
      esc!(HandlerResult.RefreshPassAsNormal)
  } else if (readonlyFocused_ > 0 && set_readonlyFocused_(raw_insert_lock ? 1 : 0) && !fgCache.h) {
    hudShow(kTip.readOnly)
  }
  else if (!box) { /* empty */ }
  else if ((OnChrome && Build.MinCVer < BrowserVer.MinNo$TimerType$$Fake ? info === TimerType.noTimer : info)
      || !isEnabled_) {
    toggleOpacity(0)
    $text.data = "";
    clearWhichKey()
    toggleClass_s(box, "HL", 0)
    isEnabled_ && isLocked_ < Frames.Flags.lockedAndDisabled || adjustUI(2)
  }
  else if (!tweenId && isAlive_) {
    tweenId = interval_(tween, 40);
    tweenStart = getTime()
  }
}

export const toggleOpacity = (opacity: number): void => {
  dom_opacity_ = opacity
  box!.style.opacity = opacity < 1 ? opacity as number | string as string : ""
  setVisibility_s(box!, !!opacity)
}
