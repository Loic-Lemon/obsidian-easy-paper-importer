"""Run the companion in isolated Firefox against a synthetic authenticated publisher.

Requires Python selenium, Firefox, Node, npm dependencies, and openssl. Build the
extension first with `npm run build:firefox`. No user browser profile or login is used.
"""

import argparse
import base64
import http.client
import json
from pathlib import Path
import plistlib
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import zipfile

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait


ROOT = Path(__file__).resolve().parents[1]
HOST = "arxiv.org"
ARTICLE = f"https://{HOST}/abs/2601.12345"
PASSWORD_SENTINEL = "password-never-transfer-fixture"
CSRF_SENTINEL = "csrf-never-transfer-fixture"
COOKIE_SENTINEL = "synthetic-firefox-session"
PDF = b"%PDF-1.7\nFirefox browser-managed authenticated download fixture.\n%%EOF\n"


class PublisherProxy(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, context, cross_origin=False):
        self.context = context
        self.cross_origin = cross_origin
        self.cross_origin_pdfs = 0
        self.authorized_pdfs = 0
        self.unauthorized_pdfs = 0
        self.pages = 0
        super().__init__(("127.0.0.1", 0), PublisherRequest)


class PublisherRequest(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            self.request.settimeout(15)
            incoming = self.request.makefile("rb")
            line = incoming.readline(8192).decode("ascii", errors="replace")
            while incoming.readline(8192) not in (b"\r\n", b"\n", b""):
                pass
            target = line.split(" ")[1] if " " in line else ""
            if target not in (f"{HOST}:443", f"www.{HOST}:443"):
                self.request.sendall(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
                return
            self.request.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
            secure = self.server.context.wrap_socket(self.request, server_side=True)
            incoming = secure.makefile("rb")
            request = incoming.readline(8192).decode("ascii", errors="replace")
            headers = {}
            while True:
                header = incoming.readline(8192)
                if header in (b"\r\n", b"\n", b""):
                    break
                key, _, value = header.decode("latin-1").partition(":")
                headers[key.lower()] = value.strip()
            route = request.split(" ")[1] if " " in request else "/"
            status, body, content_type, extra = "200 OK", b"", "text/html; charset=utf-8", []
            if route.startswith("/abs/"):
                self.server.pages += 1
                body = f'''<!doctype html><html><head><title>Firefox smoke paper</title>
<meta name="citation_doi" content="10.48550/arXiv.2601.12345">
<meta name="citation_pdf_url" content="{'https://www.arxiv.org/fixture.pdf' if self.server.cross_origin else '/fixture.pdf'}">
<meta name="csrf-token" content="{CSRF_SENTINEL}"></head>
<body><h1>Firefox smoke paper</h1><p>Synthetic signed-in publisher fixture.</p>
<input type="password" hidden value="{PASSWORD_SENTINEL}"></body></html>'''.encode()
                extra.append(f"Set-Cookie: epi_fixture={COOKIE_SENTINEL}; Secure; HttpOnly; SameSite=Lax; Domain=arxiv.org; Path=/")
            elif route in ("/fixture.pdf", "/pdf/2601.12345"):
                # This synthetic server checks its own test cookie; extension code never reads it.
                if f"epi_fixture={COOKIE_SENTINEL}" in headers.get("cookie", ""):
                    self.server.authorized_pdfs += 1
                    if target == f"www.{HOST}:443":
                        self.server.cross_origin_pdfs += 1
                    body, content_type = PDF, "application/pdf"
                    extra.extend([f"Access-Control-Allow-Origin: https://{HOST}", "Access-Control-Allow-Credentials: true"])
                else:
                    self.server.unauthorized_pdfs += 1
                    status, body = "401 Unauthorized", b"<html>Sign in required</html>"
            else:
                status, body = "404 Not Found", b"<html>Not found</html>"
            response = [f"HTTP/1.1 {status}", f"Content-Length: {len(body)}", f"Content-Type: {content_type}", "Cache-Control: no-store", "Connection: close", *extra, "", ""]
            secure.sendall("\r\n".join(response).encode("ascii") + body)
            secure.close()
        except (OSError, ssl.SSLError, ValueError):
            # Firefox may abandon speculative connections during shutdown.
            pass


def wait_state(directory, predicate, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            state = json.loads((directory / "state.json").read_text())
            if predicate(state):
                return state
        except (OSError, json.JSONDecodeError):
            pass
        threading.Event().wait(0.1)
    raise AssertionError("The local receiver did not reach the expected state.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--firefox", default="/Applications/Firefox.app/Contents/MacOS/firefox")
    parser.add_argument("--cross-origin", action="store_true", help="Serve the protected PDF from the approved www.arxiv.org origin with explicit credentialed CORS.")
    parser.add_argument("--start-on-demand", action="store_true", help="Start the receiver only when Firefox invokes an isolated profile-local obsidian protocol handler.")
    arguments = parser.parse_args()
    driver, fixture, proxy = None, None, None
    with tempfile.TemporaryDirectory(prefix="easy-paper-firefox-smoke-") as temporary:
        temporary = Path(temporary)
        try:
            certificate, private_key = temporary / "publisher.pem", temporary / "publisher.key"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", f"/CN={HOST}", "-keyout", str(private_key), "-out", str(certificate)], check=True, capture_output=True)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.set_alpn_protocols(["http/1.1"])
            context.load_cert_chain(certificate, private_key)
            proxy = PublisherProxy(context, arguments.cross_origin)
            proxy_thread = threading.Thread(target=proxy.serve_forever, daemon=True)
            proxy_thread.start()
            proxy_port = proxy.server_address[1]
            denied = http.client.HTTPSConnection("127.0.0.1", proxy_port, context=ssl._create_unverified_context(), timeout=10)
            denied.set_tunnel(HOST, 443)
            denied.request("GET", "/fixture.pdf")
            assert denied.getresponse().status == 401, "Fixture must reject unauthenticated PDF requests."
            denied.close()

            vault = temporary / "fixture-vault"
            fixture_command = ["node", "tests/fixtures/companion-smoke.mjs", str(vault)]
            if arguments.start_on_demand:
                fixture_command.append("--wait-for-launch")
            fixture = subprocess.Popen(fixture_command, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            startup = fixture.stdout.readline()
            if not startup:
                raise RuntimeError("Fixture failed: " + fixture.stderr.read())
            config = json.loads(startup)
            assert base64.b64decode(config["expectedPdfBase64"]) == PDF

            package = temporary / "companion.xpi"
            with zipfile.ZipFile(package, "w", zipfile.ZIP_DEFLATED) as archive:
                for source in (ROOT / "firefox-extension" / "dist").rglob("*"):
                    if source.is_file():
                        archive.write(source, source.relative_to(ROOT / "firefox-extension" / "dist"))
            options = Options()
            options.binary_location = arguments.firefox
            options.add_argument("-headless")
            options.accept_insecure_certs = True
            if arguments.start_on_demand:
                launcher = temporary / "obsidian-fixture-launcher"
                launcher.write_text(f'''#!{sys.executable}
import json, os, sys
from pathlib import Path
destination = Path({str(vault)!r})
uri = next((value for value in sys.argv[1:] if value.startswith("obsidian:")), "")
temporary = destination / "launch.tmp"
temporary.write_text(json.dumps({{"uri": uri}}))
os.replace(temporary, destination / "launch.json")
''')
                launcher.chmod(0o700)
                if sys.platform == "darwin":
                    bundle = temporary / "Companion smoke launcher.app"
                    executable = bundle / "Contents" / "MacOS" / "launcher"
                    executable.parent.mkdir(parents=True)
                    subprocess.run(["clang", str(ROOT / "tests/fixtures/obsidian-launcher.m"), "-framework", "Cocoa", "-o", str(executable)], check=True, capture_output=True)
                    (bundle / "Contents" / "Info.plist").write_bytes(plistlib.dumps({
                        "CFBundleIdentifier": "org.easypaper." + temporary.name,
                        "CFBundleName": "Companion smoke launcher", "CFBundlePackageType": "APPL",
                        "CFBundleExecutable": "launcher", "LSUIElement": True,
                        "CompanionSmokeRecord": str(vault / "launch.json"),
                    }))
                    launcher = bundle
                for key, value in {
                    "network.protocol-handler.external.obsidian": True,
                    "network.protocol-handler.expose.obsidian": False,
                    "network.protocol-handler.warn-external.obsidian": False,
                    "security.external_protocol_requires_permission": False,
                }.items():
                    options.set_preference(key, value)
            for key, value in {
                "network.proxy.type": 1, "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": proxy_port,
                "network.proxy.no_proxies_on": "localhost, 127.0.0.1", "network.trr.mode": 5,
                "network.http.http3.enable": False, "browser.shell.checkDefaultBrowser": False,
                "browser.startup.homepage_override.mstone": "ignore", "datareporting.policy.dataSubmissionEnabled": False,
            }.items():
                options.set_preference(key, value)
            driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
            driver.set_page_load_timeout(20)
            if arguments.start_on_demand:
                driver.set_context("chrome")
                try:
                    driver.execute_script('''
                        const protocols = Cc["@mozilla.org/uriloader/external-protocol-service;1"].getService(Ci.nsIExternalProtocolService);
                        const info = protocols.getProtocolHandlerInfo("obsidian");
                        const app = Cc["@mozilla.org/uriloader/local-handler-app;1"].createInstance(Ci.nsILocalHandlerApp);
                        const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
                        file.initWithPath(arguments[0]);
                        app.name = "Companion smoke launcher";
                        app.executable = file;
                        info.possibleApplicationHandlers.appendElement(app);
                        info.preferredApplicationHandler = app;
                        info.preferredAction = Ci.nsIHandlerInfo.useHelperApp;
                        info.alwaysAskBeforeHandling = false;
                        Cc["@mozilla.org/uriloader/handler-service;1"].getService(Ci.nsIHandlerService).store(info);
                    ''', str(launcher))
                finally:
                    driver.set_context("content")
            addon = driver.install_web_extension(str(package), permanent=False)
            wait = WebDriverWait(driver, 20, poll_frequency=0.1)

            def options_window(browser):
                for handle in browser.window_handles:
                    browser.switch_to.window(handle)
                    if browser.current_url.startswith("moz-extension://") and browser.current_url.endswith("/options.html"):
                        return True
                return False

            wait.until(options_window)
            driver.find_element(By.ID, "setup").send_keys(json.dumps(config["config"]))
            driver.find_element(By.ID, "save").click()
            wait.until(lambda browser: "Vault saved" in browser.find_element(By.ID, "status").text)
            grant = driver.find_element(By.ID, "grant")
            if grant.is_displayed():
                grant.click()
                driver.set_context("chrome")
                try:
                    button = WebDriverWait(driver, 5, poll_frequency=0.1).until(lambda browser: browser.find_element(By.CSS_SELECTOR, ".popup-notification-primary-button"))
                    button.click()
                finally:
                    driver.set_context("content")
            wait.until(lambda browser: "Publisher access granted" in browser.find_element(By.ID, "access").text)
            if not arguments.start_on_demand:
                driver.find_element(By.ID, "test").click()
                wait.until(lambda browser: "Connected to your destination vault" in browser.find_element(By.ID, "status").text)
            driver.get(ARTICLE)
            host = wait.until(lambda browser: browser.find_element(By.CSS_SELECTOR, 'aside[aria-label="Easy Paper Importer"]'))
            shadow = host.shadow_root
            original_windows = set(driver.window_handles)

            def button(text):
                return next(element for element in shadow.find_elements(By.CSS_SELECTOR, "button") if element.text == text)

            button("Import paper").click()
            try:
                import_wait = WebDriverWait(driver, 85 if arguments.start_on_demand else 20, poll_frequency=0.2)
                def import_saved(_browser):
                    if fixture.poll() is not None:
                        raise AssertionError("Receiver fixture exited: " + fixture.stderr.read())
                    text = shadow.find_element(By.CSS_SELECTOR, ".status").text
                    if text and text not in ("Connecting to Obsidian…", "Saving PDF…", "Paper and PDF saved."):
                        raise AssertionError("Firefox import failed: " + text)
                    return text == "Paper and PDF saved."
                import_wait.until(import_saved)
            except Exception:
                print(json.dumps({"importStatus": shadow.find_element(By.CSS_SELECTOR, ".status").text,
                                  "launcherInvoked": (vault / "launch.json").exists(),
                                  "receiverRunning": fixture.poll() is None}), file=sys.stderr)
                raise
            state = wait_state(vault, lambda value: value["attachCalls"] == 1)
            if arguments.start_on_demand:
                assert state["launchUri"] == "obsidian://open?vault=Firefox+smoke+fixture", "Firefox must launch the configured fixture vault."
            assert base64.b64decode(state["pdfBase64"]) == PDF
            assert (vault / "Papers" / "Attachments" / "firefox-smoke.pdf").read_bytes() == PDF
            assert state["identifiers"] == ["2601.12345"]
            assert proxy.authorized_pdfs == 1
            assert proxy.cross_origin_pdfs == int(arguments.cross_origin), "Use the requested PDF origin rather than falling back silently."
            assert driver.current_url == ARTICLE, "Saving must preserve the publisher tab."
            assert set(driver.window_handles) == original_windows, "Saving must not open an Obsidian launch tab."
            assert button("Open note").is_displayed()
            button("Already imported").click()
            wait_state(vault, lambda value: value["prepareCalls"] == 2)
            wait.until(lambda _browser: "Paper and PDF saved." in shadow.find_element(By.CSS_SELECTOR, ".status").text)
            state = json.loads((vault / "state.json").read_text())
            assert state["attachCalls"] == 1, "Repeated import must reuse the existing PDF."
            assert proxy.authorized_pdfs == 1, "Repeated import must avoid another PDF download."
            transcript = json.dumps(state)
            for sentinel in (PASSWORD_SENTINEL, CSRF_SENTINEL, COOKIE_SENTINEL):
                assert sentinel not in transcript, "Only paper information and PDF bytes may cross the local connection."
            button("Copy BibTeX").click()
            wait.until(lambda _browser: "BibTeX copied." in shadow.find_element(By.CSS_SELECTOR, ".status").text)
            wait_state(vault, lambda value: value["bibtexCalls"] == 1)
            print(json.dumps({
                "result": "passed", "firefox": driver.capabilities["browserVersion"], "addon": addon.id,
                "checks": ["signed local connection", "browser-managed synthetic login", "approved cross-origin PDF" if arguments.cross_origin else "same-origin PDF", "exact PDF bytes", "credential sentinels excluded", "publisher tab preserved", "Open note offered", "duplicate PDF reused", "BibTeX copied", *( ["closed receiver launched through profile-local protocol handler"] if arguments.start_on_demand else [])],
            }))
        finally:
            if driver:
                driver.quit()
            if fixture:
                fixture.terminate()
                try:
                    fixture.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    fixture.kill()
                    fixture.wait(timeout=5)
            if proxy:
                proxy.shutdown()
                proxy.server_close()


if __name__ == "__main__":
    main()
