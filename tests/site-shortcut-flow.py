"""Exercise local site-shortcut behavior in an isolated Chrome profile."""

import os
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (b'<html><body><script>setTimeout(() => location.href="/home", 400)</script></body></html>'
                if self.path.startswith('/late-home') else
                b'<html><body><input name="filter_name" style="display:none"><input name="filter_name" id="book-search" placeholder="kitap adi, yazar veya yayinevi ara"></body></html>'
                if self.path.startswith('/book-home') else
                b'<html><body><input type="text" id="other" autofocus><input type="search" id="query"></body></html>'
                if self.path.startswith('/autofocus-home') else
                b'<html><body><input type="text" id="other"><input type="search" id="query"><input type="search" id="secondary"><span>alpha</span></body></html>')
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}"
extension = Path(__file__).resolve().parents[1] / "dist"
chrome = Path(os.environ["LOCALAPPDATA"]) / "ms-playwright/chromium-1234/chrome-win64/chrome.exe"
ext_id = "hfjbmagddngcpeloejdejnfgbamkjaeg"

try:
    with tempfile.TemporaryDirectory(prefix="vimium-shortcut-") as profile:
        with sync_playwright() as playwright:
            context = playwright.chromium.launch_persistent_context(
                profile,
                executable_path=str(chrome),
                headless=False,
                args=[
                    "--no-first-run",
                    f"--disable-extensions-except={extension}",
                    f"--load-extension={extension}",
                ],
            )
            options = context.new_page()
            options.goto(f"chrome-extension://{ext_id}/pages/options.html")
            options.wait_for_timeout(1200)
            assert options.locator("#siteShortcutDelaySeconds").input_value() == "2"
            assert options.locator("#siteShortcutSpaceHome").is_checked()
            assert options.locator("#siteShortcutSelectedPrompt").is_checked()
            assert options.locator("#siteShortcutDirectHome").is_checked()
            assert options.locator("#siteShortcutFocusHome").is_checked()

            def fill_option(selector, value):
                options.locator(selector).evaluate(
                    "(el, value) => { el.value = value; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); }",
                    value,
                )

            def toggle_option(selector, checked):
                options.bring_to_front()
                options.locator(selector).evaluate(
                    "(el, checked) => { el.checked = checked; el.dispatchEvent(new Event('change', {bubbles:true})); }",
                    checked,
                )
                assert options.locator("#saveOptions").is_enabled()
                options.locator("#saveOptions").click(force=True)
                options.wait_for_timeout(400)

            def set_seconds(seconds):
                options.bring_to_front()
                options.locator("#siteShortcutDelaySeconds").fill(str(seconds))
                assert options.locator("#saveOptions").is_enabled()
                options.locator("#saveOptions").click(force=True)
                options.wait_for_timeout(400)

            fill_option("#searchEngines", f"zz: {base}/search?q=%s blank={base}/home Test")
            fill_option("#keyMappings", "unmapAll\nmap p autoOpen copied=false keyword=zz\n"
                        "map q Vomnibar.activateInNewTab keyword=zz engines=search\n"
                        "map P autoOpen homeOnly=true copied=false keyword=zz\n")
            assert options.locator("#saveOptions").is_enabled()
            options.locator("#saveOptions").click(force=True)
            options.wait_for_timeout(1000)
            page = context.new_page()
            page.goto(base + "/start")
            page.bring_to_front()
            page.wait_for_timeout(1000)
            page.keyboard.press("p")
            home = context.wait_for_event("page", timeout=5000)
            home.wait_for_load_state()
            assert home.url == base + "/home", home.url
            home.wait_for_timeout(500)
            home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)

            page.bring_to_front()
            page.keyboard.press("q")
            prompt_home = context.wait_for_event("page", timeout=5000)
            assert prompt_home.url == base + "/home", prompt_home.url
            prompt_home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)

            page.bring_to_front()
            page.keyboard.press("q")
            page.wait_for_timeout(400)
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Enter")
            enter_home = opened.value
            assert enter_home.url == base + "/home", enter_home.url
            enter_home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)

            set_seconds(10)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("p")
            page.wait_for_timeout(400)
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Space")
            space_home = opened.value
            space_home.wait_for_load_state()
            assert space_home.url == base + "/home", space_home.url
            space_home.wait_for_timeout(500)
            space_home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)

            set_seconds(0)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("p")
            page.wait_for_timeout(400)
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Space")
            independent_home = opened.value
            assert independent_home.url == base + "/home", independent_home.url
            independent_home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)

            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("q")
            page.wait_for_timeout(400)
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Space")
            prompt_space_home = opened.value
            assert prompt_space_home.url == base + "/home", prompt_space_home.url
            prompt_space_home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)

            toggle_option("#siteShortcutSpaceHome", False)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            home_count = len([p for p in context.pages if p.url == base + "/home"])
            page.keyboard.press("p")
            page.wait_for_timeout(400)
            page.keyboard.press("Space")
            page.wait_for_timeout(500)
            assert len([p for p in context.pages if p.url == base + "/home"]) == home_count
            toggle_option("#siteShortcutSpaceHome", True)
            set_seconds(2)
            home_count = len([p for p in context.pages if p.url == base + "/home"])

            page.bring_to_front()
            page.keyboard.press("p")
            page.wait_for_timeout(400)
            page.keyboard.type("alpha")
            page.wait_for_timeout(2300)
            assert len([p for p in context.pages if p.url == base + "/home"]) == home_count

            set_seconds(0)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("p")
            page.wait_for_timeout(2300)
            assert len([p for p in context.pages if p.url == base + "/home"]) == home_count

            set_seconds(1)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.locator("span").evaluate("el => { const range = document.createRange(); range.selectNodeContents(el); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }")
            started = time.monotonic()
            with context.expect_page(timeout=6000) as opened:
                page.keyboard.press("p")
            selected_result = opened.value
            assert time.monotonic() - started < 2.8
            selected_result.wait_for_load_state()
            assert selected_result.url == base + "/search?q=alpha", selected_result.url
            set_seconds(0)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.locator("span").evaluate("el => { const range = document.createRange(); range.selectNodeContents(el); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }")
            page.keyboard.press("p")
            page.wait_for_timeout(3400)
            assert len([p for p in context.pages if p.url == base + "/search?q=alpha"]) == 1

            page.reload()
            page.wait_for_timeout(500)
            page.locator("span").evaluate("el => { const range = document.createRange(); range.selectNodeContents(el); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }")
            page.keyboard.press("p")
            page.wait_for_timeout(400)
            prompt = next(frame for frame in page.frames if "vomnibar.html" in frame.url)
            assert prompt.locator("#input").evaluate(
                "el => [el.value, el.selectionStart, el.selectionEnd]"
            ) == ["zz alpha ", 9, 9]
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Space")
            assert opened.value.url == base + "/search?q=alpha", opened.value.url

            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.locator("span").evaluate("el => { const range = document.createRange(); range.selectNodeContents(el); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }")
            page.keyboard.press("p")
            page.wait_for_timeout(400)
            page.keyboard.type("beta")
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Enter")
            assert parse_qs(urlparse(opened.value.url).query).get("q") == ["alpha beta"]

            toggle_option("#siteShortcutSelectedPrompt", False)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.locator("span").evaluate("el => { const range = document.createRange(); range.selectNodeContents(el); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }")
            page.keyboard.press("p")
            direct_result = context.wait_for_event("page", timeout=3000)
            direct_result.wait_for_load_state()
            assert direct_result.url == base + "/search?q=alpha", direct_result.url

            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("P")
            direct_home = context.wait_for_event("page", timeout=3000)
            direct_home.wait_for_load_state()
            assert direct_home.url == base + "/home", direct_home.url
            direct_home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)

            fill_option("#searchEngines", f"zz: {base}/search?q=%s blank={base}/late-home Test")
            assert options.locator("#saveOptions").is_enabled()
            options.locator("#saveOptions").click(force=True)
            options.wait_for_timeout(400)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("P")
            redirected_home = context.wait_for_event("page", timeout=3000)
            redirected_home.wait_for_url(base + "/home", timeout=5000)
            redirected_home.wait_for_function("document.activeElement?.id === 'query'", timeout=5000)
            fill_option("#searchEngines", f"zz: {base}/search?q=%s blank={base}/book-home Test")
            assert options.locator("#saveOptions").is_enabled()
            options.locator("#saveOptions").click(force=True)
            options.wait_for_timeout(400)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("P")
            book_home = context.wait_for_event("page", timeout=3000)
            book_home.wait_for_function("document.activeElement?.id === 'book-search'", timeout=5000)
            fill_option("#searchEngines", f"zz: {base}/search?q=%s blank={base}/autofocus-home Test")
            assert options.locator("#saveOptions").is_enabled()
            options.locator("#saveOptions").click(force=True)
            options.wait_for_timeout(400)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("P")
            autofocus_home = context.wait_for_event("page", timeout=3000)
            autofocus_home.wait_for_function("document.activeElement?.id === 'query'", timeout=5000)
            fill_option("#searchEngines", f"zz: {base}/search?q=%s blank={base}/home Test")
            assert options.locator("#saveOptions").is_enabled()
            options.locator("#saveOptions").click(force=True)
            options.wait_for_timeout(400)

            options.bring_to_front()
            options.keyboard.press("Escape")
            options.locator("#siteShortcutFocusHome + span").click()
            assert not options.locator("#siteShortcutFocusHome").is_checked()
            options.locator("#saveOptions").click(force=True)
            options.reload()
            options.wait_for_timeout(500)
            assert not options.locator("#siteShortcutFocusHome").is_checked()
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("P")
            unfocused_home = context.wait_for_event("page", timeout=3000)
            unfocused_home.wait_for_load_state()
            assert unfocused_home.url == base + "/home", unfocused_home.url
            unfocused_home.wait_for_timeout(500)
            assert not unfocused_home.evaluate("() => document.activeElement?.id === 'query'")

            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("q")
            page.wait_for_timeout(400)
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Enter")
            unfocused_enter_home = opened.value
            unfocused_enter_home.wait_for_load_state()
            assert unfocused_enter_home.url == base + "/home", unfocused_enter_home.url
            unfocused_enter_home.wait_for_timeout(500)
            assert not unfocused_enter_home.evaluate("() => document.activeElement?.id === 'query'")

            options.bring_to_front()
            options.keyboard.press("Escape")
            options.locator("#siteShortcutFocusHome + span").click()
            options.locator("#saveOptions").click(force=True)
            options.reload()
            options.wait_for_timeout(500)
            assert options.locator("#siteShortcutFocusHome").is_checked()
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("P")
            focused_again = context.wait_for_event("page", timeout=3000)
            focused_again.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)

            toggle_option("#siteShortcutDirectHome", False)
            toggle_option("#siteShortcutSpaceHome", False)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("p")
            page.wait_for_timeout(400)
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Enter")
            enter_without_timer_or_space = opened.value
            assert enter_without_timer_or_space.url == base + "/home", enter_without_timer_or_space.url
            enter_without_timer_or_space.wait_for_function(
                "document.activeElement?.id === 'query'", timeout=3000)
            toggle_option("#siteShortcutDirectHome", True)
            toggle_option("#siteShortcutSpaceHome", True)
            toggle_option("#siteShortcutFocusHome", False)

            toggle_option("#siteShortcutDirectHome", False)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            home_count = len([p for p in context.pages if p.url == base + "/home"])
            page.keyboard.press("P")
            page.wait_for_timeout(2300)
            assert len([p for p in context.pages if p.url == base + "/home"]) == home_count

            fill_option("#keyMappings", "unmapAll\nmapKey <c-g:n> <v-open>\n"
                        "map f focusInput match=\"input[type=search]\" firstMatch=true\n"
                        "run <v-open>zz <v-ask>zz\n"
                        "run <v-open>f focusInput match=\"input[type=search],input[name=search_query],input[name=q],[role=searchbox]\" firstMatch=true\n"
                        "run <v-ask>zz Vomnibar.activateInNewTab keyword=\"zz\" engines=\"search\"\n")
            assert options.locator("#saveOptions").is_enabled()
            options.locator("#saveOptions").click(force=True)
            options.wait_for_timeout(400)
            page.bring_to_front()
            page.reload()
            page.wait_for_timeout(500)
            page.keyboard.press("Shift+f")
            page.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)
            page.locator("#query").evaluate("el => el.blur()")
            page.keyboard.press("Control+g")
            page.keyboard.type("zz")
            page.wait_for_timeout(400)
            with context.expect_page(timeout=3000) as opened:
                page.keyboard.press("Space")
            exact_shortcut_home = opened.value
            assert exact_shortcut_home.url == base + "/home", exact_shortcut_home.url
            exact_shortcut_home.wait_for_timeout(500)
            assert not exact_shortcut_home.evaluate("() => document.activeElement?.id === 'query'")
            exact_shortcut_home.bring_to_front()
            exact_shortcut_home.reload()
            exact_shortcut_home.wait_for_timeout(700)
            exact_shortcut_home.keyboard.press("f")
            exact_shortcut_home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)
            exact_shortcut_home.locator("#query").evaluate("el => el.blur()")
            exact_shortcut_home.keyboard.press("Control+g")
            exact_shortcut_home.keyboard.press("f")
            exact_shortcut_home.wait_for_function("document.activeElement?.id === 'query'", timeout=3000)
            print("Site-shortcut options, Space navigation, and delay settings passed.")
            context.close()
finally:
    server.shutdown()
