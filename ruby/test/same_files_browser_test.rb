# The same page, in the same Google Chrome, taken by the Ruby SDK on each framework it adapts (Selenium, Playwright,
# Ferrum, Capybara with Cuprite or Selenium, Watir) and by the JavaScript SDK on Playwright: the same HTML, the same
# resources with the same SHA-256, the same zone — the proof, across languages and frameworks, that every SDK sends the
# same files. The JavaScript side is played by test/conformance/take-with-playwright.mjs of the JavaScript SDK, on its
# build (dist/). It opens Chrome: it plays only where Chrome and that build are.
require "minitest/autorun"
require "base64"
require "json"
require "open3"
require "socket"
require "selenium-webdriver"
require "playwright"
require "ferrum"
require "capybara"
require "capybara/cuprite"
require "watir"
require "delegate"
require_relative "../lib/delta_qa/vision"

# A local HTTP server, one answer per path: enough for a page, its files and a local Delta-QA.
class LocalServer
  attr_reader :port

  def initialize(&answer)
    @answer = answer
    @server = TCPServer.new("127.0.0.1", 0)
    @port = @server.addr[1]
    @thread = Thread.new { loop { Thread.new(@server.accept) { |client| serve(client) } } }
  end

  def stop
    @thread.kill
    @server.close
  end

  private

  def serve(client)
    method, path = client.gets.to_s.split(" ")
    # A connection the browser opened ahead, and closed without a request.
    return if path.nil?
    headers = {}
    while (line = client.gets) && line != "\r\n"
      name, value = line.split(":", 2)
      headers[name.downcase] = value.strip
    end
    body = client.read(headers.fetch("content-length", "0").to_i)
    status, type, answer = @answer.call(method, path, body)
    client.write("HTTP/1.1 #{status} OK\r\nContent-Type: #{type}\r\nCache-Control: no-store\r\nContent-Length: #{answer.bytesize}\r\n" \
                 "Connection: close\r\n\r\n")
    client.write(answer)
  ensure
    client.close
  end
end

class SameFilesBrowserTest < Minitest::Test
  JS_SDK = File.expand_path("../../js", __dir__)
  SCRIPT = File.join(JS_SDK, "test/conformance/take-with-playwright.mjs")
  CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome".freeze
  # The Node driver of playwright-ruby-client: the JavaScript SDK's own Playwright, which drives the installed Chrome.
  PLAYWRIGHT_CLI = File.join(JS_SDK, "node_modules/.bin/playwright")
  PNG = Base64.strict_decode64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
  # The build as a whole, never one of its files: a file renamed by the JavaScript SDK fails the script loudly, it never skips the test.
  PLAYS = File.exist?(CHROME) && File.directory?(File.join(JS_SDK, "dist/esm")) && File.exist?(PLAYWRIGHT_CLI)
  WINDOW = [1280, 720].freeze
  CHROME_ARGS = ["--headless=new", "--window-size=#{WINDOW.join(",")}", "--force-device-scale-factor=1"].freeze

  def self.png(name)
    PNG + name.b
  end

  def self.files(routes)
    LocalServer.new do |_, path, _|
      kind, body = routes[path.split("?", 2)[0]]
      kind.nil? ? [404, "text/plain", ""] : [200, kind, body]
    end
  end

  if PLAYS
    CDN_ROUTES = {}
    CDN = files(CDN_ROUTES)
    CDN_URL = "http://127.0.0.1:#{CDN.port}".freeze
    CDN_ROUTES.merge!(
      "/theme.css" => ["text/css", '@import "more.css"; .t { background: url(t.png) }'],
      "/more.css" => ["text/css", ".m { color: red }"],
      "/t.png" => ["image/png", png("t")],
      "/w.png" => ["image/png", png("w")],
      "/widget" => ["text/html", '<!doctype html><html><body><img src="/w.png"><b>widget</b></body></html>']
    )
    SHOP = files(
      "/shop" => ["text/html", "<!doctype html><html><head><title>Shop</title><link rel=\"stylesheet\" href=\"/main.css\"><link rel=\"stylesheet\" href=\"" \
                               "#{CDN_URL}/theme.css\"></head>\n      <body><img id=\"logo\" src=\"/logo.png\"><input id=\"name\" value=\"\"><p id=\"price\">42 €</p>" \
                               "<time id=\"now\">12:00</time>\n      <iframe src=\"#{CDN_URL}/widget\" width=\"100\" height=\"40\"></iframe></body></html>"],
      "/main.css" => ["text/css", ".a { background: url(/bg.png) }"],
      "/logo.png" => ["image/png", png("logo")],
      "/bg.png" => ["image/png", png("bg")]
    )
    URL = "http://127.0.0.1:#{SHOP.port}/shop".freeze
    Minitest.after_run { [SHOP, CDN].each(&:stop) }

    Capybara.register_driver(:vision_selenium) do |app|
      Capybara::Selenium::Driver.new(app, browser: :chrome, options: Selenium::WebDriver::Chrome::Options.new(args: CHROME_ARGS))
    end
    Capybara.register_driver(:vision_cuprite) do |app|
      Capybara::Cuprite::Driver.new(app, browser_path: CHROME, window_size: WINDOW, browser_options: { "force-device-scale-factor" => 1 })
    end
  end

  # Each browser opens at the first test that needs it, not at load: Selenium stops its driver at exit, and minitest
  # plays the tests there. Each quit is registered after the framework's own handlers, so played before them.
  def self.selenium
    @selenium ||= Selenium::WebDriver.for(:chrome, options: Selenium::WebDriver::Chrome::Options.new(args: CHROME_ARGS)).tap do |driver|
      at_exit { driver.quit }
      fit(driver)
    end
  end

  # The window of a WebDriver browser grown by what its frame takes: the page is shown at 1280x720.
  def self.fit(driver)
    width, height = driver.execute_script("return [window.innerWidth, window.innerHeight]")
    window = driver.manage.window.size
    driver.manage.window.resize_to(window.width + WINDOW[0] - width, window.height + WINDOW[1] - height)
  end

  def self.playwright_page
    @playwright_page ||= begin
      execution = Playwright.create(playwright_cli_executable_path: PLAYWRIGHT_CLI)
      browser = execution.playwright.chromium.launch(channel: "chrome", headless: true)
      at_exit do
        browser.close
      ensure
        execution.stop
      end
      browser.new_context(viewport: { width: WINDOW[0], height: WINDOW[1] }).new_page
    end
  end

  def self.ferrum
    @ferrum ||= Ferrum::Browser.new(browser_path: CHROME, window_size: WINDOW, browser_options: { "force-device-scale-factor" => 1 }).tap do |browser|
      at_exit { browser.quit }
      # The page at 1280x720, as Cuprite sizes it.
      browser.resize(width: WINDOW[0], height: WINDOW[1])
    end
  end

  # Capybara's Selenium driver quits its browser at exit itself.
  def self.capybara_selenium
    @capybara_selenium ||= Capybara::Session.new(:vision_selenium).tap { |session| fit(session.driver.browser) }
  end

  def self.capybara_cuprite
    @capybara_cuprite ||= Capybara::Session.new(:vision_cuprite).tap { |session| at_exit { session.quit } }
  end

  # Watir drives a Selenium driver: this one is Watir's own.
  def self.watir
    @watir ||= Watir::Browser.new(:chrome, options: { args: CHROME_ARGS }).tap do |browser|
      at_exit { browser.close }
      fit(browser.wd)
    end
  end

  # What the JavaScript SDK sends of the page, at a size: read once per size.
  def self.taken_by_javascript(width, height)
    (@taken ||= {})[[width, height]] ||= begin
      out, status = Open3.capture2("node", SCRIPT, URL, width.to_s, height.to_s, "Ada", "#now")
      raise "the JavaScript SDK did not take the page" unless status.success?
      JSON.parse(out)
    end
  end

  def setup
    skip "needs Google Chrome and the build of the JavaScript SDK (npm ci && npm run build in js/)" unless PLAYS
    @received = []
    @gate = LocalServer.new { |method, path, body| answer_as_delta_qa(method, path, body) }
    @env = { "DELTAQA_API_KEY" => "dqa_test", "DELTAQA_SERVER_URL" => "http://127.0.0.1:#{@gate.port}" }
  end

  def teardown
    @gate&.stop
  end

  # --- Selenium ----------------------------------------------------------------------------------------------------

  def test_a_check_on_selenium_sends_what_the_javascript_sdk_sends_on_playwright
    driver = self.class.selenium
    driver.navigate.to(URL)
    driver.execute_script("document.getElementById('name').value = 'Ada'")
    check = checked(driver, "#now")
    refute_includes check["html"], "cd_frame_id_"
  end

  def test_a_check_from_a_frame_is_refused_naming_how_to_come_back
    driver = self.class.selenium
    driver.navigate.to(URL)
    driver.switch_to.frame(0)
    error = assert_raises(RuntimeError) { DeltaQa::Vision.open(driver, id: "frame", name: "Frame", commit: "c0ffee", branch: "main", env: @env) }
    assert_includes error.message, "check from the top document"
  ensure
    driver&.switch_to&.default_content
  end

  # --- Playwright ----------------------------------------------------------------------------------------------------

  def test_a_check_on_playwright_sends_what_the_javascript_sdk_sends
    page = self.class.playwright_page
    page.goto(URL, waitUntil: "load")
    page.evaluate("() => { document.getElementById('name').value = 'Ada'; }")
    checked(page, page.locator("#now"))
  end

  def test_a_check_on_playwright_at_a_declared_size_sends_what_the_javascript_sdk_sends_there
    page = self.class.playwright_page
    page.goto(URL, waitUntil: "load")
    page.evaluate("() => { document.getElementById('name').value = 'Ada'; }")
    now = page.query_selector("#now")
    begin
      checked(page, now, size: DeltaQa::Vision::Size.new(800, 600))
    ensure
      now.dispose
    end
    assert_equal({ width: WINDOW[0], height: WINDOW[1] }, page.viewport_size)
    assert_nil page.evaluate("() => window.__deltaQaResized")
  end

  # --- Ferrum --------------------------------------------------------------------------------------------------------

  def test_a_check_on_ferrum_sends_what_the_javascript_sdk_sends_on_playwright
    browser = self.class.ferrum
    browser.go_to(URL)
    browser.execute("document.getElementById('name').value = 'Ada'")
    checked(browser, browser.at_css("#now"))
  end

  def test_a_check_on_ferrum_at_a_declared_size_sends_what_the_javascript_sdk_sends_there
    browser = self.class.ferrum
    browser.go_to(URL)
    browser.execute("document.getElementById('name').value = 'Ada'")
    checked(browser.page, { css: "#now" }, size: DeltaQa::Vision::Size.new(800, 600))
    assert_equal WINDOW, browser.evaluate("[window.innerWidth, window.innerHeight]"), "the page given back its size"
    assert_nil browser.evaluate("window.__deltaQaResized")
  end

  # --- Capybara ------------------------------------------------------------------------------------------------------

  def test_a_check_on_capybara_with_cuprite_sends_what_the_javascript_sdk_sends_on_playwright
    session = self.class.capybara_cuprite
    session.visit(URL)
    session.execute_script("document.getElementById('name').value = 'Ada'")
    checked(session, session.find("#now"))
  end

  def test_a_check_on_capybara_with_selenium_sends_what_the_javascript_sdk_sends_on_playwright
    session = self.class.capybara_selenium
    session.visit(URL)
    session.execute_script("document.getElementById('name').value = 'Ada'")
    check = checked(session, session.find("#now"))
    refute_includes check["html"], "cd_frame_id_"
  end

  # --- What an adapter holds ----------------------------------------------------------------------------------------

  # An adapter that counts what it holds: the sessions of Chromium's protocol it opened and closed, the frame tags it
  # held and let go.
  class Counting < SimpleDelegator
    attr_reader :opened, :closed, :held, :released

    def initialize(adapter)
      super
      @opened = @closed = @held = @released = 0
    end

    def open_cdp
      session = __getobj__.open_cdp
      @opened += 1
      counting = self
      session.define_singleton_method(:close) do
        super()
        counting.instance_variable_set(:@closed, counting.closed + 1)
      end
      session
    end

    def host_of(document)
      __getobj__.host_of(document).tap { @held += 1 }
    end

    def release(element)
      __getobj__.release(element)
      @released += 1
    end
  end

  def test_a_take_on_playwright_closes_every_session_and_lets_every_frame_tag_go
    page = self.class.playwright_page
    page.goto(URL, waitUntil: "load")
    assert_lets_everything_go(DeltaQa::Vision::PlaywrightPageDriver.new(page))
  end

  def test_a_take_on_ferrum_lets_every_frame_tag_go
    browser = self.class.ferrum
    browser.go_to(URL)
    assert_lets_everything_go(DeltaQa::Vision::FerrumPageDriver.new(browser))
  end

  # --- Watir ---------------------------------------------------------------------------------------------------------

  def test_a_check_on_watir_sends_what_the_javascript_sdk_sends_on_playwright
    browser = self.class.watir
    browser.goto(URL)
    browser.execute_script("document.getElementById('name').value = 'Ada'")
    check = checked(browser, browser.element(id: "now"))
    refute_includes check["html"], "cd_frame_id_"
  end

  private

  def assert_lets_everything_go(adapter)
    counting = Counting.new(adapter)
    DeltaQa::Vision::Relay.take_page(counting, ["#now"], [], nil)
    assert_operator counting.opened, :>=, 2, "the sessions of the snapshot and of the browser's copies"
    assert_equal counting.opened, counting.closed
    assert_equal 1, counting.held, "the tag of the frame"
    assert_equal counting.held, counting.released
  end

  # Checks the page the test holds, #now left out by the zone given, and compares what was sent with what the
  # JavaScript SDK sends of the same page at the same size: the check sent.
  def checked(held, ignored, size: nil)
    sent = nil
    test = DeltaQa::Vision.open(held, id: "shop", name: "Shop", commit: "c0ffee", branch: "main", env: @env, sizes: size && [size]) do |vision|
      sent = vision.check("Shop", ignore: [ignored])
    end

    assert_instance_of DeltaQa::Vision::Test, test
    assert_equal [["c1", true, "https://app.delta-qa.example/comparisons/c1"]], sent.sizes.map { |s| [s.check_id, s.is_new, s.comparison_url] }
    assert_equal ["POST /api/vision/v1/resources/missing", "POST /api/vision/v1/checks"], @received.reject { |m, _, _| m == "PUT" }.map { |m, p, _| "#{m} #{p}" },
                 "only the resources and the check, nothing opened, nothing closed"
    check = only("POST", "/api/vision/v1/checks")
    assert_equal %w[shop Shop c0ffee main Shop], check.values_at("testKey", "testName", "commit", "branch", "name")
    refute check.key?("saveNewTests"), "a program never poses the reference"
    opened = check["environment"]
    assert_equal size.nil? ? WINDOW : [size.width, size.height], [opened["width"], opened["height"]]
    reference = self.class.taken_by_javascript(opened["width"], opened["height"])
    assert_equal reference["html"], check["html"]
    assert_equal identified(reference["resources"]), identified(check["resources"])
    assert_equal reference["zones"], check["zones"]
    assert_includes check["html"], "Ada"
    assert_includes check["html"], "widget"
    assert_equal 7, check["resources"].size
    check
  end

  # Each resource by what identifies the file sent: its address, its status, its type, its hash.
  def identified(resources)
    resources.map { |r| "#{r["url"]} #{r["status"]} #{r["contentType"]} #{r["sha256"]}" }.sort
  end

  def only(method, path)
    matching = @received.select { |m, p, _| m == method && p == path }
    assert_equal 1, matching.size, "#{method} #{path}"
    JSON.parse(matching[0][2])
  end

  # A local Delta-QA: it lacks every resource, and takes the check as new.
  def answer_as_delta_qa(method, path, body)
    @received << [method, path, body]
    if path.end_with?("/resources/missing")
      [200, "application/json", JSON.generate({ "sha256" => JSON.parse(body)["sha256"] })]
    elsif method == "PUT"
      [201, "application/json", ""]
    elsif method == "POST" && path.end_with?("/checks")
      [201, "application/json", '{"checkId":"c1","isNew":true,"comparisonUrl":"https://app.delta-qa.example/comparisons/c1"}']
    else
      [404, "application/json", '{"code":"NOT_FOUND","message":"no such route","params":{},"ticket":"t1"}']
    end
  end
end
