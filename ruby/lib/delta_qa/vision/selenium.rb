require_relative "relay"
require_relative "resize_wait"

module DeltaQa
  module Vision
    # The page of a Selenium test as the relay takes it — the steps of the selenium-webdriver adapter of the JavaScript
    # SDK, the same in every Selenium SDK. WebDriver evaluates in one document at a time: the adapter switches to a frame
    # by its tag, a frame of another origin included, comes back to the top document after each call — where the test
    # must be when it checks — and takes off the mark ChromeDriver leaves on each frame tag it switched into. Chromium's
    # protocol is ChromeDriver's (execute_cdp).
    class SeleniumPageDriver
      FRAME_TAGS = <<~JS.chomp.freeze
        const tags = [];
        const walk = (root) => {
          for (const element of root.querySelectorAll("*")) {
            if (element.localName === "iframe" || element.localName === "frame") tags.push(element);
            if (element.shadowRoot) walk(element.shadowRoot);
          }
        };
        walk(document);
        return tags;
      JS
      DRIVER_MARK = "cd_frame_id_".freeze
      CHROMIUM = /\A(chrome|chromium|msedge|microsoftedge|chrome-headless-shell)\z/i
      CHANGING = ["stale element", "no such frame", "execution context was destroyed"].freeze
      LISTEN_RESIZE = ResizeWait::LISTEN
      WAIT_RESIZE = "return #{ResizeWait::RESIZED_OR_TIMEOUT};".freeze
      FORGET_RESIZE = ResizeWait::FORGET

      # A session of Chromium's protocol on the page: ChromeDriver's.
      class Session
        def initialize(driver)
          @driver = driver
        end

        def send(method, params)
          @driver.execute_cdp(method, **params.transform_keys(&:to_sym))
        end

        # ChromeDriver's own session stays: the driver needs it.
        def close; end
      end

      # A frame tag held: its parent document's way, and its element there.
      Host = Struct.new(:parent, :element)

      def initialize(driver)
        @driver = driver
        @natural = nil
      end

      def framework
        "Selenium"
      end

      def browser
        capabilities = @driver.capabilities
        name = capabilities.browser_name.to_s
        [CHROMIUM.match?(name), "#{name} #{capabilities.browser_version}".strip]
      end

      def url
        @driver.current_url
      end

      def title
        @driver.title
      end

      def documents
        require_top
        documents = [Relay::PageDocument.new(@driver.execute_script("return document.URL").to_s, 0, [])]
        walk([], documents)
        documents
      end

      def evaluate(document, function, args)
        within(document.handle) { @driver.execute_script(script(function, 1), args) }
      end

      def host_of(document)
        path = document.handle
        parent = path[0...-1]
        tags = within(parent) { @driver.execute_script(FRAME_TAGS) }
        if path[-1] >= tags.size
          raise ::Selenium::WebDriver::Error::NoSuchFrameError, "Frame was detached: the frame #{document.url} has no tag in its parent any more"
        end
        Host.new(parent, tags[path[-1]])
      end

      def evaluate_on(element, function, args)
        within(element.parent) { @driver.execute_script(script(function, 2), element.element, args) }
      end

      # A reference of WebDriver holds nothing in the page: there is nothing to let go.
      def release(_element); end

      def document_received(document)
        timeout_s = @driver.manage.timeouts.page_load
        deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + timeout_s
        loop do
          state = within(document.handle) { @driver.execute_script("return document.readyState") }
          return unless state == "loading"
          if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
            raise DocumentStillReceivingError.new(document.url, "still loading after the page load timeout of #{(timeout_s * 1000).to_i} ms")
          end
          sleep 0.05
        end
      end

      def open_cdp
        unless @driver.respond_to?(:execute_cdp)
          raise TypeError, "This WebDriver gives no access to Chromium's protocol (execute_cdp): Delta-QA Vision takes the page through it" \
                           " — drive Chrome, Chromium or Edge with Selenium::WebDriver.for(:chrome) or (:edge)"
        end
        Session.new(@driver)
      end

      def viewport
        width, height = @driver.execute_script("return [window.innerWidth, window.innerHeight]")
        Relay::Size.new(width.to_i, height.to_i)
      end

      def resize(size)
        current = viewport
        return if current == size
        @natural ||= current
        session = open_cdp
        @driver.execute_script(LISTEN_RESIZE)
        begin
          if @natural == size
            # Back to the size the page had: the emulation is taken off, the window shows the page again.
            session.send("Emulation.clearDeviceMetricsOverride", {})
            @natural = nil
          else
            # The size of the page itself, not of the window: what Playwright and Puppeteer set too.
            session.send("Emulation.setDeviceMetricsOverride", { "width" => size.width, "height" => size.height, "deviceScaleFactor" => 1, "mobile" => false })
          end
          raise ResizeWait.timed_out(size) unless @driver.execute_script(WAIT_RESIZE) == true
        ensure
          @driver.execute_script(FORGET_RESIZE)
        end
      end

      def zone_selector_sets(zone, _kind, function)
        require_top
        case zone
        when String
          described = "css selector \"#{zone}\""
          elements = @driver.find_elements(:css, zone)
        when Hash
          raise ArgumentError, "A locator zone is one pair, as find_elements takes it ({css: \"#cart\"}), got #{zone.inspect}" unless zone.size == 1
          described = zone.inspect
          elements = @driver.find_elements(**zone)
        when ::Selenium::WebDriver::Element
          described = "element #{zone.inspect}"
          begin
            connected = @driver.execute_script(script(Relay.capture("connected"), 1), [[zone]])
          rescue ::Selenium::WebDriver::Error::StaleElementReferenceError
            return [described, []]
          end
          elements = connected[0] == true ? [zone] : []
        else
          raise TypeError, "A zone of a Selenium test is a CSS selector, a locator ({css: \"#cart\"}) or an element, got #{zone.inspect}"
        end
        return [described, []] if elements.empty?
        [described, @driver.execute_script(script(function, 1), [elements])]
      end

      def page_changing?(error)
        return true if error.is_a?(::Selenium::WebDriver::Error::StaleElementReferenceError) || error.is_a?(::Selenium::WebDriver::Error::NoSuchFrameError)
        message = error.message.to_s.downcase
        CHANGING.any? { |marker| message.include?(marker) }
      end

      private

      def walk(path, documents)
        tags = within(path) { @driver.execute_script(FRAME_TAGS) }
        tags.each_index do |rank|
          child = path + [rank]
          begin
            url = within(child) { @driver.execute_script("return document.URL") }.to_s
          rescue StandardError => e # a frame the page is changing is left
            next if page_changing?(e)
            raise
          end
          documents << Relay::PageDocument.new(url, child.size, child)
          walk(child, documents)
        end
      end

      # Runs the block in the document at path, then comes back to the top document, taking ChromeDriver's marks off.
      def within(path)
        reached = 0
        begin
          reached = switch_to(path)
          yield
        ensure
          unless path.empty?
            @driver.switch_to.default_content
            # The deepest mark first: reaching a parent marks again the tags above it, taken off after.
            (reached - 1).downto(0) do |level|
              switch_to(path[0...level])
              @driver.execute_script("#{FRAME_TAGS.sub("return tags;", "")}\ntags[arguments[0]]?.removeAttribute('#{DRIVER_MARK}');", path[level])
              @driver.switch_to.default_content
            end
          end
        end
      end

      def switch_to(path)
        reached = 0
        path.each do |rank|
          tags = @driver.execute_script(FRAME_TAGS)
          raise ::Selenium::WebDriver::Error::NoSuchFrameError, "no such frame: the frame tag left the page" if rank >= tags.size
          @driver.switch_to.frame(tags[rank])
          reached += 1
        end
        reached
      end

      # The test checks from the top document: the adapter could not give a frame back, which WebDriver does not name.
      def require_top
        return if @driver.execute_script("return window === window.top") == true
        raise "The test is in a frame (driver.switch_to.frame): check from the top document, " \
              "after driver.switch_to.default_content"
      end

      # A function of the page called by WebDriver: its source, then the arguments of execute_script.
      def script(function, arity)
        args = (0...arity).map { |index| "arguments[#{index}]" }.join(", ")
        "return (function (#{function.params.join(", ")}) {\n#{function.body}\n}).call(null, #{args});"
      end
    end
  end
end
