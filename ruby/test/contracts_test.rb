# What the Ruby SDK shares with every SDK and with the server, read where it is written once: the shared SHA-256
# vectors of `contract/`, the contract `contract/openapi/v1.yaml`, the capture script of `capture/`. Then the unit rules
# of the SDK: the page left as the test found it, a file read outside the page bounded in size and in time.
require "minitest/autorun"
require "base64"
require "json"
require "socket"
require "yaml"
require_relative "../lib/delta_qa/vision"

class ContractsTest < Minitest::Test
  REPOSITORY = File.expand_path("../..", __dir__)
  VECTORS = File.join(REPOSITORY, "contract/sha256-vectors.json")
  CONTRACT = File.join(REPOSITORY, "contract/openapi/v1.yaml")
  CAPTURE = File.join(REPOSITORY, "capture/delta-qa-capture.js")
  Relay = DeltaQa::Vision::Relay

  def contract
    YAML.safe_load_file(CONTRACT)
  end

  def test_the_sha256_is_the_servers
    vectors = JSON.parse(File.read(VECTORS))["vectors"]
    refute_empty vectors
    vectors.each { |vector| assert_equal vector["sha256"], Relay.sha256_hex(Base64.strict_decode64(vector["base64"])), vector["name"] }
  end

  def test_the_routes_are_the_contracts
    paths = contract["paths"]
    [%w[post /checks], %w[post /resources/missing], %w[put /resources/{sha256}]].each do |method, route|
      assert paths.fetch(route).key?(method), "#{method} #{route}"
    end
  end

  def test_the_fields_are_the_schemas
    schemas = contract["components"]["schemas"]
    { "SendCheckRequest" => %w[appName testKey testName environment browser commit tag branch baseBranch name url title html engineStyles resources zones],
      "Environment" => %w[browser width height language timezone colorScheme],
      "CitedResource" => %w[url method requestBodyHash status contentType sha256],
      "DeclareResourcesRequest" => %w[sha256] }.each do |schema, sent|
      read = schemas.fetch(schema)
      assert_equal sent.sort, read["properties"].keys.sort, schema
      assert_empty (read["required"] || []) - sent, schema
    end
  end

  def test_the_answer_to_a_check_is_the_contracts
    sent = contract["components"]["schemas"].fetch("SentCheck")
    assert_equal %w[checkId comparedTo isNew comparisonUrl].sort, sent["properties"].keys.sort
    assert_equal %w[checkId comparisonUrl isNew], sent["required"].sort
  end

  def test_the_gem_carries_the_capture_script
    assert File.exist?(CAPTURE), "the capture script of the repository"
    assert_equal File.read(CAPTURE, encoding: "UTF-8"), Relay.capture_script, "run scripts/copy_capture.rb"
  end

  def test_the_referer_is_the_browsers_default_policy
    assert_equal "https://shop.example/cart?id=1", Relay.referer_of("https://shop.example/cart?id=1#top", "https://shop.example/a.png")
    assert_equal "https://shop.example/", Relay.referer_of("https://shop.example/cart", "https://cdn.example/a.png")
    assert_nil Relay.referer_of("https://shop.example/cart", "http://cdn.example/a.png")
    assert_nil Relay.referer_of("about:blank", "https://cdn.example/a.png")
  end

  def test_the_cookies_are_sent_the_longest_path_first_then_by_name
    session = Object.new
    def session.send(method, params)
      raise "unexpected #{method} #{params}" unless method == "Network.getCookies" && params == { "urls" => ["https://shop.example/a/b.png"] }
      { "cookies" => [{ "name" => "z", "value" => "1", "path" => "/" }, { "name" => "b", "value" => "2", "path" => "/a" },
                      { "name" => "a", "value" => "3", "path" => "/" }, { "name" => "", "value" => "bare", "path" => "/" }] }
    end
    assert_equal "b=2; bare; a=3; z=1", Relay.cookie_header(session, "https://shop.example/a/b.png")
  end

  def test_the_gate_names_a_missing_key_and_never_shows_one
    error = assert_raises(DeltaQa::Vision::ConfigurationError) { DeltaQa::Vision::Gate.from_environment({}) }
    assert_includes error.message, "DELTAQA_API_KEY"
    gate = DeltaQa::Vision::Gate.from_environment({ "DELTAQA_API_KEY" => "dqa_secret", "DELTAQA_SERVER_URL" => "http://127.0.0.1:9" })
    refute_includes gate.inspect, "dqa_secret"
    refusal = gate.refusal("POST", "/api/vision/v1/checks", 401, '{"code":"UNAUTHORIZED","message":"bad key dqa_secret"}', nil)
    assert_equal "UNAUTHORIZED", refusal.code
    refute_includes refusal.message, "dqa_secret"
    assert_includes refusal.message, "[API key]"
  end

  # --- What open takes ------------------------------------------------------------------------------------------

  ENV_OF_A_TEST = { "DELTAQA_API_KEY" => "dqa_test", "DELTAQA_SERVER_URL" => "http://127.0.0.1:9" }.freeze

  def test_open_refuses_what_is_not_a_page_of_a_framework
    error = assert_raises(TypeError) { DeltaQa::Vision.open(Object.new, id: "a", name: "A", commit: "c0ffee", branch: "main", env: ENV_OF_A_TEST) }
    assert_includes error.message, "a Selenium driver, a Playwright page, a Ferrum browser or page, a Capybara session or a Watir browser"
  end

  def test_a_capybara_session_without_a_browser_is_refused_naming_the_drivers_that_have_one
    require "capybara"
    session = Capybara::Session.new(:rack_test, ->(_env) { [200, {}, ["<p>shop</p>"]] })
    error = assert_raises(TypeError) { DeltaQa::Vision.open(session, id: "a", name: "A", commit: "c0ffee", branch: "main", env: ENV_OF_A_TEST) }
    assert_includes error.message, "rack_test renders no page"
    assert_includes error.message, "Cuprite"
  end

  def test_a_check_without_a_name_is_refused_before_anything_is_taken
    test = DeltaQa::Vision::Test.new(nil, nil)
    [nil, "", :cart].each do |name|
      error = assert_raises(ArgumentError) { test.check(name) }
      assert_includes error.message, "A check of the Vision API needs its name, a text that is not empty, got #{name.inspect}"
    end
  end

  def test_a_name_sent_again_in_the_test_is_sent_a_second_time_without_an_error
    sent = []
    checks = Object.new
    checks.define_singleton_method(:check) do |_driver, name, _ignore, _region|
      sent << name
      []
    end
    test = DeltaQa::Vision::Test.new(nil, checks)
    test.check("Cart")
    again = test.check("Cart")
    assert_equal "Cart", again.name
    assert_equal %w[Cart Cart], sent
  end

  def test_a_test_without_a_branch_is_refused_before_anything_is_sent
    [nil, ""].each do |branch|
      error = assert_raises(ArgumentError) { DeltaQa::Vision.open(Object.new, id: "a", name: "A", commit: "c0ffee", branch: branch, env: ENV_OF_A_TEST) }
      assert_includes error.message, "The setting branch of a Vision test is required, a text that is not empty"
      assert_includes error.message, "got #{branch.inspect}"
    end
    absent = assert_raises(ArgumentError) { DeltaQa::Vision.open(Object.new, id: "a", name: "A", commit: "c0ffee", env: ENV_OF_A_TEST) }
    assert_includes absent.message, "missing keyword: :branch"
  end

  def test_a_program_never_saves_the_pages_of_a_new_test_as_its_reference
    error = assert_raises(ArgumentError) do
      DeltaQa::Vision.open(Object.new, id: "a", name: "A", commit: "c0ffee", branch: "main", save_new_tests: true, env: ENV_OF_A_TEST)
    end
    assert_includes error.message, "save_new_tests"
  end

  # --- The page is left as the test found it -------------------------------------------------------------------

  # A page of a top document and one frame: the frame refuses the notes, then (on demand) the erase.
  class NotingDriver
    attr_reader :called

    def initialize(erase_fails: false)
      @erase_fails = erase_fails
      @called = []
    end

    def documents
      [Relay::PageDocument.new("https://shop.example/", 0, "top"), Relay::PageDocument.new("https://ads.example/", 1, "frame")]
    end

    def evaluate(document, function, _args)
      name = function.body.split("#{Relay::API}.").last.split(".apply").first
      @called << [document.handle, name]
      raise "the frame refused #{name}" if document.handle == "frame" && (name == "note" || (name == "eraseNotes" && @erase_fails))
      []
    end

    def page_changing?(_error)
      false
    end
  end

  def test_the_notes_are_erased_when_a_frame_refuses_them
    driver = NotingDriver.new
    error = assert_raises(RuntimeError) { Relay.take(driver, nil, []) }
    assert_includes error.message, "refused note"
    assert_includes driver.called, %w[top eraseNotes]
    assert_includes driver.called, %w[frame eraseNotes]
  end

  def test_a_failed_erase_leaves_the_first_failure_raised
    driver = NotingDriver.new(erase_fails: true)
    error = nil
    _, warned = capture_io { error = assert_raises(RuntimeError) { Relay.take(driver, nil, []) } }
    assert_includes error.message, "refused note"
    assert_includes driver.called, %w[top eraseNotes]
    assert_includes warned, "refused eraseNotes"
  end

  # A WebDriver whose page never gets the resize event.
  class ResizingWebDriver
    attr_reader :scripts

    def initialize
      @scripts = []
    end

    def execute_script(script, *_args)
      @scripts << script
      return [800, 600] if script == "return [window.innerWidth, window.innerHeight]"
      return false if script.include?("Promise.race")
      nil
    end

    def execute_cdp(_method, **_params)
      {}
    end
  end

  def test_a_resize_that_never_applies_is_named_and_its_listener_removed
    driver = ResizingWebDriver.new
    error = assert_raises(RuntimeError) { DeltaQa::Vision::SeleniumPageDriver.new(driver).resize(Relay::Size.new(400, 300)) }
    assert_equal "The page never applied the size 400x300: no resize event came within 10000 ms", error.message
    assert_includes driver.scripts.find { |s| s.include?("Promise.race") }, "setTimeout(() => resolve(false), 10000)"
    assert_includes driver.scripts.last, "removeEventListener('resize', window.__deltaQaOnResize)"
    # The timeout's timer is named, then cleared: the page keeps none.
    assert_includes driver.scripts.find { |s| s.include?("Promise.race") }, "window.__deltaQaResizeTimer = setTimeout("
    assert_includes driver.scripts.last, "clearTimeout(window.__deltaQaResizeTimer)"
  end

  # --- A file read outside the page ----------------------------------------------------------------------------

  # A session whose browser has no cookies.
  class NoCookies
    def send(_method, _params)
      { "cookies" => [] }
    end
  end

  # A local server whose answer is written by the block, byte by byte if it wants.
  def serve_raw(&answer)
    server = TCPServer.new("127.0.0.1", 0)
    thread = Thread.new do
      loop do
        Thread.new(server.accept) do |client|
          client.readpartial(65_536)
          answer.call(client)
        rescue IOError, SystemCallError # the SDK cut the answer: what the test wants
          nil
        ensure
          client.close
        end
      end
    end
    yield_server = "http://127.0.0.1:#{server.addr[1]}"
    [yield_server, -> { thread.kill; server.close }]
  end

  def test_a_file_read_outside_the_page_is_read_whole
    root, stop = serve_raw { |c| c.write("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 3\r\nConnection: close\r\n\r\nPNG") }
    answer = Relay.read_outside(NoCookies.new, "ua", "#{root}/a.png", "http://127.0.0.1/")
    assert_equal [200, "image/png", "PNG"], [answer.status, answer.content_type_header, answer.data]
  ensure
    stop&.call
  end

  def test_a_file_too_large_is_cut_while_it_is_read
    root, stop = serve_raw do |c|
      c.write("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nConnection: close\r\n\r\n")
      chunk = "\0" * 1_048_576
      64.times { c.write(chunk) }
    end
    error = assert_raises(DeltaQa::Vision::ResourceTooLargeError) { Relay.read_outside(NoCookies.new, "ua", "#{root}/big.png", "http://127.0.0.1/") }
    assert_includes error.message, "more than the #{Relay::MAX_RESOURCE_BYTES} bytes"
  ensure
    stop&.call
  end

  def test_a_file_declared_too_large_is_not_read
    root, stop = serve_raw { |c| c.write("HTTP/1.1 200 OK\r\nContent-Length: 40000000\r\nConnection: close\r\n\r\n") }
    error = assert_raises(DeltaQa::Vision::ResourceTooLargeError) { Relay.read_outside(NoCookies.new, "ua", "#{root}/big.png", "http://127.0.0.1/") }
    assert_includes error.message, "weighs 40000000 bytes"
  ensure
    stop&.call
  end

  def test_a_slow_server_is_cut_at_the_deadline_of_the_whole_read
    root, stop = serve_raw do |c|
      c.write("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 100\r\n\r\n")
      100.times do
        c.write("x")
        sleep 0.1
      end
    end
    Relay.send(:remove_const, :OUTSIDE_TIMEOUT_S)
    Relay.const_set(:OUTSIDE_TIMEOUT_S, 1)
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    error = assert_raises(DeltaQa::Vision::ResourceUnreadableError) { Relay.read_outside(NoCookies.new, "ua", "#{root}/slow.png", "http://127.0.0.1/") }
    assert_includes error.message, "no whole answer within 1000 ms"
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 3
  ensure
    Relay.send(:remove_const, :OUTSIDE_TIMEOUT_S)
    Relay.const_set(:OUTSIDE_TIMEOUT_S, 30)
    stop&.call
  end
end
