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
        cls.browser = cls.runtime.chromium.launch(channel=os.getenv("OPENBW_CHANNEL"))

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
