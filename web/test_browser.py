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
                for button in page.locator("#topbar button:visible").all():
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

    def test_touch_toolbar_scale(self):
        page = self.open_page(844, 390, True)
        self.sandbox(page)
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        for scale, face in [(100, 33), (75, 28), (125, 41.25), (150, 44)]:
            with self.subTest(scale=scale):
                if scale != 100:
                    page.tap("#settingsbtn")
                    page.tap("#settings [data-options-open]")
                    page.tap("#tab-hud")
                    page.locator('[data-preference="scale"]').evaluate("""(el, value) => {
                        el.value = value;
                        el.dispatchEvent(new Event('input', {bubbles: true}));
                    }""", scale)
                    page.tap("#options-apply")
                self.assert_touch_targets(page, "#topbar button")
                sizes = page.locator("#pausebtn,#settingsbtn,#touch-tools").evaluate_all("""buttons => buttons.map(b => {
                    const face = getComputedStyle(b, '::before');
                    return parseFloat(face.width) + 2 * parseFloat(face.borderLeftWidth);
                })""")
                for width in sizes:
                    self.assertAlmostEqual(width, face, delta=0.5)
                if scale == 100:
                    centers = page.locator("#pausebtn,#settingsbtn,#touch-tools").evaluate_all(
                        "buttons => buttons.map(b => b.getBoundingClientRect().left + b.offsetWidth / 2)")
                    for first, second in zip(centers, centers[1:]):
                        self.assertAlmostEqual(second - first - face, 11, delta=0.5)
                page.tap("#pausebtn", position={"x": 2, "y": 22})
                expect(page.locator("#pausebtn")).to_have_attribute("aria-label", "Resume")
                page.tap("#pausebtn")
                page.tap("#touch-tools")
                expect(page.locator("#quick-panel")).to_be_visible()
                page.touchscreen.tap(422, 270)
                expect(page.locator("#quick-panel")).to_be_hidden()

    def assert_minimap_frame(self, page):
        # Check actual artwork pixels on both sides of each edge of the square opening.
        edges = page.locator("#classic-minimap").evaluate("""map => {
          const frame = document.querySelector('#classic-frame');
          const ctx = frame.getContext('2d');
          const rect = map.getBoundingClientRect(), art = frame.getBoundingClientRect();
          const x = Math.round(rect.left - art.left), y = Math.round(rect.top - art.top);
          const w = Math.round(rect.width), h = Math.round(rect.height);
          const cx = x + Math.floor(w/2), cy = y + Math.floor(h/2);
          return [[x-1,cy],[x,cy],[x+w-1,cy],[x+w,cy],
                  [cx,y-1],[cx,y],[cx,y+h-1],[cx,y+h]].map(([u,v]) => ctx.getImageData(u,v,1,1).data[3]);
        }""")
        self.assertEqual(edges, [255, 0, 0, 255, 255, 0, 0, 255])

    @unittest.skipUnless(os.getenv("OPENBW_ENGINE", "chromium") == "chromium", "Requires safe-area emulation via CDP")
    def test_classic_touch_home_indicator(self):
        page = self.open_page(844, 390, True, touchHud="classic")
        cdp = page.context.new_cdp_session(page)
        cdp.send("Emulation.setSafeAreaInsetsOverride", {"insets": {"left": 47, "right": 47, "bottom": 21}})
        page.tap("#mode-sandbox")
        page.tap("#practice-options summary")
        page.select_option("#solo-position", index=1)
        page.tap("#practice-resources")
        page.tap("#start-game")
        page.wait_for_function("window.__bw?.x.openbw_frame()>5")
        frame = page.locator("#classic-frame")
        self.assertEqual(frame.evaluate("el => el.getBoundingClientRect().bottom"), 390)
        self.assertEqual(frame.evaluate("el => el.getBoundingClientRect().width"), 844)
        expect(frame).to_have_attribute("width", "844")
        expect(page.locator("#screen")).to_have_attribute("width", "844")
        self.assertEqual(page.locator("#screen").evaluate("el => el.getBoundingClientRect().left"), 0)
        minimap = page.locator("#classic-minimap")
        bounds = minimap.bounding_box()
        self.assertLess(bounds["x"], 24)
        self.assertGreaterEqual(bounds["y"], 270)
        self.assertEqual(bounds["width"], bounds["height"])
        face = page.locator("#pausebtn").evaluate("""el =>
            el.getBoundingClientRect().left + parseFloat(getComputedStyle(el, '::before').left)""")
        self.assertAlmostEqual(face, bounds["x"], delta=1)
        self.assert_minimap_frame(page)
        resources = page.locator("#resources")
        expect(resources).to_be_visible()
        self.assertAlmostEqual(resources.evaluate("e => innerWidth - e.getBoundingClientRect().right"), face, delta=1)
        self.assert_touch_targets(page, "#topbar button,#classic-minimap")
        self.assertGreater(page.locator("#screen").evaluate("el => el.clientHeight"), 289)
        page.touchscreen.tap(422, 152)
        page.wait_for_selector('#card [aria-label="SCV"]')
        self.assertLessEqual(page.locator("#wires canvas").evaluate("el => el.getBoundingClientRect().bottom"), 369)
        page.tap('#card [aria-label="SCV"]')
        queued = page.locator("#status .q").first
        expect(queued).to_be_visible()
        self.assertLessEqual(queued.evaluate("el => el.getBoundingClientRect().bottom"), 369)
        queued.tap()
        expect(queued).to_be_hidden()
        page.tap("#touch-tools")
        page.tap("#quick-hide")
        expect(page.locator("#screen")).to_have_attribute("height", "390")
        page.tap("#restore-hud")
        expect(frame).to_be_visible()
        self.assertEqual(frame.evaluate("el => el.getBoundingClientRect().bottom"), 390)
        grid = page.locator("#card .command-grid")
        self.assertEqual(grid.evaluate("e => e.getBoundingClientRect().right"), 837)
        page.evaluate("""() => {
            Object.defineProperty(screen.orientation, 'angle', {value: 270, configurable: true});
            screen.orientation.dispatchEvent(new Event('change'));
        }""")
        page.wait_for_function("document.querySelector('#card .command-grid').getBoundingClientRect().right <= 797")
        self.assert_touch_targets(page, "#card button,#classic-minimap,#topbar button")
        page.tap("#classic-minimap", position={"x": 55, "y": 106})
        page.wait_for_function("() => __bw.x.openbw_camera(1) + __bw.x.openbw_view_height() === __bw.x.openbw_map_h()*32")
        self.assert_full_menu_backdrop(page)

    def assert_full_menu_backdrop(self, page):
        screen = page.locator("#screen")
        view = "()=>[__bw.x.openbw_camera(0),__bw.x.openbw_camera(1),__bw.x.openbw_framebuffer_height(),__bw.x.openbw_view_height()]"
        before = page.evaluate(view)
        page.tap("#settingsbtn")
        expect(page.locator("#settings")).to_be_visible()
        expect(screen).to_have_attribute("height", str(page.viewport_size["height"]))
        for section in ("root", "more"):
            if section == "more":
                page.tap('[data-menu-open="more"]')
            expect(page.locator("#settings")).to_have_attribute("data-page", section)
            self.assertTrue(screen.evaluate("""el => {
              const r = el.getBoundingClientRect();
              return r.left === 0 && r.width === innerWidth && r.bottom === innerHeight &&
                el.width === innerWidth && el.height === innerHeight &&
                document.elementFromPoint(2,innerHeight-2) === el &&
                document.elementFromPoint(innerWidth-2,innerHeight-2) === el;
            }"""))
        page.tap("#settings-close")
        expect(screen).to_have_attribute("height", str(before[2]))
        self.assertEqual(page.evaluate(view), before)

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_mobile_insets_and_unit_stats(self):
        for hud in ("classic", "compact"):
            page = self.open_page(750, 320, True, touchHud=hud, consoleHeight="low", minimap=200, tips="off",
                                  gameInset="on" if hud == "compact" else "off")
            page.add_style_tag(content="body { --safe-left: 47px; --safe-right: 47px; --safe-bottom: 21px; }")
            page.tap("#campaign-start")
            page.tap("#briefing-begin")
            page.wait_for_function("window.__bw?.x.openbw_frame()>4")
            page.tap("#touch-tools")
            page.tap("#quick-army")
            tiles = page.locator("#wires canvas")
            expect(tiles).to_have_count(5)
            expect(page.locator(".unit-stats")).to_have_count(0)
            tiles.first.tap()
            expect(tiles).to_have_count(1)
            heading = page.locator("#card .card-heading")
            expect(heading.locator('[data-kind="attack"]')).to_have_attribute("title", "Attack: 6 (level 0)")
            expect(heading.locator('[data-kind="armor"]')).to_have_attribute("title", "Armor: 0 (level 0)")
            expect(heading.locator('.unit-stat img')).to_have_count(2)
            for width, height in [(750, 320), (844, 390), (720, 340)]:
                with self.subTest(hud=hud, width=width):
                    page.set_viewport_size({"width": width, "height": height})
                    page.wait_for_function("() => __bw.x.openbw_framebuffer_width() === innerWidth")
                    self.assertTrue(page.evaluate("""() => {
                      const screen = document.getElementById('screen');
                      const r = screen.getBoundingClientRect();
                      return r.left === 0 && r.right === innerWidth &&
                        document.elementFromPoint(2,90) === screen;
                    }"""))
                    self.assertTrue(heading.evaluate("""e => e.scrollHeight <= e.clientHeight + 1 &&
                      e.scrollWidth <= e.clientWidth + 1 && [...e.querySelectorAll('img')].every(i=>i.naturalWidth)"""))
                    if hud == "classic":
                        minimap = page.locator("#classic-minimap")
                        self.assertEqual(minimap.bounding_box()["x"], 19)
                        self.assertTrue(minimap.evaluate("""map => {
                          const rect = map.getBoundingClientRect();
                          const frame = document.querySelector('#classic-frame');
                          const info = document.querySelector('#classic-console');
                          const start = parseFloat(getComputedStyle(info).getPropertyValue('--ct-info-left'));
                          return document.elementFromPoint(2,rect.top+rect.height/2) === frame &&
                            start === rect.right + 22;
                        }"""))
                    else:
                        self.assertEqual(page.evaluate("__bw.x.openbw_framebuffer_height()"), height)
                        self.assertTrue(page.evaluate("document.elementFromPoint(2,innerHeight-10).id === 'screen'"))
                        self.assertGreaterEqual(page.evaluate("__bw.x.openbw_minimap_bounds(0)"), 47)
            heading.tap()
            expect(page.locator("#command-detail")).to_contain_text("Attack: 6 (level 0)")
            expect(page.locator("#command-detail")).to_contain_text("Kills: 0")
            page.close()

    def test_classic_touch_minimap_inset(self):
        page = self.open_page(844, 390, True, touchHud="classic", minimap=200)
        page.add_style_tag(content="body.classic-touch #classic-console { padding: 0 47px 21px; }")
        self.sandbox(page)
        minimap = page.locator("#classic-minimap")
        minimap.wait_for()
        original = minimap.bounding_box()
        self.assertEqual(original["x"], 19)
        choices = page.locator('[data-setting="gameInset"]')
        for selected, action in [("on", "cancel"), ("on", "apply"), ("off", "apply")]:
            page.tap("#settingsbtn")
            page.tap("#settings [data-options-open]")
            page.tap("#tab-hud")
            choices.locator(f'[data-choice="{selected}"]').tap()
            expect(choices.locator(f'[data-choice="{selected}"]')).to_have_attribute("aria-pressed", "true")
            page.tap("#options-" + action)
            if page.is_visible("#settings"):
                page.tap("#settings-close")
            inset = action == "apply" and selected == "on"
            page.wait_for_function("x => document.querySelector('#classic-minimap').getBoundingClientRect().left === x",
                                   arg=53 if inset else 19)
            self.assertEqual(minimap.bounding_box()["width"], original["width"])
            self.assert_minimap_frame(page)
            self.assertEqual(page.evaluate("document.elementFromPoint(2,340).id"),
                             "screen" if inset else "classic-frame")
            if action == "apply":
                self.assertEqual(page.evaluate("JSON.parse(localStorage.getItem('openbw-interface-v1')).options.gameInset"),
                                 selected)

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_classic_touch_low(self):
        page = self.open_page(844, 390, True, touchHud="classic", consoleHeight="low", textScale="130")
        # Use the same corner and home-indicator geometry on WebKit and Chromium.
        page.add_style_tag(content="""body.classic-touch #classic-console { padding: 0 47px 21px; }
            body.classic-touch #topbar { --corner: 47px; }""")
        page.tap("#campaign-start")
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        frame = page.locator("#classic-frame")
        tiles = page.locator("#wires canvas")
        view = "() => [__bw.x.openbw_camera(0), __bw.x.openbw_camera(1), __bw.x.openbw_framebuffer_height()]"
        before = page.evaluate(view)
        # Compare the upper edge of the actual painted frame, not just the reserved height.
        top = """frame => {
          const data = frame.getContext('2d').getImageData(350, 0, 1, frame.height).data;
          for (let y=0; y<frame.height; y++) if (data[y*4+3]) return frame.height-y;
          return 0;
        }"""
        height = frame.evaluate(top)
        self.assertTrue(85 <= height <= 97)
        page.evaluate(r"""() => {
          const {x,memory}=__bw;
          const bytes=new Uint8Array(memory.buffer,x.openbw_debug_units());
          new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))).trim().split('\n')
            .map(row=>row.split('\t')).filter(r=>r[2]==='1' && ['Marine','SCV'].includes(r[1]))
            .forEach(([id],i)=>x.openbw_debug_select(+id, i ? 1 : 0));
        }""")
        expect(tiles).to_have_count(10)
        self.assertEqual(frame.evaluate(top), height)
        self.assertEqual(page.evaluate(view), before)
        self.assertTrue(tiles.evaluate_all("""tiles => tiles.every((tile,i) => {
          const box=tile.getBoundingClientRect();
          return box.width >= 44 && box.height === 32 && box.top === (i<6 ? 305 : 337) &&
            box.left === tiles[i%6].getBoundingClientRect().left &&
            document.elementFromPoint(box.left+box.width/2,box.top+16) === tile;
        })"""))
        target = tiles.last.get_attribute("data-id")
        tiles.last.tap()
        expect(tiles).to_have_count(1)
        expect(tiles.first).to_have_attribute("data-id", target)
        self.assertEqual(tiles.first.bounding_box()["height"], 56)
        self.assertEqual(frame.evaluate(top), height)
        self.assertEqual(page.evaluate(view), before)
        self.assertTrue(page.locator("#card .card-heading").evaluate("""e =>
          e.scrollHeight <= e.clientHeight && e.getBoundingClientRect().top >= 305"""))
        self.assert_touch_targets(page, "#card button,#wires canvas,#classic-minimap,#topbar button")
        page.set_viewport_size({"width": 844, "height": 320})
        page.wait_for_function("document.querySelector('#classic-minimap').offsetHeight < 96")
        self.assertLess(page.locator("#classic-minimap").bounding_box()["x"], 24)

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_classic_touch_selection_panel(self):
        page = self.open_page(844, 390, True, touchHud="classic", hand="left")
        if os.getenv("OPENBW_ENGINE", "chromium") == "chromium":
            cdp = page.context.new_cdp_session(page)
            cdp.send("Emulation.setSafeAreaInsetsOverride", {"insets": {"left": 47, "right": 47, "bottom": 21}})
        page.tap("#campaign-start")
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        page.evaluate(r"""() => {
          const {x,memory}=__bw;
          const bytes=new Uint8Array(memory.buffer,x.openbw_debug_units());
          const units=new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))).trim().split('\n');
          units.map(row=>row.split('\t')).filter(r=>r[2]==='1' && ['Marine','SCV'].includes(r[1]))
            .forEach(([id],i)=>x.openbw_debug_select(+id, i ? 1 : 0));
        }""")
        tiles = page.locator("#wires canvas")
        expect(tiles).to_have_count(10)
        self.assert_touch_targets(page, "#card button,#classic-minimap,#wires canvas")
        self.assertTrue(tiles.evaluate_all("""tiles => {
          const r = tiles.map(el => el.getBoundingClientRect());
          const wires = document.querySelector('#wires');
          return wires.scrollWidth === wires.clientWidth && r[6].top >= r[0].bottom &&
            r.every((box,i) => box.left === r[i%6].left && box.top === r[i<6?0:6].top &&
              box.bottom <= innerHeight - parseFloat(getComputedStyle(document.querySelector('#classic-console')).paddingBottom));
        }"""))
        self.assert_full_menu_backdrop(page)
        target = tiles.last.get_attribute("data-id")
        tiles.last.tap()
        expect(tiles).to_have_count(1)
        expect(tiles.first).to_have_attribute("data-id", target)
        self.assertTrue(page.evaluate("""() => {
          const tile = document.querySelector('#wires canvas').getBoundingClientRect();
          const title = document.querySelector('#card .card-heading').getBoundingClientRect();
          return tile.right <= title.left && title.top <= tile.top && title.bottom >= tile.bottom;
        }"""))

    def test_classic_touch_opt_in(self):
        page = self.open_page(640, 360, True)
        page.tap("#start-navigation button")
        page.tap("#tab-hud")
        expect(page.locator('[data-setting="touchHud"] [data-choice="compact"]')).to_have_attribute("aria-pressed", "true")
        expect(page.locator("#touch-console-options")).to_be_hidden()
        page.tap('[data-setting="touchHud"] [data-choice="classic"]')
        page.tap("#options-apply")
        page.reload()
        self.sandbox(page)
        expect(page.locator("#classic-frame")).to_be_visible()
        expect(page.locator("#classic-menu")).to_be_hidden()
        page.wait_for_function("window.__bw?.x.openbw_idle_workers(0)>0")
        page.tap("#touch-tools")
        page.tap("#quick-worker")
        page.tap('#card [aria-label="Cancel"]')
        buttons = page.locator("#touch-console-controls #card button")
        expect(page.locator('#card [aria-label="Advanced"]')).to_be_visible()
        expect(buttons).to_have_count(9)
        self.assertEqual(buttons.evaluate_all("els => els.map(el => el.ariaLabel)"),
                         ["Move", "Stop", "Attack", "Hold", "Patrol", "Gather", "Repair", "Build", "Advanced"])
        self.assertTrue(buttons.evaluate_all("""buttons => buttons.every((button, index) => {
          const icon = button.querySelector('img.ico');
          if (!icon?.naturalWidth || button.querySelector('.lbl').offsetHeight) return false;
          const r = button.getBoundingClientRect(), i = icon.getBoundingClientRect();
          return getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)' &&
            button.offsetLeft === (index % 3) * (r.width + 4) &&
            button.offsetTop === Math.floor(index / 3) * (r.height + 4) &&
            Math.abs(i.left + i.width / 2 - r.left - r.width / 2) < 1 &&
            Math.abs(i.top + i.height / 2 - r.top - r.height / 2) < 1;
        })"""))
        expect(page.locator("#classic-portrait-image")).to_be_visible()
        self.assert_touch_targets(page, "#card button,#classic-minimap,#wires canvas")
        page.tap('#card [aria-label="Advanced"]')
        expect(page.locator('#card [aria-label="Factory"]')).to_be_visible()
        expect(page.locator('#card [aria-label="Cancel"] img.ico')).to_be_visible()
        page.tap('#card [aria-label="Cancel"]')
        page.tap("#touch-tools")
        page.tap("#quick-hide")
        expect(page.locator("#classic-console")).to_be_hidden()
        expect(page.locator("#screen")).to_have_attribute("height", "360")
        page.tap("#restore-hud")
        page.tap('#card [aria-label="Build"]')
        expect(page.locator('#card [aria-label="Supply Depot"]')).to_be_visible()
        expect(buttons).to_have_count(9)
        self.assert_touch_targets(page, "#card button,#classic-minimap")
        page.tap('#card [aria-label="Supply Depot"]')
        expect(page.locator('#card [aria-label="Confirm"]')).to_be_visible()
        page.set_viewport_size({"width": 360, "height": 640})
        expect(page.locator("#classic-console")).to_be_hidden()
        expect(page.locator('#hud #card [aria-label="Cancel"]')).to_be_visible()
        page.tap('#card [aria-label="Cancel"]')
        page.set_viewport_size({"width": 640, "height": 360})
        expect(page.locator('#touch-console-controls #card [aria-label="Build"]')).to_be_visible()
        page.tap("#settingsbtn")
        page.tap("#settings [data-options-open]")
        page.tap("#tab-hud")
        page.tap('[data-setting="consoleButtons"] [data-choice="actions"]')
        expect(page.locator('#card [aria-label="Build"] .lbl')).to_be_visible()
        page.tap('[data-setting="touchHud"] [data-choice="compact"]')
        expect(page.locator("#classic-console")).to_be_hidden()
        page.tap("#options-cancel")
        expect(page.locator("#classic-console")).to_be_visible()
        expect(page.locator('#card [aria-label="Build"] .lbl')).to_be_hidden()
        self.assertEqual(page.evaluate("JSON.parse(localStorage.getItem('openbw-interface-v1')).options.hud"), "compact")

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_classic_touch_army(self):
        page = self.open_page(640, 360, True, touchHud="classic", touchPortrait="radio")
        page.tap("#campaign-start")
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        page.tap("#touch-tools")
        page.tap("#quick-army")
        expect(page.locator("#classic-radio")).to_be_visible()
        self.assertEqual(page.locator("#card button").evaluate_all("els => els.map(el => el.ariaLabel)"),
                         ["Move", "Stop", "Attack", "Hold", "Patrol", "Stim Pack"])
        stop = page.locator('#card .cmd.active[aria-label="Stop"]')
        expect(stop).to_be_visible()
        self.assertTrue(stop.evaluate("""button => getComputedStyle(button).boxShadow === 'none' &&
            getComputedStyle(button, '::before').boxShadow === 'none' &&
            getComputedStyle(button.querySelector('.ico')).filter !== 'none'"""))
        tiles = page.locator("#wires canvas")
        expect(tiles).to_have_count(5)
        self.assert_touch_targets(page, "#card button,#classic-minimap,#wires canvas,#mission-objectives summary")
        tiles.nth(2).tap()
        expect(tiles).to_have_count(1)
        minimap = page.locator("#classic-minimap")
        camera = "()=>[0,1].map(i=>window.__bw.x.openbw_camera(i))"
        start = page.evaluate(camera)
        minimap.tap()
        page.wait_for_function("p=>p.some((v,i)=>window.__bw.x.openbw_camera(i)!==v)", arg=start)
        page.tap('#card [aria-label="Attack"]')
        expect(page.locator('#card [aria-label="Cancel"]')).to_be_visible()
        before = page.evaluate(camera)
        minimap.tap(position={"x": 10, "y": 10})
        expect(page.locator('#card [aria-label="Attack"]')).to_be_visible()
        self.assertEqual(before, page.evaluate(camera))

    def test_classic_touch_traditional(self):
        page = self.open_page(568, 320, True, touchHud="classic", touchConsole="adaptive",
                              hand="left", consoleVisibility="selected", touchPortrait="hidden",
                              scale=150, minimap=200, commandScale="130")
        self.sandbox(page)
        page.wait_for_function("window.__bw?.x.openbw_idle_workers(0)>0")
        expect(page.locator("#classic-frame")).to_be_hidden()
        expect(page.locator("#classic-minimap")).to_be_visible()
        page.tap("#touch-tools")
        page.tap("#quick-worker")
        expect(page.locator("#classic-frame")).to_be_visible()
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator('#card [aria-label="Move"]')).to_be_visible()
        expect(page.locator("#classic-portrait")).to_be_hidden()
        for width, height in [(568, 320), (844, 390), (1024, 768)]:
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_timeout(280)
            self.assert_touch_targets(page, "#card button,#classic-minimap,#wires canvas")
            self.assertTrue(page.evaluate("""() => {
              const grid = document.querySelector('#card .command-grid');
              return getComputedStyle(grid).gridTemplateColumns.split(' ').length === 3 &&
                getComputedStyle(grid).gridTemplateRows.split(' ').length === 3 &&
                grid.querySelectorAll('button').length === 9 &&
                grid.getBoundingClientRect().right < document.querySelector('#classic-minimap').getBoundingClientRect().left;
            }"""))

    @unittest.skipUnless(os.getenv("OPENBW_BUNKER"), "Requires prepared terran03 mission")
    def test_classic_touch_short_card(self):
        page = self.open_page(568, 260, True, touchHud="classic", objectives="expanded")
        page.goto(BASE + "?campaign-debug=1&mission=terran03&autostart=1")
        page.tap("#briefing-begin")
        page.wait_for_selector("#mission-countdown")
        page.tap("#touch-tools")
        page.tap("#quick-worker")
        seen = set()
        for n in range(1, 4):
            expect(page.locator("#classic-page")).to_have_text(f"{n}/3")
            expect(page.locator('#card [aria-label="Cancel"]')).to_be_visible()
            self.assert_touch_targets(page, "#card button,#classic-minimap,#mission-objectives summary")
            seen.update(page.locator('#card [data-building="true"]').evaluate_all("els => els.map(el=>el.ariaLabel)"))
            if n < 3:
                page.tap('#card [aria-label="Next"]')
        self.assertEqual(len(seen), 8)
        page.set_viewport_size({"width": 568, "height": 320})
        expect(page.locator("#card button")).to_have_count(9)
        expect(page.locator("#classic-page")).to_have_text("")
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator('#card [aria-label="Advanced"]')).to_be_visible()

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_landscape_notch_navigation(self):
        # Set the preferences once, not on each navigation: this tests persistence.
        page = self.open_page(844, 390, True)
        page.evaluate("""localStorage.setItem('openbw-interface-v1', JSON.stringify({
            version: 1, options: {touchHud: 'classic', minimapInset: 'off', tips: 'off'}
        }))""")
        page.add_init_script("""document.addEventListener('DOMContentLoaded', () => {
          const style = document.createElement('style');
          style.textContent = `@media (orientation: landscape) {
            body { --safe-left: 47px; --safe-right: 47px; --safe-bottom: 21px; }
          }`;
          document.head.append(style);
        })""")
        page.goto(BASE + "?campaign=1&edition=sc")
        gear = page.locator("#start-navigation button")
        edition = page.locator("#edition-switch")

        def check_menu(margin):
            expect(edition).to_be_visible()
            self.assertAlmostEqual(edition.evaluate("el => el.getBoundingClientRect().left"), margin, delta=0.5)
            self.assertAlmostEqual(gear.evaluate("el => innerWidth - el.getBoundingClientRect().right"), margin, delta=0.5)
            self.assert_touch_targets(page, "#start-navigation button,#play-modes button,#edition-switch button")

        def rotate():
            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_function("innerWidth < innerHeight && !document.body.classList.contains('classic-touch')")
            page.set_viewport_size({"width": 844, "height": 390})
            page.wait_for_function("innerWidth > innerHeight && document.body.classList.contains('classic-touch')")

        for attempt, (margin, map_left) in enumerate([(51, 19), (12, 53)]):
            check_menu(margin)
            page.reload()
            check_menu(margin)
            rotate()
            check_menu(margin)
            page.tap("#campaign-start")
            if attempt:
                # The previous run left a real autosave in this isolated context.
                page.once("dialog", lambda dialog: dialog.accept())
            page.tap("#briefing-begin")
            page.wait_for_function("window.__bw?.x.openbw_frame()>4")
            minimap = page.locator("#classic-minimap")
            expect(minimap).to_be_visible()
            self.assertEqual(minimap.evaluate("el => el.getBoundingClientRect().left"), map_left)
            rotate()
            page.wait_for_function("x => document.querySelector('#classic-minimap').getBoundingClientRect().left === x",
                                   arg=map_left)
            self.assert_minimap_frame(page)
            page.tap("#settingsbtn")
            page.tap('[data-menu-open="more"]')
            page.tap("#opt-resign")
            page.tap("#opt-resign")
            page.tap("#go-new")
            check_menu(margin)
            if not attempt:
                for action in ("cancel", "apply"):
                    gear.tap()
                    page.tap("#tab-hud")
                    for key, selected in [("gameInset", "on"), ("menuInset", "off")]:
                        choice = page.locator(f'[data-setting="{key}"] [data-choice="{selected}"]')
                        expect(choice).to_have_attribute("aria-pressed", "false")
                        choice.tap()
                    page.tap("#options-" + action)
                    check_menu(51 if action == "cancel" else 12)

    def test_landscape_delayed_viewport(self):
        page = self.open_page(390, 844, True, touchHud="classic")
        self.sandbox(page)
        page.set_viewport_size({"width": 844, "height": 390})
        frame = page.locator("#classic-frame")
        expect(frame).to_be_visible()
        page.evaluate("""() => {
          Object.defineProperties(visualViewport, {
            width: {value:797, configurable:true}, offsetLeft: {value:47, configurable:true}
          });
          visualViewport.dispatchEvent(new Event('resize'));
        }""")
        expect(frame).to_have_attribute("width", "797")
        self.assertEqual(frame.evaluate("el => el.getBoundingClientRect().left"), 47)
        # The final dimensions arrive silently after the first few frames.
        page.wait_for_timeout(270)
        page.evaluate("() => { delete visualViewport.width; delete visualViewport.offsetLeft; }")
        expect(frame).to_have_attribute("width", "844", timeout=2000)
        self.assertEqual(frame.evaluate("el => el.getBoundingClientRect().left"), 0)
        expect(page.locator("#screen")).to_have_attribute("width", "844")
        self.assert_minimap_frame(page)

    def emulate_iphone_chrome(self, page, notch):
        # Simulate the reported dimensions, not Chrome's native viewport implementation.
        page.add_init_script("""
          Object.defineProperty(navigator, 'userAgent', {value: 'Mozilla/5.0 (iPhone) CriOS/145.0 Mobile'});
          Object.defineProperties(screen, {width: {value:390}, height: {value:844}});
          window.documentId = Math.random();
          window.viewportChanges = 0;
          new MutationObserver(changes => {
            for (const change of changes)
              if (change.target.matches('meta[name="viewport"]')) viewportChanges++;
          }).observe(document, {subtree:true, attributes:true, attributeFilter:['content']});
          document.addEventListener('DOMContentLoaded', () => {
            const layoutWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth').get;
            Object.defineProperty(document.documentElement, 'clientWidth', {
              get() { return innerWidth === 776 ? 729 : layoutWidth.call(this); }
            });
            const style = document.createElement('style');
            style.textContent = '@media (orientation:landscape){body{--safe-%s:47px;--safe-bottom:21px}}';
            document.head.append(style);
          });
        """ % notch)

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_landscape_cropped_return(self):
        page = self.open_page(729, 330, True, touchHud="classic", gameInset="off", menuInset="off",
                              workers="pinned", tips="off")
        self.emulate_iphone_chrome(page, "left")
        page.goto(BASE + "?campaign=1&viewport-debug=1")
        readout = page.locator("#viewport-readout")
        gear = page.locator("#start-navigation button")
        dialog = page.locator("#interface-options")
        edition = page.locator("#edition-switch")
        expect(readout).to_contain_text("Window 729  Fit cover")
        menu_id = page.evaluate("documentId")
        self.assertEqual(edition.evaluate("el => el.getBoundingClientRect().left"), 59)
        self.assertEqual(page.evaluate("viewportChanges"), 0)
        page.tap("#campaign-start")
        page.wait_for_selector("#briefing-begin", timeout=20000)
        game_id = page.evaluate("documentId")
        self.assertEqual(game_id, menu_id)
        expect(readout).to_contain_text("Window 729  Fit cover")
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        expect(readout).to_contain_text("Window 729  Fit cover")
        minimap = page.locator("#classic-minimap")
        expect(minimap).to_be_visible()
        self.assertEqual(minimap.evaluate("el => el.getBoundingClientRect().left"), 19)
        # Army only selects visible units. The portrait camera clamps at the map edge.
        page.tap("#touch-tools")
        page.tap("#quick-army")
        grid = page.locator("#card .command-grid")
        expect(grid).to_be_visible()
        page.set_viewport_size({"width": 390, "height": 844})
        expect(page.locator("#classic-frame")).to_be_hidden()
        expect(readout).to_contain_text("Fit cover")
        page.set_viewport_size({"width": 729, "height": 330})
        expect(readout).to_contain_text("Window 729  Fit cover")
        expect(grid).to_be_visible()
        # Only the menus need the narrower document bound. The rendered console
        # and the field share the visible width, including in the 729/776 case.
        attack = page.locator('#card [aria-label="Attack"]')
        for width in (729, 797, 776):
            page.set_viewport_size({"width": width, "height": 330})
            expect(readout).to_contain_text(f"Field 0–{width}  View 0/0")
            expect(readout).to_contain_text("Outside 47/0" if width == 797 else "Outside 0/0")
            expect(page.locator("#screen")).to_have_attribute("width", str(width))
            expect(page.locator("#classic-frame")).to_have_attribute("width", str(width))
            self.assertEqual(grid.evaluate("el => el.getBoundingClientRect().right"), width - 7)
            self.assertEqual(minimap.evaluate("el => el.getBoundingClientRect().left"), 6 if width == 797 else 19)
            self.assertEqual(page.evaluate("document.elementFromPoint(innerWidth-2, 308).id"), "classic-frame")
            self.assert_minimap_frame(page)
            self.assert_touch_targets(page, "#card button,#classic-minimap,#topbar button")
            # This checks the game's hit testing, not whether iOS delivers the event.
            right, y = attack.evaluate("""el => {
                const r = el.getBoundingClientRect(); return [r.right, r.top + r.height / 2];
            }""")
            self.assertEqual(right, width - 7)
            page.touchscreen.tap(right - 2, y)
            expect(readout).to_contain_text(f"Tap {width - 9} command")
            page.tap('#card [aria-label="Cancel"]')
            expect(attack).to_be_visible()
        camera = page.evaluate("__bw.x.openbw_camera(0)")
        minimap.tap()
        page.wait_for_function("x => __bw.x.openbw_camera(0) !== x", arg=camera)
        # A direct landscape flip changes the safe side without resizing the page.
        for left, right in [(0, 47), (0, 0), (47, 0)]:
            page.evaluate("""([left, right]) => {
              document.body.style.setProperty('--safe-left', `${left}px`);
              document.body.style.setProperty('--safe-right', `${right}px`);
              window.dispatchEvent(new Event('orientationchange'));
            }""", [left, right])
            expect(readout).to_contain_text(f"Safe {left}/{right}")
            expect(page.locator("#classic-frame")).to_have_attribute("width", "776")
            self.assertEqual(grid.evaluate("el => el.getBoundingClientRect().right"), 769 - right)
            self.assertEqual(minimap.evaluate("el => el.getBoundingClientRect().left"), 19 if left else 6)
            self.assert_minimap_frame(page)
        self.assertEqual(page.evaluate("documentId"), game_id)
        self.assertEqual(page.evaluate("viewportChanges"), 0)
        page.tap("#settingsbtn")
        page.tap('[data-menu-open="more"]')
        page.tap("#opt-resign")
        page.tap("#opt-resign")
        page.tap("#go-new")
        expect(gear).to_be_visible()
        self.assertNotEqual(page.evaluate("documentId"), game_id)
        for width in (776, 729):
            page.set_viewport_size({"width": width, "height": 330})
            expect(readout).to_contain_text(f"Layout 729  Window {width}  Fit cover")
            self.assertEqual(edition.evaluate("el => el.getBoundingClientRect().left"), 59)
            self.assertEqual(gear.evaluate("el => el.getBoundingClientRect().right"), 717)
            self.assertEqual(page.locator("#campaign-launch").evaluate("el => el.getBoundingClientRect().right"), 717)
            self.assert_touch_targets(page, "#start-navigation button,#play-modes button,#edition-switch button")
            for x in (676, 695, 714):
                page.touchscreen.tap(x, 33)
                expect(dialog).to_be_visible()
                self.assertLessEqual(page.locator("#options-apply").evaluate("el => el.getBoundingClientRect().right"), 729)
                page.tap("#options-cancel")
        self.assertEqual(page.evaluate("viewportChanges"), 0)
        # Returning to the same mission must still distinguish Start from Resume.
        menu_id = page.evaluate("documentId")
        page.tap("#campaign-start")
        page.wait_for_selector("#briefing-begin", timeout=20000)
        self.assertEqual(page.evaluate("documentId"), menu_id)
        expect(readout).to_contain_text("Fit cover")
        page.tap("#briefing-return")
        expect(gear).to_be_visible()
        expect(readout).to_contain_text("Fit cover")
        menu_id = page.evaluate("documentId")
        page.tap("#campaign-resume")
        expect(page.locator("#save-status")).to_contain_text("restored", timeout=20000)
        self.assertEqual(page.evaluate("documentId"), menu_id)
        expect(readout).to_contain_text("Fit cover")
        expect(page.locator("#pausebtn")).to_have_attribute("aria-label", "Resume")

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_landscape_chrome_compact_resume(self):
        page = self.open_page(729, 330, True, hand="left", touchHud="compact", minimap=200,
                              gameInset="on", menuInset="on", tips="off")
        self.emulate_iphone_chrome(page, "right")
        page.goto(BASE + "?campaign=1&viewport-debug=1")
        page.tap("#campaign-start")
        page.tap("#briefing-begin")
        expect(page.locator("#save-status")).to_contain_text("Autosaved at")
        for reload in (False, True):
            if reload:
                page.reload()
                expect(page.locator("#save-status")).to_contain_text("restored")
                expect(page.locator("#pausebtn")).to_have_attribute("aria-label", "Resume")
                page.tap("#pausebtn")
            readout = page.locator("#viewport-readout")
            expect(readout).to_contain_text("Window 729  Fit cover")
            expect(readout).to_contain_text("Outside 0/0")
            expect(readout).to_contain_text("Field 0–729  View 0/0")
            expect(page.locator("#resources")).to_have_css("right", "47px")
            self.assertEqual(page.evaluate("[0,2].map(i => __bw.x.openbw_minimap_bounds(i))"), [529, 149])
            self.assertEqual(page.evaluate("viewportChanges"), 0)
        page.tap("#touch-tools")
        page.tap("#quick-army")
        page.tap('#card [aria-label="Attack"]')
        page.tap('#card [aria-label="Cancel"]')

    def test_landscape_chrome_notch_preferences(self):
        page = self.open_page(776, 330, True)
        page.evaluate("""localStorage.setItem('openbw-interface-v1', JSON.stringify({
          version: 1, options: {gameInset:'on', menuInset:'off'}
        }))""")
        self.emulate_iphone_chrome(page, "left")
        page.reload()
        gear = page.locator("#start-navigation button")
        for standalone in (False, True):
            expect(gear).to_be_visible()
            self.assertEqual(page.locator("#edition-switch").evaluate("el => el.getBoundingClientRect().left"),
                             12 if standalone else 59)
            self.assertEqual(gear.evaluate("el => el.getBoundingClientRect().right"), 717)
            page.touchscreen.tap(714, 33)
            page.tap("#tab-hud")
            expect(page.locator('meta[name="viewport"]')).to_have_attribute(
                "content", "width=device-width, initial-scale=1, viewport-fit=cover")
            menu = page.locator('[data-setting="menuInset"]')
            game = page.locator('[data-setting="gameInset"]')
            expect(game).to_be_visible()
            self.assertLessEqual(page.locator("#options-apply").evaluate("el => el.getBoundingClientRect().right"), 729)
            if not standalone:
                expect(menu).to_be_hidden()
                expect(game.locator('[data-choice="on"]')).to_have_attribute("aria-pressed", "true")
                page.tap("#options-reset")
                page.tap("#options-apply")
                self.assertEqual(page.evaluate("viewportChanges"), 0)
                page.add_init_script("Object.defineProperty(navigator, 'standalone', {value:true})")
                page.reload()
            else:
                expect(menu).to_be_visible()
                for row in (menu, game):
                    expect(row.locator('[data-choice="off"]')).to_have_attribute("aria-pressed", "true")

    def test_landscape_chrome_sandbox(self):
        page = self.open_page(729, 330, True, touchHud="classic", tips="off")
        self.emulate_iphone_chrome(page, "left")
        page.goto(BASE + "?campaign=0&viewport-debug=1")
        readout = page.locator("#viewport-readout")
        expect(readout).to_contain_text("Fit cover")
        menu_id = page.evaluate("documentId")
        page.tap("#practice-options summary")
        page.select_option("#solo-position", "1")
        page.check("#practice-resources")
        page.tap("#start-game")
        page.wait_for_selector("body.playing")
        self.assertEqual(page.evaluate("documentId"), menu_id)
        expect(readout).to_contain_text("Fit cover")
        expect(page.locator("#resources")).to_contain_text("2000")
        expect(page.locator("#solo-position")).to_have_value("1")
        page.tap("#settingsbtn")
        page.tap('[data-menu-open="more"]')
        page.once("dialog", lambda dialog: dialog.accept())
        game_id = page.evaluate("documentId")
        page.tap("#restart-sandbox")
        page.wait_for_function("id => documentId !== id && document.body.classList.contains('playing')", arg=game_id)
        expect(readout).to_contain_text("Fit cover")
        expect(page.locator("#resources")).to_contain_text("2000")
        page.tap("#settingsbtn")
        page.tap('[data-menu-open="more"]')
        page.tap("#opt-resign")
        page.tap("#opt-resign")
        page.tap("#go-new")
        expect(page.locator("#start-game")).to_be_visible()
        expect(readout).to_contain_text("Fit cover")
        expect(page.locator("#solo-position")).to_have_value("1")

    def test_landscape_chrome_safe_menu(self):
        page = self.open_page(844, 330, True, menuInset="off")
        self.emulate_iphone_chrome(page, "left")
        page.goto(BASE + "?campaign=1&viewport-debug=1")
        readout = page.locator("#viewport-readout")
        gear = page.locator("#start-navigation button")
        expect(gear).to_be_visible()
        # The full layout can survive after Chrome narrows only the visible window.
        for width, offset, left, right in [(844, 0, 59, 785), (750, 0, 59, 738),
                                           (750, 47, 59, 785), (844, 0, 59, 785)]:
            page.evaluate("""([width, offset]) => {
              document.body.style.setProperty('--safe-right', '47px');
              Object.defineProperties(visualViewport, {
                width: {value:width, configurable:true}, offsetLeft: {value:offset, configurable:true}
              });
              visualViewport.dispatchEvent(new Event('resize'));
            }""", [width, offset])
            expect(readout).to_contain_text(f"Visible {width} @{offset}")
            expect(readout).to_contain_text("Safe 47/47")
            self.assertEqual(page.locator("#overlay").evaluate("el => el.getBoundingClientRect().width"), 844)
            for mode, panel in [("sandbox", "#map-row"), ("multiplayer", "#mp-setup"),
                                ("campaign", "#edition-switch")]:
                page.tap("#mode-" + mode)
                self.assertEqual(page.locator(panel).evaluate("el => el.getBoundingClientRect().left"), left)
                self.assertEqual(gear.evaluate("el => el.getBoundingClientRect().right"), right)
            self.assertAlmostEqual(page.locator("#campaign-launch").evaluate("el => el.getBoundingClientRect().right"),
                                   right, delta=0.5)
            page.touchscreen.tap(right - 2, 33)
            expect(page.locator("#interface-options")).to_be_visible()
            self.assertLessEqual(page.locator("#options-apply").evaluate("el => el.getBoundingClientRect().right"),
                                 min(844 - 47, offset + width))
            page.tap("#options-cancel")
        self.assertEqual(page.evaluate("viewportChanges"), 0)

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_landscape_chrome_full_launch(self):
        page = self.open_page(844, 330, True, touchHud="classic", menuInset="off", gameInset="off", tips="off")
        self.emulate_iphone_chrome(page, "left")
        page.goto(BASE + "?campaign=1&viewport-debug=1")
        readout = page.locator("#viewport-readout")
        gear = page.locator("#start-navigation button")
        edition = page.locator("#edition-switch")
        expect(gear).to_be_visible()
        self.assertEqual(edition.bounding_box()["x"], 59)
        self.assertEqual(gear.bounding_box()["x"], 788)
        initial = page.evaluate("documentId")
        page.tap("#campaign-start")
        page.tap("#briefing-begin", timeout=20000)
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        self.assertEqual(page.evaluate("documentId"), initial)
        expect(readout).to_contain_text("Field 0–844  View 0/0")
        expect(page.locator("#classic-frame")).to_have_attribute("width", "844")
        page.tap("#touch-tools")
        page.tap("#quick-army")
        grid = page.locator("#card .command-grid")
        expect(grid).to_be_visible()
        self.assertEqual(grid.evaluate("el => el.getBoundingClientRect().right"), 837)

        # iPhone Chrome can keep an 844px layout while exposing only 750px.
        page.evaluate("""() => {
          Object.defineProperty(window, 'innerWidth', {value:750});
          Object.defineProperty(visualViewport, 'width', {value:750});
          window.dispatchEvent(new Event('resize'));
        }""")
        expect(readout).to_contain_text("Layout 844  Window 750  Fit cover")
        expect(page.locator("#classic-frame")).to_have_attribute("width", "750")
        self.assertEqual(grid.evaluate("el => el.getBoundingClientRect().right"), 743)
        page.tap("#settingsbtn")
        page.tap("#menu-save")
        page.fill("#save-name", "Width check")
        page.tap("#save-game")
        expect(page.locator("#save-status")).to_contain_text("Saved to slot")
        page.tap("#campaign-menu")
        expect(page.locator("#manage-saves")).to_be_visible()
        self.assertEqual(edition.bounding_box()["x"], 59)
        self.assertEqual(gear.bounding_box()["x"], 788)
        returned = page.evaluate("documentId")
        self.assertNotEqual(returned, initial)
        page.tap("#manage-saves")
        page.locator('button[aria-label*="Resume Width check"]').tap()
        expect(page.locator("#save-library")).to_be_hidden()
        expect(page.locator("#save-status")).to_contain_text("restored", timeout=20000)
        self.assertEqual(page.evaluate("documentId"), returned)
        expect(page.locator("#classic-frame")).to_have_attribute("width", "844")

    def test_landscape_chrome_viewport_trial(self):
        page = self.open_page(776, 330, True)
        self.emulate_iphone_chrome(page, "left")
        page.goto(BASE + "?viewport-test=menu")
        last_id = None
        for mode in ("menu", "game", "menu"):
            if last_id is not None:
                page.tap("#viewport-switch")
            expect(page.locator("#viewport-test strong")).to_have_text(mode.title() + " test")
            expect(page.locator("#viewport-readout")).to_contain_text("Fit cover")
            if mode == "game":
                self.assertEqual(page.evaluate("documentId"), last_id)
            else:
                self.assertNotEqual(page.evaluate("documentId"), last_id)
            last_id = page.evaluate("documentId")
            self.assertEqual(page.evaluate("viewportChanges"), 0)
            self.assertEqual(page.locator('meta[name="viewport"]').count(), 1)
            self.assertFalse(page.evaluate("""performance.getEntriesByType('resource')
                .some(e => /openbw\\.js|\\.wasm|\\.mpq|\\/campaign\\//.test(e.name))"""))
            for edge in ("Left", "Right"):
                button = page.locator("#viewport-" + edge.lower())
                button.tap()
                expect(page.locator("#viewport-readout")).to_contain_text(" " + edge)
            left = page.locator("#viewport-left").evaluate("el => el.getBoundingClientRect().left")
            right = page.locator("#viewport-right").evaluate("el => el.getBoundingClientRect().right")
            self.assertEqual((left, right), (59, 717) if mode == "menu" else (4, 772))
            if mode == "game":
                page.set_viewport_size({"width": 390, "height": 844})
                expect(page.locator("#viewport-readout")).to_contain_text("Window 390  Fit cover")
                page.set_viewport_size({"width": 776, "height": 330})
                expect(page.locator("#viewport-readout")).to_contain_text("Window 776  Fit cover")
                self.assertEqual(page.evaluate("documentId"), last_id)
                self.assertEqual(page.evaluate("viewportChanges"), 0)

    def test_landscape_command_clearance(self):
        page = self.open_page(844, 390, True, touchHud="classic")
        page.add_style_tag(content="body { --safe-left: 47px; --safe-right: 47px; }")
        page.evaluate("""() => {
          Object.defineProperty(screen.orientation, 'angle', {value:270, configurable:true});
          Object.defineProperty(screen, 'width', {value:844, configurable:true});
          screen.orientation.dispatchEvent(new Event('change'));
        }""")
        self.sandbox(page)
        page.wait_for_function("window.__bw?.x.openbw_idle_workers(0)>0")
        page.tap("#touch-tools")
        page.tap("#quick-worker")
        page.tap('#card [aria-label="Cancel"]')
        grid = page.locator("#card .command-grid")
        expect(grid).to_be_visible()
        for width in (844, 797, 844):
            page.set_viewport_size({"width": width, "height": 390})
            page.wait_for_function("w => __bw.x.openbw_framebuffer_width() === w", arg=width)
            page.wait_for_function("document.querySelector('.command-grid').getBoundingClientRect().right === 790")
            self.assertEqual(page.locator("#screen").evaluate("el => el.getBoundingClientRect().right"), width)
            self.assertEqual(page.evaluate("document.elementFromPoint(796,350).id"), "classic-frame")
            if width == 844:
                self.assertEqual(page.evaluate("document.elementFromPoint(830,350).id"), "screen")
            self.assert_touch_targets(page, "#card button,#classic-minimap,#topbar button")

    def test_landscape_menu_first_tap(self):
        page = self.open_page(844, 320, True)
        page.evaluate("""localStorage.setItem('openbw-interface-v1', JSON.stringify({
            version: 1, options: {menuInset: 'off'}
        }))""")
        page.goto("about:blank")
        page.goto(BASE + "?campaign=1&edition=sc")
        gear = page.locator("#start-navigation button")
        dialog = page.locator("#interface-options")
        gear.wait_for()
        # The safe area can change after the first landscape paint but before release.
        box = gear.bounding_box()
        assert box is not None
        self.assertGreater(box["x"] + box["width"], 844 - 24)
        self.assertLess(box["y"], 20)
        point = {"x": box["x"] + box["width"]/2, "y": box["y"] + box["height"]/2}
        cdp = page.context.new_cdp_session(page) if self.browser.browser_type.name == "chromium" else None
        if cdp:
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [point]})
            cdp.send("Emulation.setSafeAreaInsetsOverride", {"insets": {"left": 47, "right": 47, "bottom": 21}})
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        else:
            gear.evaluate("""el => el.addEventListener('touchstart', () => {
              document.body.style.setProperty('--safe-left', '47px');
              document.body.style.setProperty('--safe-right', '47px');
            }, {once: true})""")
            gear.tap()
        expect(dialog).to_be_visible()
        page.tap("#options-cancel")
        self.assertAlmostEqual(gear.evaluate("el => el.getBoundingClientRect().right"), 844 - 12, delta=0.5)
        for width, height in [(844, 390), (390, 844), (750, 280), (480, 320)]:
            with self.subTest(width=width):
                page.set_viewport_size({"width": width, "height": height})
                self.assert_touch_targets(page, "#start-navigation button,#play-modes button")
                if width > height:
                    for selector in ("#home", "#edition-switch", "#campaign-missions", ".mission-row"):
                        left = page.locator(selector).first.evaluate("el => el.getBoundingClientRect().left")
                        self.assertAlmostEqual(left, 12, delta=0.5, msg=selector)
                    self.assertAlmostEqual(gear.evaluate("el => el.getBoundingClientRect().right"), width - 12, delta=0.5)
                    right, center, gap = gear.evaluate("""el => {
                      const button = el.getBoundingClientRect();
                      const tabs = document.querySelector('#play-modes').getBoundingClientRect();
                      const card = document.querySelector('#campaign-launch').getBoundingClientRect();
                      return [button.right - card.right, button.top + button.height/2 - tabs.top - tabs.height/2,
                              button.left - tabs.right];
                    }""")
                    self.assertAlmostEqual(right, 0, delta=0.5)
                    self.assertAlmostEqual(center, 0, delta=0.5)
                    self.assertAlmostEqual(gap, 8, delta=0.5)
                gear.tap()
                expect(dialog).to_be_visible()
                page.tap("#options-cancel")
        for mode, panel in [("sandbox", "#map-row"), ("multiplayer", "#mp-setup")]:
            page.tap("#mode-" + mode)
            self.assertAlmostEqual(page.locator(panel).evaluate("el => el.getBoundingClientRect().left"), 12, delta=0.5)
            self.assertTrue(page.locator("#overlay").evaluate("el => el.scrollWidth <= el.clientWidth"))

    def test_mobile_visual_viewport(self):
        page = self.open_page(844, 390, True, touchHud="classic")
        gear = page.locator("#start-navigation button")
        dialog = page.locator("#interface-options")
        # Change only the visual viewport, like browser bars appearing after navigation.
        page.evaluate("""() => {
          window.activations = 0;
          document.querySelector('#start-navigation button').addEventListener('click', () => activations++);
          window.setVisibleArea = (left, width, event) => {
            const rect = {width, height: 320, offsetLeft: left, offsetTop: 8};
            for (const [name, value] of Object.entries(rect))
              Object.defineProperty(visualViewport, name, {configurable: true, value});
            visualViewport.dispatchEvent(new Event(event));
          };
        }""")
        cdp = page.context.new_cdp_session(page) if self.browser.browser_type.name == "chromium" else None
        if cdp:
            box = gear.bounding_box()
            assert box is not None
            point = {"x": box["x"] + box["width"]/2, "y": box["y"] + box["height"]/2}
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [point]})
        page.evaluate("setVisibleArea(0,750,'resize')")
        page.wait_for_function("document.querySelector('#start-navigation button').getBoundingClientRect().right <= 750")
        if cdp:
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        else:
            gear.tap()
        expect(dialog).to_be_visible()
        self.assertEqual(page.evaluate("activations"), 1)
        self.assertTrue(page.locator("#options-apply").evaluate("el => el.getBoundingClientRect().right <= 750"))
        page.tap("#options-cancel")
        page.evaluate("setVisibleArea(30,750,'scroll')")
        page.wait_for_function("document.querySelector('#home').getBoundingClientRect().left >= 30")
        self.assertAlmostEqual(page.locator("#edition-switch").evaluate("el => el.getBoundingClientRect().left"),
                               30 + 12, delta=0.5)
        self.assertTrue(gear.evaluate("""b => {
          const r=b.getBoundingClientRect();
          return r.right > 750 && r.right <= 780 && r.top >= 8;
        }"""))
        self.assertTrue(page.locator("#overlay").evaluate("""el => {
          const r = el.getBoundingClientRect();
          return r.left === 0 && r.right === innerWidth && r.height >= innerHeight - 1 &&
            getComputedStyle(document.documentElement).backgroundColor === getComputedStyle(el).backgroundColor;
        }"""))
        if cdp:
            # A drag off the gear remains a scroll, not a tap.
            box = gear.bounding_box()
            assert box is not None
            for event, dy in [("touchStart", 22), ("touchMove", 86)]:
                cdp.send("Input.dispatchTouchEvent", {"type": event,
                         "touchPoints": [{"x": box["x"] + 22, "y": box["y"] + dy}]})
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
            expect(dialog).to_be_hidden()
            self.assertEqual(page.evaluate("activations"), 1)
        self.sandbox(page)
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        self.assertTrue(page.evaluate("""() => {
          const r=document.getElementById('classic-console').getBoundingClientRect();
          return r.left === 30 && r.right === 780 && r.bottom === 328 &&
            __bw.x.openbw_framebuffer_width() === 844 && __bw.x.openbw_framebuffer_height() === 390;
        }"""))
        page.evaluate("""() => {
          for (const name of ['width','height','offsetLeft','offsetTop']) delete visualViewport[name];
          window.dispatchEvent(new Event('pageshow'));
        }""")
        page.wait_for_function("document.querySelector('#classic-frame').getBoundingClientRect().width === 844")
        self.assertEqual(page.locator("#classic-frame").evaluate("el => el.getBoundingClientRect().bottom"), 390)

    def test_landscape_options(self):
        page = self.open_page(568, 320, True)
        page.tap("#start-navigation button")
        dialog = page.locator("#interface-options")
        panels = dialog.locator(".options-panels")
        for width, height in [(480, 320), (568, 320), (640, 360), (844, 390), (1024, 600), (1024, 768)]:
            with self.subTest(width=width, height=height):
                page.set_viewport_size({"width": width, "height": height})
                for tab in ("controls", "actions", "hud", "audio"):
                    page.tap("#tab-" + tab)
                    self.assertEqual(dialog.evaluate("el => [el.offsetWidth, el.offsetHeight]"), [width, height])
                    self.assertGreaterEqual(panels.evaluate("el => el.clientHeight"), height - 48)
                    self.assert_touch_targets(page, ".options-tabs button,.options-footer button,#options-close")
                    self.assertTrue(panels.evaluate("el => el.scrollWidth <= el.clientWidth"))
                    if tab == "audio":
                        self.assertTrue(panels.evaluate("el => el.scrollHeight <= el.clientHeight"))
                    elif width >= 568:
                        columns = page.locator(f"#options-{tab} > :is(.touch-options,.option-column)")
                        self.assertTrue(columns.evaluate_all("""els => {
                          const [left, right] = els.map(el => el.getBoundingClientRect());
                          return left.width > 0 && right.width > 0 && left.right < right.left &&
                                 Math.abs(left.top - right.top) < 1;
                        }"""))
        page.tap("#tab-hud")
        page.tap('[data-setting="touchHud"] [data-choice="classic"]')
        page.locator("#options-hud .option-section summary").first.tap()
        page.select_option('[data-preference="selectionScale"]', "150")
        page.set_viewport_size({"width": 390, "height": 844})
        page.tap("#touch-back")
        page.tap("#tab-hud")
        expect(page.locator('[data-preference="selectionScale"]')).to_have_value("150")
        page.set_viewport_size({"width": 844, "height": 390})
        page.tap("#options-reset")
        expect(page.locator("#touch-console-options")).to_be_hidden()
        expect(page.locator('[data-preference="selectionScale"]')).to_have_value("100")
        page.tap("#options-cancel")
        expect(dialog).to_be_hidden()

    def test_long_press_setting(self):
        page = self.open_page(750, 320, True)
        for key, value, action in [("Home", 150, "apply"), ("End", 500, "cancel")]:
            page.tap("#start-navigation button")
            page.tap("#tab-controls")
            if not page.is_visible("#hold-ms"):
                page.tap("details:has(#hold-ms) summary")
            slider = page.locator("#hold-ms")
            expect(slider).to_have_value("350" if key == "Home" else "150")
            slider.press(key)
            expect(slider).to_have_attribute("aria-valuetext", f"{value} ms")
            expect(page.locator("#hold-ms-value")).to_have_text(f"{value} ms")
            page.tap("#options-" + action)
            page.reload()
            page.wait_for_selector("#mode-campaign")
            self.assertEqual(page.evaluate("JSON.parse(localStorage.getItem('openbw-interface-v1')).options.holdMs"), 150)

    def test_touch_and_preferences(self):
        page = self.open_page(390, 844, True)
        page.tap("#start-navigation button")
        page.tap("#tab-actions")
        page.select_option('[data-preference="appearance"]', "contrast")
        page.tap("#touch-back")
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

    def assert_touch_targets(self, page, selector):
        problems = page.eval_on_selector_all(selector, """elements => {
          const problems = [];
          const visible = elements.filter(el => el.getClientRects().length);
          for (const [index, el] of visible.entries()) {
            const b = el.getBoundingClientRect();
            const label = el.id || el.ariaLabel || el.textContent.trim();
            if (b.width < 43.9 || b.height < 43.9 || b.top < 0 || b.left < 0 ||
                b.bottom > innerHeight + .5 || b.right > innerWidth + .5) problems.push([label,b.toJSON()]);
            const hit = document.elementFromPoint(b.x + b.width/2,b.y + b.height/2);
            if (!el.contains(hit)) problems.push([label,'blocked',hit?.id]);
            for (const other of visible.slice(0,index)) {
              const r = other.getBoundingClientRect();
              if (Math.min(b.right,r.right) - Math.max(b.left,r.left) > 1 &&
                  Math.min(b.bottom,r.bottom) - Math.max(b.top,r.top) > 1)
                problems.push([label,'overlaps',other.id || other.ariaLabel]);
            }
            const icon = el.querySelector(':scope > svg,:scope > img.ico');
            if (!icon || !icon.getClientRects().length) continue;
            const r = icon.getBoundingClientRect();
            if (r.width < 10 || r.height < 10 || r.x < b.x || r.y < b.y || r.right > b.right + .5 ||
                r.bottom > b.bottom + .5 || (icon.tagName === 'IMG' && !icon.naturalWidth))
              problems.push([label,'icon',r.toJSON()]);
          }
          return problems;
        }""")
        self.assertEqual(problems, [], page.viewport_size)

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_phone_landscape(self):
        page = self.open_page(568, 320, True)
        self.assert_touch_targets(page, "#campaign-start,#campaign-tutorial-choice,#play-modes button,#start-navigation button")
        page.tap("#start-navigation button")
        for tab in ("actions", "controls", "hud", "audio"):
            page.tap("#tab-" + tab)
            self.assert_touch_targets(page, ".options-tabs button,.options-footer button,#options-close")
            self.assertGreaterEqual(page.locator(".options-panels").evaluate("e => e.clientHeight"), 210)
        page.tap("#options-cancel")
        page.tap("#campaign-start")
        page.tap("#briefing-play")
        page.wait_for_selector("#briefing-transcript:not([hidden])")
        self.assert_touch_targets(page, ".briefing-actions button")
        self.assertTrue(page.locator("#briefing-text").evaluate("e => e.scrollHeight <= e.clientHeight + 1"))
        page.tap("#briefing-pause")
        page.tap("#briefing-advance")
        page.tap("#briefing-begin")
        page.wait_for_selector("#mission-caption")
        self.assert_touch_targets(page, "#topbar button,#mission-objectives summary")
        expect(page.locator("#touch-objectives")).to_be_hidden()
        page.tap("#mission-objectives summary")
        expect(page.locator("#mission-objectives-text")).to_be_visible()
        page.tap("#mission-objectives summary")
        page.tap("#settingsbtn")
        self.assert_touch_targets(page, "#settings button")
        page.tap('[data-menu-open="controls"]')
        self.assert_touch_targets(page, "#settings button:enabled")
        page.tap("#settings-close")
        page.tap("#touch-tools")
        page.tap("#quick-log")
        expect(page.locator("#mission-log p").first).to_be_visible()

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_touch_objective_placements(self):
        page = self.open_page(360, 640, True)
        page.tap("#start-navigation button")
        page.tap("#tab-hud")
        page.tap('[data-choice="toolbar"]')
        page.tap("#options-apply")
        page.tap("#campaign-start")
        page.tap("#briefing-begin")
        expect(page.locator("#mission-objectives summary")).to_be_hidden()
        page.tap("#touch-objectives")
        expect(page.locator("#mission-objectives-text")).to_be_visible()
        page.tap("#touch-objectives")
        page.tap("#settingsbtn")
        page.tap("#settings [data-options-open]")
        page.tap("#tab-hud")
        page.tap('[data-choice="menu"]')
        page.tap("#options-apply")
        expect(page.locator("#touch-objectives")).to_be_hidden()
        page.tap("#settingsbtn")
        page.tap("#menu-objectives")
        expect(page.locator("#settings-objectives #mission-objectives-text")).to_be_visible()
        page.tap("#settings-close")
        page.tap("#settingsbtn")
        page.tap("#settings [data-options-open]")
        page.tap("#tab-hud")
        page.tap('[data-choice="expanded"]')
        page.tap('[data-setting="objectiveButton"] [data-choice="right"]')
        page.tap("#options-apply")
        page.set_viewport_size({"width": 568, "height": 320})
        expect(page.locator("#hud-objectives-dock #mission-objectives-text")).to_be_visible()
        page.tap("#mission-objectives summary")
        expect(page.locator("#mission-objectives-text")).to_be_hidden()
        page.tap("#mission-objectives summary")
        expect(page.locator("#mission-objectives-text")).to_be_visible()

    def assert_build_dock(self, page, left=False):
        bounds = page.evaluate("""() => {
          const x = window.__bw.x;
          const screen = document.querySelector('#screen').getBoundingClientRect();
          const [mx,my,mw,mh] = [0,1,2,3].map(i=>x.openbw_minimap_bounds(i));
          const sx = screen.width / x.openbw_framebuffer_width();
          const sy = screen.height / x.openbw_framebuffer_height();
          const deck = document.querySelector('#card').getBoundingClientRect();
          return {left:screen.left+mx*sx, right:screen.left+(mx+mw)*sx,
                  top:screen.top+my*sy, bottom:screen.top+(my+mh)*sy, deck:deck.toJSON()};
        }""")
        deck = bounds["deck"]
        if left:
            self.assertLessEqual(deck["right"], bounds["left"])
        else:
            self.assertGreaterEqual(deck["left"], bounds["right"])
        self.assertAlmostEqual(deck["bottom"], bounds["bottom"], delta=8)
        self.assertLess(deck["top"], bounds["bottom"])
        expect(page.locator("#hud-tip")).to_be_hidden()

    def test_touch_build_preferences(self):
        page = self.open_page(360, 640, True)
        page.tap("#start-navigation button")
        page.tap("#tab-actions")
        page.tap('[data-choice="left"]')
        page.tap('[data-choice="above"]')
        page.tap("#options-apply")
        page.reload()
        expect(page.locator("body")).to_have_attribute("data-build-dock", "above")
        page.tap("#start-navigation button")
        page.tap("#tab-actions")
        page.tap('[data-choice="beside"]')
        page.tap("#options-apply")
        self.sandbox(page)
        page.wait_for_function("window.__bw?.x.openbw_idle_workers(0) > 0")
        page.keyboard.press("Backquote")
        page.tap('#card [aria-label="Build"]')
        page.wait_for_selector('#card [aria-label="Supply Depot"]')
        self.assert_build_dock(page, left=True)
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator('#card [aria-label="Build"]')).to_be_visible()

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_read_only_objectives(self):
        page = self.open_page()
        page.click("#campaign-start")
        page.click("#briefing-begin")
        page.wait_for_function("document.querySelector('#save-status').textContent.includes('Autosaved')")
        page.keyboard.press("F9")
        panel = page.locator("#mission-objectives-text")
        expect(panel.locator(".objective-line")).to_have_count(3)
        expect(panel.locator("input")).to_have_count(0)
        expect(panel.locator(".objective-progress").last).to_have_text("5/10")
        panel.locator(".objective-line").first.click()
        page.keyboard.press("F9")
        expect(panel).to_be_hidden()
        page.keyboard.press("F9")
        panel.locator(".objective-line").last.click()
        page.keyboard.press("F5")
        expect(page.locator("#save-status")).to_contain_text("Quick saved")
        page.once("dialog", lambda dialog: dialog.accept())
        page.keyboard.press("Shift+F5")
        expect(page.locator("#save-status")).to_contain_text("restored", timeout=15000)
        page.keyboard.press("F9")
        expect(panel.locator(".objective-progress").last).to_have_text("5/10")
        expect(panel.locator(".met")).to_have_count(0)
        expect(page.locator("#objective-update")).to_be_hidden()

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_pinned_details_cancel(self):
        page = self.open_page(640, 360, True, touchFavorite="details")
        page.tap("#campaign-start")
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        page.tap("#touch-tools")
        page.tap("#quick-army")
        page.tap('#card [aria-label="Attack"]')
        expect(page.locator("#touch-favorite")).to_be_disabled()
        page.tap("#touch-favorite", force=True)
        expect(page.locator("#active-mode")).to_be_hidden()
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator('#card [aria-label="Attack"]')).to_be_visible()
        page.tap("#touch-tools")
        page.tap("#quick-worker")
        page.tap("#touch-favorite")
        expect(page.locator("#active-mode")).to_contain_text("Inspect")
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator("#active-mode")).to_be_hidden()
        expect(page.locator('#card [aria-label="Build"]')).to_be_visible()
        page.tap('#card [aria-label="Build"]')
        page.tap('#card [aria-label="Supply Depot"]')
        expect(page.locator("#touch-favorite")).to_be_disabled()
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator('#card [aria-label="Build"]')).to_be_visible()

    @unittest.skipUnless(os.getenv("OPENBW_BUNKER"), "Requires timed terran03 mission")
    def test_large_timed_hud(self):
        for hand, placement in [("right", "right"), ("left", "right"), ("right", "toolbar")]:
            with self.subTest(hand=hand, placement=placement):
                page = self.open_page(568, 320, True, sound="pinned", fullscreen="pinned", touchFavorite="army",
                                      scale=150, commandScale="130", minimap=200, hand=hand, objectiveButton=placement)
                page.goto(BASE + "?campaign-debug=1&mission=terran03&autostart=1")
                page.tap("#briefing-begin")
                page.wait_for_selector("#mission-countdown")
                page.tap("#touch-favorite")
                attack = page.locator('#card [aria-label="Attack"]')
                expect(attack).to_be_visible()
                toggle = "#mission-objectives summary" if placement == "right" else "#touch-objectives"
                for width, height in [(568, 320), (320, 568), (640, 360)]:
                    page.set_viewport_size({"width": width, "height": height})
                    page.wait_for_timeout(250)
                    before = attack.bounding_box()
                    page.tap(toggle)
                    expect(page.locator("#mission-objectives-text")).to_be_visible()
                    page.wait_for_timeout(200)
                    self.assertEqual(attack.bounding_box(), before)
                    self.assert_touch_targets(page, "#card button,#topbar button,#mission-objectives summary,#wires canvas")
                    self.assertTrue(page.locator("#card .cmd .lbl").evaluate_all(
                        "labels => labels.every(el=>!el.offsetHeight || el.scrollHeight <= el.clientHeight + 1)"))
                    self.assertTrue(page.evaluate("""() => {
                      const panel = document.querySelector('#mission-objectives').getBoundingClientRect();
                      return document.querySelector('#mission-objectives-text').clientHeight >= 28 &&
                        [...document.querySelectorAll('#card button,#topbar button,#wires canvas,#mission-countdown,#resources')]
                          .filter(el=>el.offsetHeight).every(el=>{
                            const r = el.getBoundingClientRect();
                            return r.bottom <= panel.top || panel.bottom <= r.top || r.right <= panel.left || panel.right <= r.left;
                          });
                    }"""))
                    page.tap(toggle)
                page.close()

    def test_touch_modes(self):
        page = self.open_page(640, 360, True)
        page.tap("#mode-sandbox")
        page.tap("#practice-options summary")
        page.select_option("#solo-position", index=1)
        page.tap("#start-game")
        page.wait_for_function("window.__bw?.x.openbw_frame()>5")
        page.touchscreen.tap(272, 236)
        page.wait_for_selector('#card [aria-label="Build"]')
        page.tap("#touch-tools")
        page.touchscreen.tap(440, 165)
        expect(page.locator("#quick-panel")).to_be_hidden()
        page.wait_for_timeout(400)
        self.assertEqual(page.evaluate("window.__bw.x.openbw_idle_workers(0)"), 4)
        page.tap("#touch-tools")
        page.tap("#quick-queue")
        expect(page.locator("#active-mode")).to_contain_text("Queue")
        page.tap("#touch-tools")
        page.tap("#quick-details")
        expect(page.locator("#active-mode")).to_contain_text("Inspect")
        expect(page.locator("#touch-queue")).to_have_attribute("aria-pressed", "false")
        page.tap("#active-mode")
        page.touchscreen.tap(440, 165)
        page.wait_for_function("window.__bw.x.openbw_idle_workers(0)===3")
        page.tap('#card [aria-label="Build"]')
        expect(page.locator('#card [aria-label="Supply Depot"]')).to_be_visible()

    def test_touch_fast_selection_and_repeat(self):
        page = self.open_page(844, 390, True, repeatBuild="on", returnSelection="on", grid="on", lens="on")
        tap = page.touchscreen.tap
        page.tap("#mode-sandbox")
        page.tap("#practice-options summary")
        page.select_option("#solo-position", index=1)
        page.tap("#practice-resources")
        page.tap("#start-game")
        page.wait_for_function("window.__bw?.x.openbw_frame()>5")
        tap(374, 251)
        tap(374, 251)
        tiles = page.locator("#wires canvas")
        expect(tiles).to_have_count(4)
        tiles.first.tap()
        tap(322, 32)
        page.wait_for_function("window.__bw.x.openbw_idle_workers(0)===3")
        expect(tiles).to_have_count(1)
        tap(422, 195)
        expect(tiles).to_have_attribute("data-name", "Command Center")
        page.tap("#touch-tools")
        page.tap("#quick-worker")
        page.tap('#card [aria-label="Supply Depot"]')
        tap(498, 94)
        expect(page.locator("#placement-lens")).to_be_visible()
        expect(page.locator("#placement-grid")).to_be_visible()
        worker = tiles.first.get_attribute("data-id")
        page.tap('#card [aria-label="Confirm"]')
        expect(page.locator('#card [aria-label="Confirm"]')).to_have_attribute("aria-disabled", "true")
        self.assertNotEqual(worker, tiles.first.get_attribute("data-id"))
        page.tap('#card [aria-label="Cancel"]')
        expect(tiles).to_have_attribute("data-name", "Command Center")

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_follow_and_briefing_audio(self):
        page = self.open_page(844, 390, True, briefingStart="play", armyPriority="on")
        audio = page.evaluate("typeof AudioContext === 'function' || typeof webkitAudioContext === 'function'")
        page.add_init_script("""if (window.AudioContext || window.webkitAudioContext)
          window.AudioContext = class extends (window.AudioContext || window.webkitAudioContext) {
            constructor(...args) { super(...args); window.testAudio = this; }
        }""")
        page.reload()
        page.tap("#campaign-start")
        page.wait_for_selector("#briefing-transcript:not([hidden])")
        page.tap("#briefing-pause")
        if audio:
            page.wait_for_function("window.testAudio?.state==='suspended'")
        page.tap("#briefing-transcript summary")
        page.tap("#briefing-transcript button")
        if audio:
            page.wait_for_function("window.testAudio.state==='running'")
        expect(page.locator("#briefing-state")).to_have_text("Paused")
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw.x.openbw_frame()>4")
        if audio:
            page.wait_for_function("window.testAudio.state==='running'")
        page.tap("#touch-tools")
        page.tap("#quick-army")
        page.tap("#touch-tools")
        page.tap("#quick-follow")
        page.wait_for_timeout(250)
        self.assertTrue(page.evaluate("[0,1].every(i=>window.__bw.x.openbw_camera(i)>=0)"))
        page.evaluate(r"""() => {
            const {x,memory}=window.__bw;
            const buf=new Uint8Array(memory.buffer,x.openbw_debug_units());
            const worker=new TextDecoder().decode(buf.subarray(0,buf.indexOf(0))).split('\n')
                .map(r=>r.split('\t')).find(r=>r[1]==='SCV' && r[2]==='1');
            x.openbw_debug_select(+worker[0],1);
        }""")
        expect(page.locator('#wires canvas[data-name="SCV"]')).to_have_count(1)
        self.assertGreater(page.locator('#wires canvas[data-name="Marine"]').count(), 0)

    def test_custom_deck(self):
        page = self.open_page(390, 844, True)
        page.tap("#start-navigation button")
        page.tap("#tab-actions")
        page.tap("#deck-editor summary")
        page.locator("#deck-slots select").first.select_option(label="Repair")
        page.tap("#options-apply")
        page.reload()
        page.tap("#mode-sandbox")
        page.tap("#start-game")
        page.wait_for_function("window.__bw?.x.openbw_frame()>5")
        page.tap("#touch-tools")
        page.tap("#quick-worker")
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator('#card [aria-label="Repair"]')).to_be_visible()
        page.tap('#card [aria-label="More"]')
        expect(page.locator('#card [aria-label="Attack"]')).to_be_visible()

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_touch_command_press(self):
        for hud in ("classic", "compact"):
            with self.subTest(hud=hud):
                page = self.open_page(844, 390, True, touchHud=hud)
                page.tap("#campaign-start")
                page.tap("#briefing-begin")
                page.wait_for_function("window.__bw?.x.openbw_frame()>4")
                page.tap("#touch-tools")
                page.tap("#quick-army")
                attack = page.locator('#card [aria-label="Attack"]')
                # Hold :active on the coarse-pointer layout instead of sampling after tap().
                attack.hover()
                page.mouse.down()
                self.assertTrue(attack.evaluate("""e => e.matches(':active') &&
                    getComputedStyle(e).boxShadow === 'none' &&
                    getComputedStyle(e, '::before').boxShadow === 'none' &&
                    getComputedStyle(e).outlineStyle === 'none'"""))
                self.assertTrue(attack.evaluate("""e => {
                  document.body.dataset.appearance = 'contrast';
                  const s = getComputedStyle(e);
                  const singleEdge = s.boxShadow !== 'none' &&
                    (s.borderWidth === '0px' || s.borderColor === 'rgba(0, 0, 0, 0)');
                  document.body.dataset.appearance = 'standard';
                  return singleEdge;
                }"""))
                page.mouse.up()
                page.tap('#card [aria-label="Cancel"]')
                expect(attack).to_be_visible()
                attack.tap()
                expect(page.locator('#card [aria-label="Cancel"]')).to_be_visible()
                page.close()

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_stable_touch_card(self):
        page = self.open_page(568, 320, True)
        page.tap("#campaign-start")
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw?.x.openbw_frame()>5")
        page.tap("#touch-tools")
        page.tap("#quick-army")
        attack = page.locator('#card [aria-label="Attack"]')
        expect(attack).to_be_visible()
        for width, height in [(568, 320), (390, 844), (844, 390)]:
            page.set_viewport_size({"width": width, "height": height})
            with self.subTest(width=width):
                page.wait_for_timeout(250)
                bounds = attack.bounding_box()
                # Compare rendered button pixels; isolate the live battlefield underneath.
                style = "#screen { visibility:hidden !important }"
                before = attack.screenshot(style=style, animations="disabled")
                page.tap("#mission-objectives summary")
                page.wait_for_timeout(250)
                self.assertEqual(attack.bounding_box(), bounds)
                self.assertTrue(attack.screenshot(style=style, animations="disabled") == before,
                                "Opening objectives changed the pixels of the attack button")
                page.tap("#mission-objectives summary")
        tiles = page.locator("#wires canvas")
        first = tiles.first
        name = first.get_attribute("data-name")
        matching = page.locator(f'#wires canvas[data-name="{name}"]').count()
        first.tap()
        first.tap()
        expect(tiles).to_have_count(matching)

    @unittest.skipUnless(os.getenv("OPENBW_TOUCH_LONG"), "Real-time training and construction")
    def test_touch_playthrough(self):
        page = self.open_page(844, 390, True, groups="pinned", production="on")
        tap = page.touchscreen.tap
        page.tap("#mode-sandbox")
        page.tap("#practice-options summary")
        page.select_option("#solo-position", index=1)
        page.tap("#practice-resources")
        page.tap("#start-game")
        page.wait_for_function("window.__bw?.x.openbw_frame()>5")
        # Fixed Weave spawn. Read the engine to check results, never to issue orders.
        tap(374, 251)
        page.wait_for_selector('#card [aria-label="Build"]')
        tap(322, 32)
        page.wait_for_function("window.__bw.x.openbw_idle_workers(0)===3")
        for building, x, y, idle in [("Supply Depot", 498, 94, 2), ("Barracks", 302, 311, 1)]:
            page.tap("#touch-tools")
            page.tap("#quick-worker")
            page.tap(f'#card [aria-label="{building}"]')
            tap(x, y)
            page.tap('#card [aria-label="Confirm"][aria-disabled="false"]')
            page.wait_for_function("idle => window.__bw.x.openbw_idle_workers(0)===idle", arg=idle)
            page.wait_for_function(r"""name => {
                const {x, memory} = window.__bw;
                const buf = new Uint8Array(memory.buffer, x.openbw_debug_units());
                return new TextDecoder().decode(buf.subarray(0, buf.indexOf(0))).includes(`\t${name}\t`);
            }""", arg=building)
        page.wait_for_function("window.__bw.x.openbw_idle_workers(0)>=3", timeout=100000)
        tap(302, 311)
        marine = '#card [aria-label="Marine"]'
        page.wait_for_selector(marine)
        page.tap(marine)
        page.tap(marine)
        page.wait_for_selector("#play-shortcuts button:has-text('Training')")
        page.wait_for_selector("#play-shortcuts button:has-text('Training')", state="hidden", timeout=60000)
        page.tap("#touch-tools")
        page.tap("#quick-army")
        expect(page.locator('#wires canvas[data-name="Marine"]')).to_have_count(2)
        tap(225, 237)
        page.tap("#touch-tools")
        page.tap("#quick-groups")
        slot = page.locator('[data-touch-group="1"]')
        slot.scroll_into_view_if_needed()
        slot.tap(trial=True)
        group = slot.bounding_box()
        self.assertIsNotNone(group)
        assert group is not None
        point = dict(x=group["x"] + group["width"]/2, y=group["y"] + group["height"]/2)
        cdp = page.context.new_cdp_session(page)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [point]})
        page.wait_for_timeout(600)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_function("(window.__bw.x.openbw_group_info(1)&255)===2")
        if page.locator("#settingsbtn").get_attribute("aria-expanded") == "true":
            page.tap("#settings-close")
        page.tap('#play-shortcuts button[aria-label^="Group 1:"]')
        page.tap('#card [aria-label="Attack"]')
        expect(page.locator("#target-hint")).to_contain_text("attack-move")
        tap(176, 258)
        page.set_viewport_size({"width": 390, "height": 844})
        self.assert_touch_targets(page, "#card button,#topbar button")
        page.tap('#card [aria-label="Stop"]')

    def test_mobile_construction(self):
        page = self.open_page(320, 568, True, workerAction="repair")
        page.tap("#mode-sandbox")
        page.tap("#practice-options summary")
        page.check("#practice-resources")
        page.tap("#start-game")
        page.wait_for_function("window.__bw?.x.openbw_idle_workers(0) > 0")
        page.keyboard.press("Backquote")
        page.wait_for_selector('#card [aria-label="Repair"]')
        self.assert_touch_targets(page, "#card button,#topbar button")
        page.tap("#touch-tools")
        page.tap("#quick-queue")
        expect(page.locator("#touch-queue")).to_have_attribute("aria-pressed", "true")
        page.tap("#touch-tools")
        page.tap("#quick-queue")
        page.tap("#touch-tools")
        page.tap("#quick-hide")
        expect(page.locator("#card")).to_be_hidden()
        page.tap("#restore-hud")
        page.tap('#card [aria-label="More"]')
        expect(page.locator('#card [aria-label="Attack"]')).to_be_visible()
        page.tap('#card [aria-label="Back"]')
        page.tap('#card [aria-label="Build"]')
        page.wait_for_selector('#card [aria-label="Supply Depot"]')
        self.assert_build_dock(page)
        self.assert_touch_targets(page, "#card button")
        page.tap('#card [aria-label="Supply Depot"]')
        page.wait_for_selector('#card [aria-label="Confirm"]')
        for w, h in [(568, 320), (320, 568)]:
            page.set_viewport_size({"width": w, "height": h})
            page.wait_for_timeout(300)
            self.assert_touch_targets(page, "#card button,#topbar button")
            expect(page.locator("#card button")).to_have_count(2)
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator('#card [aria-label="Build"]')).to_be_visible()

    def test_narrow_build_pages(self):
        page = self.open_page(320, 568, True, hand="left", minimap=200, scale=150,
                              unavailable="show", touchFavorite="queue")
        self.sandbox(page)
        page.wait_for_function("window.__bw?.x.openbw_idle_workers(0) > 0")
        page.keyboard.press("Backquote")
        page.tap("#touch-favorite")
        expect(page.locator("#touch-queue")).to_have_attribute("aria-pressed", "true")
        page.tap("#touch-favorite")
        page.tap('#card [aria-label="Build"]')
        page.wait_for_selector(".tray-next")
        self.assert_build_dock(page, left=True)
        buildings = page.locator('#card [data-building="true"]')
        expected = set(buildings.evaluate_all("items => items.map(e => e.ariaLabel)"))
        seen = set()
        for _ in range(len(expected)):
            self.assert_touch_targets(page, "#card button")
            seen.update(buildings.evaluate_all("items => items.filter(e => e.offsetWidth).map(e => e.ariaLabel)"))
            if seen == expected:
                break
            page.tap(".tray-next")
        self.assertEqual(seen, expected)
        page.set_viewport_size({"width": 568, "height": 320})
        expect(page.locator(".tray-next")).to_have_count(0)
        expect(page.locator('#card [data-building="true"]:visible')).to_have_count(len(expected))
        page.tap('#card [aria-label="Cancel"]')
        expect(page.locator('#card [aria-label="Build"]')).to_be_visible()

    @unittest.skipUnless(os.getenv("OPENBW_BUNKER"), "Requires prepared terran03 mission")
    def test_scv_bunker(self):
        for preference, expected, threshold in [("repair", 34, 350), ("enter", 92, 350), ("select", None, 350),
                                                ("repair", 92, 150), ("repair", 34, 500)]:
            with self.subTest(preference=preference, threshold=threshold):
                page = self.open_page(640, 360, True, scvTap=preference, workerAction="repair", holdMs=threshold)
                page.goto(BASE + "?campaign-debug=1&mission=terran03&autostart=1")
                page.tap("#briefing-begin")
                page.wait_for_function("window.__bw.x.openbw_frame() > 2")
                page.evaluate(r"""() => {
                  const {x,memory}=window.__bw;
                  window.readUnits = () => {
                    const bytes = new Uint8Array(memory.buffer,x.openbw_debug_units());
                    return new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))).trim().split('\n').map(s=>s.split('\t'));
                  };
                  const bunker = readUnits().find(r=>r[1]==='Bunker');
                  window.worker = readUnits().find(r=>r[1]==='SCV')[0];
                  x.openbw_pan(+bunker[3]-320-x.openbw_camera(0),+bunker[4]-180-x.openbw_camera(1));
                  x.openbw_debug_set_life(+bunker[0],200,-1);
                  x.openbw_debug_select(+worker,0);
                }""")
                page.wait_for_selector('#card [aria-label="Repair"]')
                if threshold == 350:
                    page.touchscreen.tap(320, 180)
                else:
                    # Identical 250 ms touch: only the shorter threshold should board.
                    page.evaluate("""() => {
                      const canvas = document.getElementById('screen');
                      const touch = {identifier:1, target:canvas, clientX:320, clientY:180};
                      for (const [type,stamp] of [['touchstart',100],['touchend',350]]) {
                        const event = new Event(type, {cancelable:true});
                        Object.assign(event, {touches:type==='touchstart'?[touch]:[], changedTouches:[touch]});
                        Object.defineProperty(event,'timeStamp',{value:stamp});
                        canvas.dispatchEvent(event);
                      }
                    }""")
                if expected:
                    page.wait_for_function("order => +readUnits().find(row => row[0]===worker)[5] === order",
                                           arg=expected, timeout=3500)
                else:
                    expect(page.locator("#wires canvas")).to_have_attribute("data-name", "Bunker")
                page.close()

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
        page.click("#manage-saves")
        with page.expect_download() as download:
            page.locator('button[aria-label*="Export First base"]').click()
        other = self.open_page()
        other.click("#save-management summary")
        other.set_input_files("#import-save", {"name": "broken.json", "mimeType": "application/json", "buffer": b"{}"})
        expect(other.locator("#import-status")).to_contain_text("Import failed")
        other.set_input_files("#import-save", download.value.path())
        expect(other.locator("#import-status")).to_contain_text("Imported")
        other.click("#manage-saves")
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
        page.click("#manage-saves")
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

    def assert_results_fit(self, page):
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        self.assert_touch_targets(page, "#gameover button")
        issues = page.evaluate("""() => {
          const dialog = document.querySelector('#gameover'), style = getComputedStyle(dialog);
          const card = dialog.querySelector('.go-card').getBoundingClientRect();
          const errors = [];
          if (card.top < parseFloat(style.paddingTop) - 1 || card.left < parseFloat(style.paddingLeft) - 1 ||
              card.bottom > innerHeight - parseFloat(style.paddingBottom) + 1 ||
              card.right > innerWidth - parseFloat(style.paddingRight) + 1) errors.push('unsafe area');
          for (const el of document.querySelectorAll('#gameover,.go-card,.go-panels,.go-actions,#gameover button')) {
            if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
              errors.push(el.id || el.className);
          }
          const next = document.querySelector('#go-next');
          if (!next.hidden) {
            const center = el => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
            for (const child of next.children)
              if (Math.abs(center(child) - center(next)) > 1) errors.push('Next Mission alignment');
          }
          return errors;
        }""")
        self.assertEqual(issues, [], page.viewport_size)

    @unittest.skipUnless(os.getenv("OPENBW_CAMPAIGN"), "Requires prepared terran01 mission")
    def test_campaign_results(self):
        page = self.open_page(844, 390, True, touchHud="classic")
        page.emulate_media(reduced_motion="reduce")
        cdp = page.context.new_cdp_session(page) if self.browser.browser_type.name == "chromium" else None
        if cdp:
            cdp.send("Emulation.setSafeAreaInsetsOverride", {"insets": {"left": 47, "right": 47, "bottom": 21}})
        page.tap("#campaign-start")
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        page.evaluate("__bw.x.openbw_debug_outcome(1)")
        expect(page.locator("#go-title")).to_have_text("Victory!")
        expect(page.locator("#go-highlights strong")).to_have_count(6)
        expect(page.locator("#go-next")).to_be_enabled()
        expect(page.locator("#go-replay")).to_be_hidden()
        for width, height in [(844, 390), (844, 285), (640, 360), (568, 320), (480, 260), (320, 568), (390, 844)]:
            with self.subTest(width=width, height=height):
                if cdp and width == 640:
                    cdp.send("Emulation.setSafeAreaInsetsOverride", {"insets": {"left": 0, "right": 0, "bottom": 0}})
                page.set_viewport_size({"width": width, "height": height})
                self.assert_results_fit(page)
                actions = page.locator(".go-actions").bounding_box()
                page.tap("#go-stats-tab")
                expect(page.locator("#go-stats .me")).to_be_visible()
                expect(page.locator("#go-highlights")).to_be_hidden()
                self.assert_results_fit(page)
                self.assertEqual(actions, page.locator(".go-actions").bounding_box())
                page.tap("#go-summary-tab")
        page.tap("#go-next")
        page.wait_for_selector("#briefing-begin")
        self.assertIn("mission=terran02", page.url)
        page.tap("#briefing-begin")
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        page.evaluate("__bw.x.openbw_debug_outcome(2)")
        expect(page.locator("#go-title")).to_have_text("Defeat")
        expect(page.locator("#go-next")).to_be_hidden()
        self.assert_results_fit(page)
        page.tap("#go-retry")
        page.wait_for_selector("#briefing-begin")
        self.assertIn("mission=terran02", page.url)

    def test_sandbox_results(self):
        page = self.open_page()
        self.sandbox(page)
        page.wait_for_function("window.__bw?.x.openbw_frame()>4")
        page.evaluate("__bw.x.openbw_debug_outcome(2)")
        expect(page.locator("#gameover")).to_be_visible()
        expect(page.locator("#go-retry")).to_be_hidden()
        page.focus("#go-summary-tab")
        page.keyboard.press("ArrowRight")
        expect(page.locator("#go-stats-tab")).to_be_focused()
        expect(page.locator("#go-stats-tab")).to_have_attribute("aria-selected", "true")
        expect(page.locator("#go-table")).to_be_visible()
        page.keyboard.press("Home")
        expect(page.locator("#go-summary-tab")).to_be_focused()
        expect(page.locator("#go-highlights")).to_be_visible()
        self.assert_results_fit(page)
        with page.expect_download() as download:
            page.click("#go-replay")
        self.assertTrue(download.value.suggested_filename.endswith(".rep"))
        page.click("#go-close")
        expect(page.locator("#gameover")).to_be_hidden()

    def test_result_statistics_pages(self):
        page = self.open_page(428, 304, True)
        page.evaluate("""async () => {
          const ui = await import('./campaign-presentation.js');
          document.getElementById('go-title').textContent = 'Disconnected: ' + 'Long reason from the host. '.repeat(6);
          document.getElementById('go-progress').textContent = 'Map: Weave v1';
          const players = Array.from({length: 8}, (_, i) => [+(i === 2), i%3, i, 60, 8, 25000, 12345, 100+i, 3, 4]);
          ui.presentResult(players, 3720, null, false);
        }""")
        page.tap("#go-stats-tab")
        expect(page.locator("#go-more")).to_be_visible()
        self.assert_results_fit(page)
        scores = page.locator("#go-stats tbody tr:visible td:last-child")
        seen = set()
        for _ in range(8):
            seen.update(scores.all_text_contents())
            if len(seen) == 8:
                break
            page.tap("#go-more")
        self.assertEqual(seen, {str(i) for i in range(100, 108)})
        page.tap("#go-prev")
        self.assertNotIn("107", scores.all_text_contents())
        page.set_viewport_size({"width": 1366, "height": 768})
        expect(page.locator("#go-pages")).to_be_hidden()
        expect(scores).to_have_count(8)
        self.assert_results_fit(page)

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
