"""Browser regressions for the locally served web build. Uses isolated storage."""

import json
import os
import unittest

from playwright.sync_api import expect, sync_playwright


BASE = os.getenv("OPENBW_URL", "http://127.0.0.1:8000/")


class BrowserUI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.runtime = sync_playwright().start()
        engine = getattr(cls.runtime, os.getenv("OPENBW_ENGINE", "chromium"))
        cls.browser = engine.launch(channel=os.getenv("OPENBW_CHANNEL"))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.runtime.stop()

    def setUp(self):
        self.errors = []

    def tearDown(self):
        for context in self.browser.contexts:
            context.close()
        self.assertEqual(self.errors, [])

    def open_page(self, width=1366, height=768, touch=False, **options):
        page = self.browser.new_page(viewport={"width": width, "height": height},
                                     has_touch=touch, is_mobile=touch)
        page.set_default_timeout(10000)
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.route("https://**/*", lambda route: route.abort())
        if options:
            record = json.dumps({"version": 1, "options": options})
            page.add_init_script(f"localStorage.setItem('openbw-interface-v1', JSON.stringify({record}))")
        page.goto(BASE)
        page.wait_for_selector("#mode-campaign")
        return page

    def sandbox(self, page):
        page.click("#mode-sandbox")
        self.assertEqual(page.input_value("#map-select"), "./maps/Weave_v1.scx")
        page.click("#start-game")
        page.wait_for_selector("body.playing")
        page.wait_for_selector("#overlay", state="hidden")

    def move_locked(self, page, selector):
        rect = page.locator(selector).bounding_box()
        page.mouse.move(page.viewport_size["width"] - 1, page.viewport_size["height"] - 1)
        page.mouse.move(0, 0)
        page.mouse.move(rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 2)

    def test_layout(self):
        for width, height in [(320, 568), (390, 844), (667, 375), (844, 390),
                              (1024, 768), (1366, 768), (1920, 1080), (2560, 1440)]:
            with self.subTest(width=width):
                touch = width < 960
                page = self.open_page(width, height, touch)
                page.click("#campaign-codes summary")
                for field, button in [("campaign-code", "campaign-code-copy"),
                                      ("campaign-code-input", "campaign-code-apply")]:
                    a = page.locator("#" + field).bounding_box()
                    b = page.locator("#" + button).bounding_box()
                    self.assertAlmostEqual(a["y"], b["y"], delta=0.5)
                    self.assertEqual(a["height"], b["height"])
                    self.assertGreaterEqual(b["height"], 44 if touch else 40)
                for mode in ("campaign", "sandbox", "multiplayer"):
                    page.click("#mode-" + mode)
                    self.assertTrue(page.eval_on_selector("#overlay", "e => e.scrollWidth <= e.clientWidth"))
                    self.assertEqual(page.is_visible("#mp-host"), mode == "multiplayer")
                page.click("#start-navigation button")
                page.click("#tab-hud")
                for scale in (75, 100, 125, 150):
                    page.eval_on_selector('[data-preference="scale"]',
                                          """(e,value) => {e.value = value;
                                             e.dispatchEvent(new Event('input', {bubbles:true}))}""", scale)
                    self.assertTrue(page.eval_on_selector(".options-content", "e => e.scrollWidth <= e.clientWidth"))
                page.click("#options-cancel")
                page.close()

    def test_controls(self):
        for hud, first in (("compact", "#settingsbtn"), ("classic", "#mute")):
            with self.subTest(hud=hud):
                page = self.open_page(hud=hud, sound="pinned", fullscreen="pinned")
                self.sandbox(page)
                page.click(first, delay=80)
                if first == "#mute":
                    expect(page.locator("#mute")).to_have_attribute("aria-label", "Unmute sound")
                    page.click("#settingsbtn")
                expect(page.locator("#settings")).to_be_visible()
                page.click("#settings-close")
                for button in page.locator("#topbar button").all():
                    rect, svg = button.bounding_box(), button.locator(":scope > svg").bounding_box()
                    self.assertEqual(rect["height"], rect["width"])
                    for axis, dimension in [("x", "width"), ("y", "height")]:
                        self.assertAlmostEqual(rect[axis] + rect[dimension] / 2,
                                               svg[axis] + svg[dimension] / 2, delta=0.5)
                page.click("#opt-fullscreen")
                page.wait_for_function("!!document.fullscreenElement")
                page.mouse.click(650, 340)
                self.assertFalse(page.evaluate("!!document.pointerLockElement"))
                page.click("#settingsbtn")
                expect(page.locator("#settings")).to_be_visible()
                self.assertTrue(page.locator("#settingsbtn").evaluate("e => e.matches(':hover')"))
                page.click('[data-menu-open="more"]')
                page.focus("#opt-speed")
                page.keyboard.press("Home")
                expect(page.locator("#opt-speed")).to_have_value("167")
                page.click("#settings-back")
                page.focus("#menu-pause")
                page.keyboard.press("Space")
                expect(page.locator("#pausebtn")).to_have_attribute("aria-label", "Resume")
                page.mouse.click(650, 340)
                page.keyboard.press("Alt+Enter")
                page.wait_for_function("!document.fullscreenElement && !document.pointerLockElement")
                page.close()

    def test_fullscreen_menu_pointer(self):
        page = self.open_page()
        self.sandbox(page)
        page.click("#settingsbtn")
        page.click("#opt-fullscreen")
        page.wait_for_function("!!document.fullscreenElement")
        page.click("#settingsbtn")
        expect(page.locator("#settings")).to_be_visible()
        self.assertTrue(page.locator("#settingsbtn").evaluate("e => e.matches(':hover')"))
        self.assertFalse(page.locator("#opt-fullscreen").evaluate("e => e.matches(':hover')"))
        page.click('[data-menu-open="more"]')
        page.check("#opt-mouselock")
        page.click("#settings-close")
        page.mouse.click(650, 340)
        page.wait_for_function("!!document.pointerLockElement")
        self.move_locked(page, "#settingsbtn")
        page.mouse.down()
        page.mouse.up()
        page.wait_for_function("!document.pointerLockElement")
        expect(page.locator("#settings")).to_be_visible()

    def select_base(self, page):
        page.evaluate(r"""() => {
          const { x, memory } = window.__bw;
          const units = new Uint8Array(memory.buffer, x.openbw_debug_units());
          const lines = new TextDecoder().decode(units.subarray(0, units.indexOf(0))).split('\n');
          x.openbw_debug_select(Number(lines.find(row => row.includes('Command Center')).split('\t')[0]), 0);
        }""")
        page.wait_for_selector('#card [aria-label="SCV"]')

    def test_queue_and_tooltips(self):
        page = self.open_page()
        self.sandbox(page)
        self.select_base(page)
        page.keyboard.press("F10")
        page.click('[data-menu-open="more"]')
        page.check("#opt-mouselock")
        page.click("#settings-close")
        page.evaluate("document.querySelector('#screen').requestPointerLock()")
        page.wait_for_function("!!document.pointerLockElement")
        self.move_locked(page, "#screen")
        page.mouse.down()
        self.move_locked(page, "#settingsbtn")
        page.mouse.down(button="right")
        page.mouse.up()
        page.mouse.up(button="right")
        page.wait_for_function(r"""() => {
          const {x, memory} = window.__bw;
          const bytes = new Uint8Array(memory.buffer, x.openbw_debug_dump());
          return new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0))).includes('drag_selecting=0');
        }""")
        self.select_base(page)
        self.move_locked(page, '#card [aria-label="SCV"]')
        expect(page.locator("#hud-tip")).to_contain_text("SCV")
        page.mouse.down()
        page.mouse.up()
        page.wait_for_selector("#status .q")
        self.move_locked(page, "#status .q")
        page.mouse.down()
        page.mouse.up()
        expect(page.locator("#status .q")).to_have_count(0)
        expect(page.locator("#resources")).to_contain_text("50")
        self.move_locked(page, "#settingsbtn")
        page.mouse.down()
        page.mouse.up()
        page.wait_for_function("!document.pointerLockElement")
        page.click('[data-menu-open="more"]')
        expect(page.locator("#opt-mouselock")).to_be_checked()

    @unittest.skipUnless(os.getenv("OPENBW_PORTRAITS"), "Requires portraits.wasm")
    def test_archive_portraits(self):
        page = self.open_page(hud="classic")
        loads = []
        page.on("request", lambda request: loads.append(request.url) if "portraits.wasm" in request.url else None)
        self.sandbox(page)
        self.select_base(page)
        expect(page.locator("#classic-portrait-image")).to_be_visible()
        self.assertFalse(loads)
        page.click("#settingsbtn")
        page.click("#settings [data-options-open]")
        page.click("#tab-hud")
        page.select_option('[data-preference="portraits"]', "archive")
        page.click("#options-apply")
        movie = page.locator("#classic-movie")
        expect(movie).to_be_visible()
        expect(movie).to_have_attribute("data-unit", "106")
        page.evaluate(r"""() => {
          const {x, memory} = window.__bw;
          const units = new Uint8Array(memory.buffer, x.openbw_debug_units());
          const rows = new TextDecoder().decode(units.subarray(0, units.indexOf(0))).split('\n');
          x.openbw_debug_select(Number(rows.find(row => row.split('\t')[1] === 'SCV').split('\t')[0]), 0);
        }""")
        expect(movie).to_have_attribute("data-unit", "7")
        expect(movie).to_have_attribute("data-state", "responding")
        first = movie.evaluate("e => e.toDataURL()")
        page.wait_for_function("image => document.querySelector('#classic-movie').toDataURL() !== image", arg=first)
        expect(movie).to_have_attribute("data-state", "idle")
        page.mouse.click(660, 330, button="right")
        expect(movie).to_have_attribute("data-state", "responding")
        self.assertEqual(len(loads), 1)

    def test_missing_portrait_module(self):
        page = self.open_page(hud="classic", portraits="archive")
        page.route("**/portraits.wasm*", lambda route: route.fulfill(status=404))
        self.sandbox(page)
        self.select_base(page)
        expect(page.locator("#portrait-status")).to_contain_text("Using static portraits")
        expect(page.locator("#classic-portrait-image")).to_be_visible()
        expect(page.locator("#classic-movie")).to_be_hidden()

    def test_radio_portraits(self):
        page = self.open_page()
        page.click("#start-navigation button")
        page.click("#tab-hud")
        option = page.locator("#portrait-option")
        expect(option).to_be_hidden()
        page.select_option('[data-preference="hud"]', "classic")
        expect(option).to_be_visible()
        page.select_option('[data-preference="portraits"]', "radio")
        page.set_viewport_size({"width": 840, "height": 768})
        expect(option).to_be_hidden()
        page.set_viewport_size({"width": 1366, "height": 768})
        expect(option).to_be_visible()
        page.click("#options-apply")
        page.reload()
        self.sandbox(page)
        radio = page.locator("#classic-radio")
        expect(radio).to_be_hidden()
        self.select_base(page)
        expect(radio).to_be_visible()
        expect(radio).to_have_attribute("data-state", "responding")
        first = radio.evaluate("e => e.toDataURL()")
        page.wait_for_function("image => document.querySelector('#classic-radio').toDataURL() !== image", arg=first)
        expect(radio).to_have_attribute("data-state", "idle")
        page.click('#card [aria-label="SCV"]')
        expect(radio).to_have_attribute("data-state", "responding")
        page.click("#settingsbtn")
        page.click("#settings [data-options-open]")
        page.click("#tab-hud")
        page.select_option('[data-preference="portraits"]', "static")
        expect(radio).to_be_hidden()
        expect(page.locator("#classic-portrait-image")).to_be_visible()
        page.click("#options-cancel")
        expect(radio).to_be_visible()

    def test_touch_and_preferences(self):
        page = self.open_page(390, 844, True)
        page.tap("#start-navigation button")
        page.tap("#tab-actions")
        page.select_option('[data-preference="appearance"]', "contrast")
        page.tap("#tab-audio")
        page.focus("#master-volume")
        page.keyboard.press("Home")
        page.tap("#options-apply")
        page.reload()
        expect(page.locator("body")).to_have_attribute("data-appearance", "contrast")
        page.tap("#start-navigation button")
        page.tap("#tab-audio")
        expect(page.locator("#master-volume")).to_have_value("0")
        page.tap("#options-reset")
        expect(page.locator("#master-volume")).to_have_value("100")
        page.tap("#options-apply")
        expect(page.locator("body")).to_have_attribute("data-appearance", "contrast")
        self.sandbox(page)
        page.tap("#settingsbtn")
        page.set_viewport_size({"width": 844, "height": 390})
        page.tap('[data-menu-open="controls"]')
        expect(page.locator("#touch-zoom-in")).to_be_visible()
        self.assertLessEqual(page.locator("#settings").evaluate("e => e.getBoundingClientRect().bottom"), 390)

    def test_lobby_navigation(self):
        page = self.open_page()
        page.focus("#mode-campaign")
        page.keyboard.press("End")
        page.click("#mp-join")
        expect(page.locator("#mode-sandbox")).to_be_disabled()
        expect(page.locator("#mp-in-invite")).to_be_visible()
        page.click("#mp-cancel")
        expect(page.locator("#mp-host")).to_be_visible()
        page.click("#mode-sandbox")
        page.select_option("#solo-player", "2")
        page.click("#reset-setup")
        expect(page.locator("#solo-player")).to_have_value("1")

    def test_load_error(self):
        page = self.open_page()
        page.route("**/maps/Weave_v1.scx", lambda route: route.fulfill(status=404))
        page.click("#mode-sandbox")
        page.click("#start-game")
        page.wait_for_selector("#loading[data-failed]")
        expect(page.locator("#load-return")).to_be_visible()
        expect(page.locator("#bar")).to_be_hidden()

    def test_missing_map(self):
        page = self.open_page()
        page.route("https://**/*", lambda route: route.fulfill(
            status=404, headers={"Access-Control-Allow-Origin": "*"}))
        page.evaluate("""() => localStorage.setItem('openbw-sandbox-setup',
            JSON.stringify({file:document.querySelector('#map-select').options[1].value}))""")
        page.reload()
        page.click("#mode-sandbox")
        page.wait_for_function("document.querySelector('#map-select').options[1].disabled")
        expect(page.locator("#map-select")).to_have_value("./maps/Weave_v1.scx")
        expect(page.locator("#map-info")).to_contain_text("Bundled map")

    def test_independent_progress_codes(self):
        page = self.open_page()
        page.evaluate("""() => localStorage.setItem('openbw-campaign-progress-v2',
            JSON.stringify({version:2, victories:{bwprotoss01:true, bwprotoss02:true}}))""")
        page.reload()
        page.wait_for_selector("#mode-campaign")
        code = page.input_value("#campaign-code")
        self.assertEqual(code.split("-")[0], "b6c3c1")
        self.assertNotEqual(code.split("-")[1], "b6c3c1")
        other = self.open_page()
        other.click("#campaign-codes summary")
        other.fill("#campaign-code-input", "e62c8f")
        other.click("#campaign-code-apply")
        other.fill("#campaign-code-input", code)
        other.click("#campaign-code-apply")
        expect(other.locator("#campaign-progress")).to_contain_text("1 of 30")
        other.select_option("#campaign-edition", "bw")
        expect(other.locator("#campaign-progress")).to_contain_text("2 of 26")
        self.assertEqual(other.input_value("#mission-select"), "bwprotoss03")

    def test_play_tools(self):
        page = self.open_page(workers="pinned", groups="pinned", diagnostics="on", frameLimit="30")
        page.click("#mode-sandbox")
        page.click("#sandbox-library summary")
        page.click("#preview-map")
        page.wait_for_selector("#map-preview")
        self.assertGreater(page.locator("#map-preview").evaluate("c => c.width"), 32)
        page.fill("#setup-name", "Training")
        page.click("#save-setup")
        page.select_option("#setup-list", "0")
        page.click("#start-game")
        page.wait_for_selector("#play-shortcuts button")
        page.keyboard.press("Backquote")
        expect(page.locator("#wires canvas")).to_have_attribute("data-name", "SCV")
        page.keyboard.press("Control+1")
        expect(page.locator("#play-shortcuts")).to_contain_text("1 · 1")
        page.keyboard.press("Control+F2")
        read_camera = "() => [0,1].map(axis => window.__bw.x.openbw_camera(axis))"
        initial = page.evaluate(read_camera)
        page.mouse.move(600, 350)
        page.mouse.down(button="middle")
        page.mouse.move(600 + (120 if initial[0] else -120), 350, steps=4)
        page.mouse.up(button="middle")
        page.wait_for_timeout(100)
        self.assertNotEqual(initial, page.evaluate(read_camera))
        page.keyboard.press("F2")
        page.wait_for_function("expected => [0,1].every(i => window.__bw.x.openbw_camera(i) === expected[i])", arg=initial)
        expect(page.locator("#play-metrics")).to_contain_text("FPS")

    def test_preferences_transfer(self):
        page = self.open_page()
        page.click("#start-navigation button")
        page.click("#tab-actions")
        page.click('[data-preset="expanded"]')
        page.click("#tab-hud")
        page.get_by_text("Transfer preferences", exact=True).click()
        with page.expect_download() as download:
            page.click("#preferences-export")
        other = self.open_page()
        other.click("#start-navigation button")
        other.click("#tab-hud")
        other.get_by_text("Transfer preferences", exact=True).click()
        other.set_input_files("#preferences-import", download.value.path())
        expect(other.locator("#interface-options-status")).to_contain_text("Previewing")
        other.click("#options-apply")
        other.reload()
        expect(other.locator("body")).to_have_attribute("data-wire-health", "on")

    def test_restart_sandbox(self):
        page = self.open_page(1920, 1080, resolution="720")
        page.click("#mode-sandbox")
        page.click("#practice-options summary")
        page.check("#practice-resources")
        page.select_option("#solo-position", "1")
        page.click("#start-game")
        page.wait_for_selector("body.playing")
        page.click("#settingsbtn")
        page.click('[data-menu-open="more"]')
        page.once("dialog", lambda dialog: dialog.accept())
        page.click("#restart-sandbox")
        page.wait_for_url("**/?campaign=0")
        page.wait_for_selector("body.playing")
        expect(page.locator("#resources")).to_contain_text("2000")
        expect(page.locator("#screen")).to_have_attribute("height", "720")

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_named_save_transfer(self):
        page = self.open_page()
        page.click("#campaign-start")
        page.click("#briefing-begin")
        page.click("#settingsbtn")
        page.click("#menu-save")
        page.fill("#save-name", "First base")
        page.click("#save-game")
        expect(page.locator("#save-status")).to_contain_text("Saved to slot")
        page.click("#campaign-menu")
        with page.expect_download() as download:
            page.locator('button[aria-label*="Export First base"]').click()
        other = self.open_page()
        other.click("#save-management summary")
        other.set_input_files("#import-save", {"name": "broken.json", "mimeType": "application/json", "buffer": b"{}"})
        expect(other.locator("#import-status")).to_contain_text("Import failed")
        other.set_input_files("#import-save", download.value.path())
        expect(other.locator("#import-status")).to_contain_text("Imported")
        other.locator('button[aria-label*="Resume First base"]').click()
        other.wait_for_function("document.querySelector('#save-status').textContent.includes('restored')")

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_frozen_briefing(self):
        page = self.open_page(1920, 1080)
        page.evaluate("""() => {
          const ctx = document.querySelector('#screen').getContext('2d');
          const put = ctx.putImageData.bind(ctx);
          window.framesDrawn = 0;
          ctx.putImageData = (...args) => { window.framesDrawn++; return put(...args); };
        }""")
        page.click("#campaign-start")
        page.wait_for_selector("#briefing-play")
        page.keyboard.press("Tab")
        expect(page.locator("#briefing-begin")).to_be_focused()
        page.keyboard.press("F10")
        expect(page.locator("#settings")).to_be_hidden()
        page.click("#briefing-play")
        page.wait_for_selector("#briefing-transcript:not([hidden])")
        page.click("#briefing-pause")
        expect(page.locator("#briefing-state")).to_have_text("Paused")
        page.click("#briefing-advance")
        expect(page.locator("#briefing-transcript p")).to_have_count(2)
        self.assertEqual(page.evaluate("framesDrawn"), 1)
        page.click("#briefing-begin")
        page.wait_for_function("framesDrawn > 3")

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_rotating_saves(self):
        page = self.open_page()
        page.click("#campaign-start")
        page.click("#briefing-begin")
        page.wait_for_function("document.querySelector('#save-status').textContent.includes('Autosaved')")
        for _ in range(3):
            page.wait_for_timeout(250)
            page.click("#pausebtn")
            page.wait_for_timeout(150)
            page.click("#pausebtn")
        page.keyboard.press("F5")
        expect(page.locator("#save-status")).to_contain_text("Quick saved")
        saves = page.evaluate("""async () => (await import('./campaign-saves.js')).listCampaignSaves()""")
        self.assertEqual([s["key"] for s in saves], ["quick:terran01", "auto:terran01", "older:terran01", "oldest:terran01"])
        self.assertGreater(saves[1]["frame"], saves[2]["frame"])
        self.assertGreater(saves[2]["frame"], saves[3]["frame"])
        page.click("#settingsbtn")
        page.click("#menu-save")
        page.click("#campaign-menu")
        page.wait_for_selector("#campaign-resume")
        page.click("#campaign-start")
        with page.expect_event("dialog") as prompt:
            page.once("dialog", lambda dialog: dialog.dismiss())
            page.click("#briefing-begin")
        self.assertIn("Restart", prompt.value.message)
        expect(page.locator("#mission-briefing")).to_be_visible()
        page.click("#briefing-return")
        page.wait_for_selector("#campaign-resume")
        self.assertEqual(page.locator(".campaign-save-row").count(), 4)
        page.locator('button[aria-label*="Previous autosave"]').first.click()
        page.wait_for_function("document.querySelector('#save-status').textContent.includes('restored')")

    @unittest.skipUnless(os.getenv("OPENBW_MULTIPLAYER"), "Requires local signalling server")
    def test_connected_lobby(self):
        host, guest = self.open_page(), self.open_page()
        for page in (host, guest):
            page.set_default_timeout(25000)
            page.click("#mode-multiplayer")
        host.click("#mp-host")
        host.wait_for_function("document.querySelector('#mp-out').value.length === 8")
        guest.click("#mp-join")
        guest.fill("#mp-in-invite", host.input_value("#mp-out"))
        guest.click("#mp-accept")
        guest.wait_for_selector("#lobby-chat-input")
        host.fill("#lobby-chat-input", "Ready?")
        host.press("#lobby-chat-input", "Enter")
        expect(guest.locator("#lobby-chat-log")).to_contain_text("Ready?")
        guest.check("#mp-ready")
        host.check("#mp-ready")
        host.click("#mp-start")
        for page in (host, guest):
            page.wait_for_function("window.__bw?.x.openbw_frame() > 5")
        guest.close()
        host.wait_for_function("document.body.innerText.match(/disconnect|opponent|victory|left the game/i)")

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_group_selection(self):
        for hud in ("compact", "classic"):
            with self.subTest(hud=hud):
                page = self.open_page(1920, 1080, hud=hud)
                page.click("#campaign-start")
                page.click("#briefing-begin")
                tiles = page.locator("#wires canvas")
                for width, index in [(1920, 0), (980, -1)]:
                    page.set_viewport_size({"width": width, "height": 768})
                    page.evaluate(r"""() => {
                      const {x, memory} = window.__bw;
                      const units = new Uint8Array(memory.buffer, x.openbw_debug_units());
                      const rows = new TextDecoder().decode(units.subarray(0, units.indexOf(0))).split('\n');
                      rows.map(row => row.split('\t')).filter(([, name, owner]) =>
                        owner === '1' && ['Marine', 'SCV'].includes(name))
                        .forEach(([id], i) => x.openbw_debug_select(Number(id), i ? 1 : 0));
                    }""")
                    expect(tiles).to_have_count(10)
                    if width == 1920:
                        tiles.first.click(modifiers=["Shift"])
                        expect(tiles).to_have_count(9)
                        tiles.first.click(modifiers=["Control"])
                        page.wait_for_function("document.querySelectorAll('#wires canvas').length === 4")
                        self.assertTrue(page.locator("#wires canvas").evaluate_all(
                            "tiles => tiles.every(tile => tile.dataset.name === 'Marine')"))
                    if width == 1920:
                        page.wait_for_function("""() => {
                          const wires = document.querySelector('#wires');
                          return wires.scrollWidth <= wires.clientWidth;
                        }""")
                    target = tiles.nth(index)
                    unit_id = target.get_attribute("data-id")
                    target.click()
                    expect(tiles).to_have_count(1)
                    expect(tiles).to_have_attribute("data-id", unit_id)
                page.close()

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN") and os.getenv("OPENBW_PORTRAITS"),
                         "Requires prepared terran01 mission and portraits.wasm")
    def test_briefing_portraits(self):
        page = self.open_page(hud="classic", portraits="archive")
        requests = []
        page.on("request", lambda req: requests.append(req.url) if "portraits.wasm" in req.url else None)
        page.click("#campaign-start")
        page.click("#briefing-play")
        movie = page.locator("#briefing-movie")
        expect(movie).to_be_visible()
        expect(page.locator("#briefing-portrait")).to_be_hidden()
        expect(movie).to_have_attribute("data-state", "responding")
        first = movie.evaluate("e => e.toDataURL()")
        page.wait_for_function("frame => document.querySelector('#briefing-movie').toDataURL() !== frame", arg=first)
        page.click("#briefing-play")
        expect(movie).to_have_attribute("data-state", "idle")
        expect(movie).to_have_attribute("data-state", "responding")
        page.click("#briefing-begin")
        expect(movie).to_be_hidden()
        self.select_base(page)
        expect(page.locator("#classic-movie")).to_be_visible()
        self.assertEqual(len(requests), 1)

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_briefing_reduced_motion(self):
        page = self.open_page(390, 844, True)
        page.emulate_media(reduced_motion="reduce")
        page.click("#campaign-start")
        page.click("#briefing-play")
        expect(page.locator("#briefing-portrait")).to_be_visible()
        expect(page.locator("#briefing-movie")).to_be_hidden()

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_campaign_save(self):
        page = self.open_page()
        page.click("#campaign-start")
        page.click("#briefing-begin")
        page.wait_for_function("document.querySelector('#autosave-disk').getAnimations().length > 0")
        disk = page.locator("#autosave-disk")
        self.assertEqual(disk.evaluate("e => e.getAnimations()[0].effect.getTiming().iterations"), 2)
        expect(disk.locator("svg")).to_be_visible()
        expect(page.locator("#save-feedback")).to_be_hidden()
        expect(page.locator("#save-status")).to_contain_text("Autosaved at")
        page.wait_for_function("document.querySelector('#autosave-disk').getAnimations().length === 0")
        expect(disk).to_have_css("opacity", "0")
        page.click("#settingsbtn")
        page.click("#menu-save")
        page.click("#save-game")
        expect(page.locator("#save-status")).to_contain_text("Saved to slot 1")
        expect(page.locator("#save-feedback")).to_be_visible()
        page.evaluate("""async () => {
          const storage = await import('./campaign-saves.js');
          const saved = await storage.readCampaignSave('slot:1');
          for (const expected of [null, saved.savedAt - 1]) {
            try { await storage.writeCampaignSave('slot:1', saved, expected); }
            catch (error) { if (error.message.includes('slot changed')) continue; throw error; }
            throw new Error('Stale save confirmation was accepted');
          }
        }""")
        with page.expect_event("dialog") as prompt:
            page.once("dialog", lambda dialog: dialog.dismiss())
            page.click("#save-game")
        self.assertIn("Replace", prompt.value.message)
        page.click("#campaign-menu")
        page.wait_for_selector("#campaign-resume")
        page.click("#campaign-resume")
        page.wait_for_function("document.querySelector('#save-status').textContent.includes('restored')")
        page.evaluate("""async () => {
          const storage = await import('./campaign-saves.js');
          const saved = await storage.readCampaignSave('slot:1');
          const changed = storage.sealCampaignSave({...saved, savedAt:Date.now(), checksum:saved.checksum === 0 ? 1 : 0});
          await storage.writeCampaignSave('slot:1', changed, saved.savedAt);
        }""")
        page.goto(BASE + "?mission=terran01&autostart=1&resume=slot%3A1")
        page.wait_for_selector("#loading[data-failed]")
        page.wait_for_function("!!window.__bw")
        expect(page.locator("#load-retry")).to_be_focused()
        page.keyboard.press("Tab")
        expect(page.locator("#load-return")).to_be_focused()
        page.keyboard.press("Shift+Tab")
        expect(page.locator("#load-retry")).to_be_focused()


if __name__ == "__main__":
    unittest.main()
