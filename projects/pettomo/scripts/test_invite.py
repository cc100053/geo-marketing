"""Run with Python Playwright and Chromium. All network requests are intercepted."""
import shutil
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

HTML = Path(__file__).resolve().parents[1] / "html"
URL = "https://pet-app-702be.web.app/invite"
STORE = "https://apps.apple.com/app/id6757725650"
APP = "com.cc100053.pet://invite?invite_code=ABC123"


class InviteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(executable_path=shutil.which("chromium"))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.page = self.browser.new_page(
            user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Line/14",
            viewport={"width": 320, "height": 568}, is_mobile=True, has_touch=True,
        )
        self.addCleanup(self.page.close)
        self.page.set_default_timeout(5000)
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(error))
        self.store_requests = []
        self.page.route("**/*", self.route)
        self.page.add_init_script("""
          window.writes = [];
          window.mode = 'ok';
          Object.defineProperty(navigator, 'clipboard', {get: () =>
            mode.startsWith('legacy') ? undefined : {writeText: async value => {
              writes.push(value);
              if (mode === 'denied') throw new DOMException('', 'NotAllowedError');
              if (mode === 'pending') await new Promise(r => window.finish = r);
            }}
          });
          document.execCommand = action => {
            writes.push(getSelection().toString());
            return action === 'copy' && mode === 'legacy';
          };
          document.addEventListener('click', event => {
            if (event.target.id === 'open') {
              event.preventDefault();
              window.appLink = event.target.href;
            }
          });
        """)

    def route(self, route):
        request = route.request
        if request.url.split("?")[0] == URL:
            route.fulfill(path=HTML / "invite.html")
        elif request.url == STORE:
            self.store_requests.append(request.headers.get("referer"))
            route.fulfill(body="App Store", content_type="text/html")
        elif request.url.endswith("/assets/invite_cat.webp"):
            route.fulfill(path=HTML / "assets/invite_cat.webp")
        else:
            route.abort()

    def tearDown(self):
        self.assertFalse(self.errors)

    def test_open_app(self):
        for query in ("invite_code=abc123", "code=%20ABC123%20&source=line"):
            self.page.goto(URL + "?" + query)
            self.page.tap("#open")
            self.assertEqual(self.page.evaluate("appLink"), APP)
            self.assertEqual(self.page.evaluate("writes"), [])
            self.assertFalse(self.store_requests)

    def test_bad_links(self):
        for query in ("", "code=", "code=ABC12", "invite_code=ABC1234", "code=ABC%3C12",
                      "invite_code=ABC123&code=XYZ123", "code=ABC123&code=ABC123"):
            self.page.goto(URL + "?" + query)
            for selector in ("#code-row", "#steps", "#open"):
                self.assertFalse(self.page.is_visible(selector))
            self.assertIn("malformed", self.page.inner_text("h1"))
            self.assertEqual(self.page.get_attribute("#get", "href"), STORE)

    def test_copy_and_download(self):
        for mode in ("ok", "legacy"):
            self.page.goto(URL + "?invite_code=abc123")
            self.page.evaluate("value => window.mode = value", mode)
            self.page.evaluate("""() => addEventListener('pagehide', () => {
                sessionStorage.count = writes.length;
                sessionStorage.correct = writes[0] === 'ABC123';
            })""")
            self.page.tap("#get")
            self.page.wait_for_url(STORE)
            self.page.go_back()
            self.assertEqual(self.page.evaluate("sessionStorage.count"), "1")
            self.assertEqual(self.page.evaluate("sessionStorage.correct"), "true")
            self.page.tap("#open")
            self.assertEqual(self.page.evaluate("appLink"), APP)
        self.assertEqual(self.store_requests, [None, None])

    def test_manual_fallback(self):
        for mode in ("denied", "legacy-failed", "pending"):
            self.page.goto(URL + "?code=ABC123")
            self.page.evaluate("value => window.mode = value", mode)
            self.page.tap("#get")
            self.page.wait_for_selector("#feedback.manual")
            self.assertEqual(self.page.evaluate("writes"), ["ABC123"])
            self.assertEqual(self.page.inner_text("#code"), "ABC123")
            self.page.tap("#get")
            self.page.wait_for_url(STORE)
        self.assertEqual(len(self.store_requests), 3)

    def test_open_supersedes_download(self):
        self.page.goto(URL + "?code=ABC123")
        self.page.evaluate("mode = 'pending'")
        self.page.tap("#get")
        self.page.tap("#open")
        self.page.evaluate("finish()")
        self.page.wait_for_selector("#feedback")
        self.assertEqual(self.page.evaluate("appLink"), APP)
        self.assertFalse(self.store_requests)

    def test_small_screen(self):
        for lang in ("en", "zh-Hant", "zh-Hans", "ja", "ko"):
            self.page.goto(URL + "?code=ABC123&lang=" + lang)
            self.assertEqual(self.page.get_attribute("html", "lang"), lang)
            self.assertTrue(self.page.inner_text("#steps"))
            self.assertLessEqual(self.page.locator("#open").bounding_box()["y"] + 44, 568)
            self.page.tap("#copy")
            self.assertEqual(self.page.evaluate("writes"), ["ABC123"])
            self.assertTrue(self.page.inner_text("#feedback"))
            self.page.evaluate("mode = 'denied'")
            self.page.tap("#copy")
            self.page.wait_for_selector("#feedback.manual")
            self.assertTrue(self.page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            self.assertFalse(self.store_requests)


if __name__ == "__main__":
    unittest.main()
